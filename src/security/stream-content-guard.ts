import { Buffer } from 'node:buffer';
import type { EntryProtocol } from '../gateway/types.js';
import { secretForms } from './secret-forms.js';
import { decodedJsonStrings } from './json-strings.js';

/**
 * Logical-stream credential guard (CC-081 R3 / OBS-10).
 *
 * The byte scrubber can only see contiguous bytes: an upstream that splits a
 * credential across several SSE delta events defeats it, because the client
 * concatenates the decoded deltas back into one string. This guard sits on the
 * downstream SSE frames (after the byte scrubber, before the socket) and
 * reassembles each logical content field (text / tool arguments / reasoning),
 * keyed by protocol + choice/item/block/field.
 *
 * Frames are held only while a channel's suffix could still become a known
 * credential form; a complete match stops the stream before the matching frame
 * is sent. Normal content that cannot start a credential is written at once,
 * so an unterminated stream still shows its first text before the upstream is
 * finished. Every queue and channel has a hard limit; hitting one stops the
 * stream (safe termination), never an unbounded buffer.
 */

export const MAX_FRAME_CHARS = 1_000_000;
export const MAX_PENDING_FRAMES = 512;
export const MAX_PENDING_CHARS = 512 * 1024;
export const MAX_CHANNELS = 512;

interface FrameEntry {
  channel: string;
  text: string;
}

interface PendingFrame {
  raw: Buffer;
  entries: FrameEntry[];
}

/** Logical channel state: total length plus only the suffix that can still
 * complete a credential form (bounded by maxNeedle - 1 characters). */
interface ChannelState {
  length: number;
  tail: string;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function stringLeaves(value: unknown, out: string[], depth = 0): void {
  if (depth > 32 || out.length > 4096) return;
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) stringLeaves(item, out, depth + 1);
  } else if (isObject(value)) {
    for (const item of Object.values(value)) stringLeaves(item, out, depth + 1);
  }
}

interface FrameContent {
  /** Text that is concatenated by the client within one logical field. */
  entries: FrameEntry[];
  /** Complete values (tool names, snapshots, error messages) scanned as a whole. */
  snapshots: string[];
}

function emptyContent(): FrameContent {
  return { entries: [], snapshots: [] };
}

function addEntry(content: FrameContent, channel: string, text: unknown): void {
  if (typeof text === 'string' && text.length > 0) content.entries.push({ channel, text });
}

function chatFrame(payload: JsonObject, content: FrameContent): void {
  const choices = payload['choices'];
  if (!Array.isArray(choices)) return;
  for (let position = 0; position < choices.length; position += 1) {
    const choice = choices[position];
    if (!isObject(choice)) continue;
    const index = typeof choice['index'] === 'number' ? choice['index'] : position;
    const delta = isObject(choice['delta'])
      ? choice['delta']
      : isObject(choice['message'])
        ? choice['message']
        : null;
    if (delta !== null) {
      addEntry(content, `c:${index}:content`, delta['content']);
      addEntry(content, `c:${index}:refusal`, delta['refusal']);
      addEntry(content, `c:${index}:reasoning`, delta['reasoning_content']);
      addEntry(content, `c:${index}:reasoning`, delta['reasoning']);
      addEntry(content, `c:${index}:reasoning`, delta['reasoning_text']);
      const toolCalls = delta['tool_calls'];
      if (Array.isArray(toolCalls)) {
        for (let tc = 0; tc < toolCalls.length; tc += 1) {
          const call = toolCalls[tc];
          if (!isObject(call)) continue;
          const callIndex = typeof call['index'] === 'number' ? call['index'] : tc;
          const fn = isObject(call['function']) ? call['function'] : null;
          if (fn === null) continue;
          addEntry(content, `c:${index}:tool:${callIndex}:args`, fn['arguments']);
          if (typeof fn['name'] === 'string' && fn['name'].length > 0) content.snapshots.push(fn['name']);
        }
      }
      const legacy = delta['function_call'];
      if (isObject(legacy)) {
        addEntry(content, `c:${index}:function:args`, legacy['arguments']);
        if (typeof legacy['name'] === 'string' && legacy['name'].length > 0) content.snapshots.push(legacy['name']);
      }
    }
    if (typeof choice['text'] === 'string' && choice['text'].length > 0) content.snapshots.push(choice['text']);
    if (typeof choice['content'] === 'string' && choice['content'].length > 0) content.snapshots.push(choice['content']);
  }
}

function responsesFrame(payload: JsonObject, content: FrameContent): void {
  const type = typeof payload['type'] === 'string' ? payload['type'] : '';
  if (type.endsWith('.delta')) {
    const itemId = asString(payload['item_id']) ?? '';
    const contentIndex = typeof payload['content_index'] === 'number' ? payload['content_index'] : 0;
    const delta = payload['delta'];
    if (type.startsWith('response.function_call_arguments.')) {
      addEntry(content, `r:${itemId}:${String(payload['output_index'] ?? 0)}:args`, delta);
    } else if (type.includes('refusal')) {
      addEntry(content, `r:${itemId}:${contentIndex}:refusal`, delta);
    } else if (type.includes('reasoning')) {
      addEntry(content, `r:${itemId}:${contentIndex}:reasoning`, delta);
    } else {
      addEntry(content, `r:${itemId}:${contentIndex}:text`, delta);
    }
    return;
  }
  if (type.endsWith('.done') && (type.includes('function_call_arguments') || type.includes('output_text') || type.includes('refusal'))) {
    if (typeof payload['arguments'] === 'string') content.snapshots.push(payload['arguments']);
    if (typeof payload['text'] === 'string') content.snapshots.push(payload['text']);
    if (typeof payload['refusal'] === 'string') content.snapshots.push(payload['refusal']);
    return;
  }
  if (type === 'response.content_part.added') {
    const part = payload['part'];
    if (isObject(part)) {
      if (typeof part['text'] === 'string') content.snapshots.push(part['text']);
      if (typeof part['refusal'] === 'string') content.snapshots.push(part['refusal']);
    }
    return;
  }
  if (type === 'response.output_item.added' || type === 'response.output_item.done') {
    const item = payload['item'];
    if (isObject(item)) {
      if (typeof item['name'] === 'string' && item['name'].length > 0) content.snapshots.push(item['name']);
      if (typeof item['arguments'] === 'string' && item['arguments'].length > 0) content.snapshots.push(item['arguments']);
      if (typeof item['content'] === 'string' && item['content'].length > 0) content.snapshots.push(item['content']);
      if (Array.isArray(item['content'])) stringLeaves(item['content'], content.snapshots);
    }
    return;
  }
  if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
    const response = payload['response'];
    if (isObject(response)) {
      if (Array.isArray(response['output'])) stringLeaves(response['output'], content.snapshots);
      if (typeof response['output_text'] === 'string') content.snapshots.push(response['output_text']);
      if (isObject(response['error']) && typeof response['error']['message'] === 'string') {
        content.snapshots.push(response['error']['message']);
      }
    }
    return;
  }
  if (type === 'error') {
    if (typeof payload['message'] === 'string') content.snapshots.push(payload['message']);
    if (isObject(payload['error']) && typeof payload['error']['message'] === 'string') {
      content.snapshots.push(payload['error']['message']);
    }
  }
}

function messagesFrame(payload: JsonObject, content: FrameContent): void {
  const type = typeof payload['type'] === 'string' ? payload['type'] : '';
  if (type === 'content_block_delta') {
    const index = typeof payload['index'] === 'number' ? payload['index'] : 0;
    const delta = payload['delta'];
    if (!isObject(delta)) return;
    if (delta['type'] === 'text_delta') addEntry(content, `m:${index}:text`, delta['text']);
    else if (delta['type'] === 'input_json_delta') addEntry(content, `m:${index}:args`, delta['partial_json']);
    else if (delta['type'] === 'thinking_delta') addEntry(content, `m:${index}:thinking`, delta['thinking']);
    else if (typeof delta['signature'] === 'string') content.snapshots.push(delta['signature']);
    return;
  }
  if (type === 'content_block_start') {
    const index = typeof payload['index'] === 'number' ? payload['index'] : 0;
    const block = payload['content_block'];
    if (isObject(block)) {
      if (block['type'] === 'text') addEntry(content, `m:${index}:text`, block['text']);
      else if (block['type'] === 'thinking') addEntry(content, `m:${index}:thinking`, block['thinking']);
      else if (block['type'] === 'tool_use') {
        if (typeof block['name'] === 'string' && block['name'].length > 0) content.snapshots.push(block['name']);
        if (isObject(block['input']) && Object.keys(block['input']).length > 0) {
          content.snapshots.push(JSON.stringify(block['input']));
        }
      }
    }
    return;
  }
  if (type === 'message_start') {
    const message = payload['message'];
    if (isObject(message) && Array.isArray(message['content'])) stringLeaves(message['content'], content.snapshots);
    return;
  }
  if (type === 'error') {
    if (typeof payload['message'] === 'string') content.snapshots.push(payload['message']);
    if (isObject(payload['error']) && typeof payload['error']['message'] === 'string') {
      content.snapshots.push(payload['error']['message']);
    }
  }
}

function extractContent(protocol: EntryProtocol, frameText: string): FrameContent {
  const content = emptyContent();
  const dataLines: string[] = [];
  for (const rawLine of frameText.split(/\r?\n/)) {
    if (!rawLine.startsWith('data:')) continue;
    dataLines.push(rawLine.slice(rawLine.startsWith('data: ') ? 6 : 5));
  }
  if (dataLines.length === 0) return content;
  const data = dataLines.join('\n').trim();
  if (data.length === 0 || data === '[DONE]') return content;
  // CC-081 F-081-08: every string literal in the complete bounded frame data
  // is inspected after ordinary JSON decoding — property names and values,
  // duplicate keys and malformed or truncated literals included. This runs
  // whether or not the frame also contributed logical-channel entries, so a
  // metadata field cannot slip past a frame that carries legitimate content.
  for (const value of decodedJsonStrings(data)) {
    if (value.length > 0) content.snapshots.push(value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    // An unparseable frame still may quote a credential; scan the raw text.
    content.snapshots.push(data);
    return content;
  }
  if (!isObject(parsed)) return content;
  if (protocol === 'anthropic-messages') messagesFrame(parsed, content);
  else if (protocol === 'openai-responses') responsesFrame(parsed, content);
  else chatFrame(parsed, content);
  return content;
}

export class StreamContentGuard {
  private readonly needles: string[];
  private readonly maxNeedle: number;
  private readonly protocol: EntryProtocol;
  private buffer: Buffer = Buffer.alloc(0);
  private pending: PendingFrame[] = [];
  private pendingChars = 0;
  private readonly channels = new Map<string, ChannelState>();
  private blocked = false;
  private ended = false;

  constructor(protocol: EntryProtocol, secrets: readonly string[]) {
    this.protocol = protocol;
    const forms = new Set<string>();
    for (const secret of secrets) {
      for (const form of secretForms(secret)) forms.add(form);
    }
    this.needles = [...forms].sort((a, b) => b.length - a.length);
    this.maxNeedle = this.needles.reduce((max, needle) => Math.max(max, needle.length), 0);
  }

  get isBlocked(): boolean {
    return this.blocked;
  }

  /** Number of channels, exposed for the bounded-channel tests. */
  get channelCount(): number {
    return this.channels.size;
  }

  private containsNeedle(text: string): boolean {
    for (const needle of this.needles) {
      if (text.includes(needle)) return true;
    }
    return false;
  }

  /** Longest suffix of `text` that is a proper prefix of a known form. */
  private holdLength(text: string): number {
    if (text.length === 0 || this.maxNeedle <= 1) return 0;
    let hold = 0;
    for (const needle of this.needles) {
      const max = Math.min(text.length, needle.length - 1);
      for (let k = max; k > hold; k -= 1) {
        if (text.endsWith(needle.slice(0, k))) {
          hold = k;
          break;
        }
      }
    }
    return hold;
  }

  private stop(): void {
    this.blocked = true;
    this.pending = [];
    this.pendingChars = 0;
    this.channels.clear();
  }

  private applyFrame(raw: Buffer, frameText: string): FrameContent {
    const content = extractContent(this.protocol, frameText);
    if (this.blocked) return content;
    for (const snapshot of content.snapshots) {
      if (this.containsNeedle(snapshot)) {
        this.stop();
        break;
      }
    }
    if (!this.blocked) {
      for (const entry of content.entries) {
        const state = this.channels.get(entry.channel) ?? { length: 0, tail: '' };
        const next = state.tail + entry.text;
        if (this.containsNeedle(next)) {
          this.stop();
          break;
        }
        const tailLimit = Math.max(0, this.maxNeedle - 1);
        this.channels.set(entry.channel, {
          length: state.length + entry.text.length,
          tail: tailLimit > 0 && next.length > tailLimit ? next.slice(next.length - tailLimit) : next,
        });
        if (this.channels.size > MAX_CHANNELS) {
          this.stop();
          break;
        }
      }
    }
    if (this.blocked) return content;
    this.pending.push({ raw, entries: content.entries });
    this.pendingChars += raw.length;
    return content;
  }

  private release(): Buffer {
    if (this.blocked || this.pending.length === 0) return Buffer.alloc(0);
    const holds = new Map<string, number>();
    for (const [channel, state] of this.channels) holds.set(channel, this.holdLength(state.tail));
    let releaseCount = 0;
    // A frame can be released when every channel it contributed to still keeps
    // at least its held suffix in the frames that remain behind it.
    const cumulative = new Map<string, number>();
    for (let i = 0; i < this.pending.length; i += 1) {
      const frame = this.pending[i];
      if (frame === undefined) break;
      for (const entry of frame.entries) {
        cumulative.set(entry.channel, (cumulative.get(entry.channel) ?? 0) + entry.text.length);
      }
      let removable = true;
      for (const [channel, consumed] of cumulative) {
        const total = this.channels.get(channel)?.length ?? 0;
        if (total - consumed < (holds.get(channel) ?? 0)) {
          removable = false;
          break;
        }
      }
      if (!removable) break;
      releaseCount = i + 1;
    }
    if (releaseCount === 0) return Buffer.alloc(0);
    const released = this.pending.slice(0, releaseCount);
    this.pending = this.pending.slice(releaseCount);
    this.pendingChars = 0;
    for (const frame of this.pending) this.pendingChars += frame.raw.length;
    const tailLimit = Math.max(0, this.maxNeedle - 1);
    for (const frame of released) {
      for (const entry of frame.entries) {
        const state = this.channels.get(entry.channel);
        if (state === undefined) continue;
        const length = Math.max(0, state.length - entry.text.length);
        if (length === 0) {
          this.channels.delete(entry.channel);
          continue;
        }
        const tail = state.tail.length > length ? state.tail.slice(state.tail.length - length) : state.tail;
        this.channels.set(entry.channel, {
          length,
          tail: tailLimit > 0 && tail.length > tailLimit ? tail.slice(tail.length - tailLimit) : tail,
        });
      }
    }
    return Buffer.concat(released.map((frame) => frame.raw));
  }

  private drain(): Buffer {
    const out: Buffer[] = [];
    for (;;) {
      if (this.blocked) break;
      const lf = this.buffer.indexOf('\n\n');
      const crlf = this.buffer.indexOf('\r\n\r\n');
      let index = -1;
      let separator = 0;
      if (lf !== -1 && (crlf === -1 || lf < crlf)) {
        index = lf;
        separator = 2;
      } else if (crlf !== -1) {
        index = crlf;
        separator = 4;
      }
      if (index === -1) break;
      const end = index + separator;
      const raw = this.buffer.subarray(0, end);
      this.buffer = this.buffer.subarray(end);
      if (raw.length > MAX_FRAME_CHARS) {
        this.stop();
        break;
      }
      this.applyFrame(raw, raw.toString('utf8'));
      const released = this.release();
      if (released.length > 0) out.push(released);
      if (this.pending.length > MAX_PENDING_FRAMES || this.pendingChars > MAX_PENDING_CHARS) this.stop();
    }
    if (!this.blocked && this.buffer.length > MAX_FRAME_CHARS) this.stop();
    return Buffer.concat(out);
  }

  /** Feed downstream SSE bytes; returns the bytes that may be sent now. */
  push(chunk: Buffer): Buffer {
    if (this.ended) return Buffer.alloc(0);
    if (this.blocked) return Buffer.alloc(0);
    if (chunk.length === 0) return Buffer.alloc(0);
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
    return this.drain();
  }

  /** End of stream: release every held frame after one last complete scan. */
  end(): Buffer {
    if (this.ended) return Buffer.alloc(0);
    this.ended = true;
    if (this.blocked) return Buffer.alloc(0);
    const out: Buffer[] = [];
    if (this.buffer.length > 0) {
      const tail = this.buffer;
      this.buffer = Buffer.alloc(0);
      if (tail.length > MAX_FRAME_CHARS) {
        this.stop();
        return Buffer.alloc(0);
      }
      this.applyFrame(tail, tail.toString('utf8'));
      if (this.blocked) return Buffer.alloc(0);
    }
    // No more content can arrive: any held suffix is now proven incomplete.
    for (const frame of this.pending) out.push(frame.raw);
    this.pending = [];
    this.pendingChars = 0;
    this.channels.clear();
    return Buffer.concat(out);
  }
}
