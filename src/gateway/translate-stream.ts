import { SseParser } from '../sse.js';
import { anthropicError, anthropicUsage, messageIdFor, stopReasonOf } from './translate-response.js';
import { argumentsAreJsonObject, responsesStreamTerminalProblem } from './response-fact.js';
import type { JsonObject } from './types.js';

/**
 * OpenAI Responses SSE -> Anthropic Messages SSE (M02, T02, S01/S02).
 *
 * Lifecycle rules implemented here:
 *   - message_start is emitted once, before any content block;
 *   - block indexes are assigned in first-appearance order (text and tool_use
 *     share the same counter, as Anthropic requires);
 *   - every opened block gets exactly one content_block_stop, emitted before
 *     message_delta;
 *   - message_delta comes after all blocks are closed and carries the stop
 *     reason and usage; message_stop is unique and is the last event;
 *   - an upstream failure or a stream that ends without a terminal response
 *     emits an Anthropic `error` event and never a fabricated message_stop.
 */

export function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

interface BlockState {
  index: number;
  type: 'text' | 'tool_use';
  itemId: string;
  text: string;
  arguments: string;
  toolCallId: string;
  toolName: string;
  open: boolean;
}

export interface AnthropicStreamOptions {
  /** Inbound model name echoed back in message_start. */
  model: string;
  /** Anthropic `anthropic-version` is not echoed in stream events; kept for parity with callers. */
  anthropicVersion?: string;
  /** Override the message id (tests). */
  messageId?: string;
}

export class AnthropicStreamTranslator {
  private readonly parser = new SseParser();
  private readonly blocks: BlockState[] = [];
  private readonly textBlocks = new Map<string, BlockState>();
  private readonly toolBlocks = new Map<string, BlockState>();
  /** Tool calls whose name/arguments have not yet been confirmed. */
  private readonly pendingToolMeta = new Map<string, { callId: string; name: string }>();
  private readonly pendingToolArgs = new Map<string, string>();
  private readonly itemIdByOutput = new Map<number, string>();
  private readonly itemOrder: string[] = [];
  private started = false;
  private messageId: string;
  private nextIndex = 0;
  private inputTokens = 0;
  private cachedInputTokens: number | undefined;
  private finished = false;
  private failed = false;
  private sawToolUse = false;

  constructor(private readonly options: AnthropicStreamOptions) {
    this.messageId = options.messageId ?? messageIdFor(undefined);
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get isFailed(): boolean {
    return this.failed;
  }

  get hasStarted(): boolean {
    return this.started;
  }

  /** Feed raw upstream bytes; returns the Anthropic SSE text to forward. */
  push(chunk: Uint8Array): string {
    return this.handleFrames(this.parser.push(chunk));
  }

  /** Call when the upstream stream closes. */
  end(): string {
    return this.handleFrames(this.parser.end());
  }

  private handleFrames(frames: ReturnType<SseParser['push']>): string {
    let out = '';
    for (const frame of frames) {
      if (this.finished || this.failed) break;
      out += this.handleFrame(frame.event, frame.data);
    }
    return out;
  }

  private emitStart(): string {
    if (this.started) return '';
    this.started = true;
    const usage: JsonObject = { input_tokens: this.inputTokens, output_tokens: 0 };
    if (this.cachedInputTokens !== undefined && this.cachedInputTokens > 0) {
      usage['cache_read_input_tokens'] = this.cachedInputTokens;
    }
    return sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: this.messageId,
        type: 'message',
        role: 'assistant',
        model: this.options.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
  }

  private noteUsage(usage: unknown): void {
    if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return;
    const u = usage as JsonObject;
    if (typeof u['input_tokens'] === 'number') this.inputTokens = u['input_tokens'];
    const details = u['input_tokens_details'];
    if (details !== null && typeof details === 'object' && !Array.isArray(details)) {
      const cached = (details as JsonObject)['cached_tokens'];
      if (typeof cached === 'number' && cached > 0) this.cachedInputTokens = cached;
    }
  }

  private openTextBlock(itemId: string, contentIndex: number): BlockState {
    const key = `${itemId}:${contentIndex}`;
    const existing = this.textBlocks.get(key);
    if (existing !== undefined && existing.open) return existing;
    const block: BlockState = {
      index: this.nextIndex++,
      type: 'text',
      itemId,
      text: '',
      arguments: '',
      toolCallId: '',
      toolName: '',
      open: true,
    };
    this.blocks.push(block);
    this.textBlocks.set(key, block);
    return block;
  }

  private openToolBlock(itemId: string, callId: string, name: string): BlockState {
    const existing = this.toolBlocks.get(itemId);
    if (existing !== undefined) return existing;
    const block: BlockState = {
      index: this.nextIndex++,
      type: 'tool_use',
      itemId,
      text: '',
      arguments: '',
      toolCallId: callId,
      toolName: name,
      open: true,
    };
    this.blocks.push(block);
    this.toolBlocks.set(itemId, block);
    this.sawToolUse = true;
    return block;
  }

  private blockStartEvent(block: BlockState): string {
    if (block.type === 'text') {
      return sseEvent('content_block_start', {
        type: 'content_block_start',
        index: block.index,
        content_block: { type: 'text', text: '' },
      });
    }
    return sseEvent('content_block_start', {
      type: 'content_block_start',
      index: block.index,
      content_block: { type: 'tool_use', id: block.toolCallId, name: block.toolName, input: {} },
    });
  }

  private textDelta(block: BlockState, text: string): string {
    if (text.length === 0) return '';
    block.text += text;
    return sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: block.index,
      delta: { type: 'text_delta', text },
    });
  }

  private argumentsDelta(block: BlockState, partial: string): string {
    if (partial.length === 0) return '';
    block.arguments += partial;
    return sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: block.index,
      delta: { type: 'input_json_delta', partial_json: partial },
    });
  }

  private closeBlock(block: BlockState): string {
    if (!block.open) return '';
    block.open = false;
    return sseEvent('content_block_stop', { type: 'content_block_stop', index: block.index });
  }

  private closeAll(onlyItemId?: string): string {
    let out = '';
    for (const block of this.blocks) {
      if (!block.open) continue;
      if (onlyItemId !== undefined && block.itemId !== onlyItemId) continue;
      out += this.closeBlock(block);
    }
    return out;
  }

  private handleFrame(eventName: string | undefined, data: string): string {
    if (data === '[DONE]') {
      // Some upstreams terminate with [DONE] instead of response.completed.
      // It is a transport terminator only; a real terminal event must have
      // arrived for the stream to count as complete.
      return '';
    }
    let payload: JsonObject;
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
      payload = parsed as JsonObject;
    } catch {
      return '';
    }
    const type = typeof payload['type'] === 'string' ? payload['type'] : eventName ?? '';
    let out = '';

    if (type === 'response.created' || type === 'response.in_progress') {
      const response = payload['response'];
      if (response !== null && typeof response === 'object' && !Array.isArray(response)) {
        const r = response as JsonObject;
        if (typeof r['id'] === 'string' && r['id'].length > 0 && this.options.messageId === undefined) {
          this.messageId = messageIdFor(r['id']);
        }
        this.noteUsage(r['usage']);
      }
      out += this.emitStart();
      // Seed content that some providers include at item add time.
      return out;
    }

    if (type === 'response.output_item.added') {
      out += this.emitStart();
      const item = payload['item'];
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const it = item as JsonObject;
        const itemId = typeof it['id'] === 'string' && it['id'].length > 0 ? it['id'] : `item_${this.itemOrder.length}`;
        if (typeof payload['output_index'] === 'number') this.itemIdByOutput.set(payload['output_index'], itemId);
        if (!this.itemOrder.includes(itemId)) this.itemOrder.push(itemId);
        if (it['type'] === 'function_call') {
          const callId =
            typeof it['call_id'] === 'string' && it['call_id'].length > 0
              ? it['call_id']
              : typeof it['id'] === 'string'
                ? it['id']
                : `toolu_${this.nextIndex}`;
          const name = typeof it['name'] === 'string' ? it['name'] : '';
          if (!this.toolBlocks.has(itemId)) {
            if (name.trim().length === 0) {
              // X7: never open a tool_use block with an empty name. Some
              // upstreams state the name only on the done item; hold the call
              // (and its argument fragments) until it is known.
              this.pendingToolMeta.set(itemId, { callId, name });
              if (typeof it['arguments'] === 'string' && it['arguments'].length > 0) {
                this.pendingToolArgs.set(itemId, it['arguments']);
              }
            } else {
              const block = this.openToolBlock(itemId, callId, name);
              out += this.blockStartEvent(block);
              if (typeof it['arguments'] === 'string' && it['arguments'].length > 0) {
                out += this.argumentsDelta(block, it['arguments']);
              }
            }
          }
        }
      }
      return out;
    }

    if (type === 'response.content_part.added') {
      out += this.emitStart();
      const part = payload['part'];
      if (part !== null && typeof part === 'object' && !Array.isArray(part)) {
        const p = part as JsonObject;
        if (p['type'] === 'output_text' || p['type'] === 'text' || p['type'] === 'refusal') {
          const itemId = typeof payload['item_id'] === 'string' ? payload['item_id'] : 'item_0';
          const contentIndex = typeof payload['content_index'] === 'number' ? payload['content_index'] : 0;
          const block = this.openTextBlock(itemId, contentIndex);
          out += this.blockStartEvent(block);
          const seed = typeof p['text'] === 'string' ? p['text'] : typeof p['refusal'] === 'string' ? p['refusal'] : '';
          if (seed.length > 0) out += this.textDelta(block, seed);
        }
      }
      return out;
    }

    if (type === 'response.output_text.delta' || type === 'response.text.delta') {
      out += this.emitStart();
      const delta = typeof payload['delta'] === 'string' ? payload['delta'] : '';
      if (delta.length > 0) {
        const itemId = typeof payload['item_id'] === 'string' ? payload['item_id'] : 'item_0';
        const contentIndex = typeof payload['content_index'] === 'number' ? payload['content_index'] : 0;
        const block = this.openTextBlock(itemId, contentIndex);
        if (block.open) out += this.textDelta(block, delta);
      }
      return out;
    }

    if (type === 'response.refusal.delta') {
      out += this.emitStart();
      const delta = typeof payload['delta'] === 'string' ? payload['delta'] : '';
      if (delta.length > 0) {
        const itemId = typeof payload['item_id'] === 'string' ? payload['item_id'] : 'item_0';
        const contentIndex = typeof payload['content_index'] === 'number' ? payload['content_index'] : 0;
        const block = this.openTextBlock(itemId, contentIndex);
        if (block.open) out += this.textDelta(block, delta);
      }
      return out;
    }

    if (type === 'response.output_text.done' || type === 'response.text.done' || type === 'response.refusal.done') {
      out += this.emitStart();
      const itemId = typeof payload['item_id'] === 'string' ? payload['item_id'] : 'item_0';
      const contentIndex = typeof payload['content_index'] === 'number' ? payload['content_index'] : 0;
      const key = `${itemId}:${contentIndex}`;
      const existing = this.textBlocks.get(key);
      const full = typeof payload['text'] === 'string' ? payload['text'] : typeof payload['refusal'] === 'string' ? payload['refusal'] : '';
      const block = existing ?? this.openTextBlock(itemId, contentIndex);
      if (existing === undefined) out += this.blockStartEvent(block);
      if (block.open && full.length > block.text.length && full.startsWith(block.text)) {
        out += this.textDelta(block, full.slice(block.text.length));
      }
      out += this.closeBlock(block);
      return out;
    }

    if (type === 'response.content_part.done') {
      const itemId = typeof payload['item_id'] === 'string' ? payload['item_id'] : 'item_0';
      const contentIndex = typeof payload['content_index'] === 'number' ? payload['content_index'] : 0;
      const block = this.textBlocks.get(`${itemId}:${contentIndex}`);
      const part = payload['part'];
      if (block !== undefined && part !== null && typeof part === 'object' && !Array.isArray(part)) {
        const p = part as JsonObject;
        const full = typeof p['text'] === 'string' ? p['text'] : typeof p['refusal'] === 'string' ? p['refusal'] : '';
        if (block.open && full.length > block.text.length && full.startsWith(block.text)) {
          out += this.textDelta(block, full.slice(block.text.length));
        }
        out += this.closeBlock(block);
      }
      return out;
    }

    if (type === 'response.function_call_arguments.delta') {
      out += this.emitStart();
      const outputIndex = typeof payload['output_index'] === 'number' ? payload['output_index'] : 0;
      const itemId =
        typeof payload['item_id'] === 'string'
          ? payload['item_id']
          : this.itemIdByOutput.get(outputIndex) ?? `call_${outputIndex}`;
      const delta = typeof payload['delta'] === 'string' ? payload['delta'] : '';
      const block = this.toolBlocks.get(itemId);
      if (block !== undefined && block.open && delta.length > 0) out += this.argumentsDelta(block, delta);
      else if (block === undefined && delta.length > 0) {
        this.pendingToolArgs.set(itemId, (this.pendingToolArgs.get(itemId) ?? '') + delta);
      }
      return out;
    }

    if (type === 'response.function_call_arguments.done') {
      const outputIndex = typeof payload['output_index'] === 'number' ? payload['output_index'] : 0;
      const itemId =
        typeof payload['item_id'] === 'string'
          ? payload['item_id']
          : this.itemIdByOutput.get(outputIndex) ?? `call_${outputIndex}`;
      const block = this.toolBlocks.get(itemId);
      const full = typeof payload['arguments'] === 'string' ? payload['arguments'] : '';
      if (block !== undefined && block.open && full.length > block.arguments.length && full.startsWith(block.arguments)) {
        out += this.argumentsDelta(block, full.slice(block.arguments.length));
      } else if (block === undefined && full.length > 0) {
        const pending = this.pendingToolArgs.get(itemId) ?? '';
        if (full.startsWith(pending)) this.pendingToolArgs.set(itemId, full);
      }
      return out;
    }

    if (type === 'response.output_item.done') {
      const item = payload['item'];
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const it = item as JsonObject;
        const outputIndex = typeof payload['output_index'] === 'number' ? payload['output_index'] : 0;
        const itemId =
          typeof it['id'] === 'string' && it['id'].length > 0
            ? it['id']
            : this.itemIdByOutput.get(outputIndex) ?? `item_${outputIndex}`;
        if (it['type'] === 'function_call') {
          const pending = this.pendingToolMeta.get(itemId);
          let block = this.toolBlocks.get(itemId);
          const name =
            typeof it['name'] === 'string' && it['name'].trim().length > 0
              ? it['name']
              : block?.toolName ?? pending?.name ?? '';
          const callId =
            typeof it['call_id'] === 'string' && it['call_id'].length > 0
              ? it['call_id']
              : block?.toolCallId ?? pending?.callId ?? itemId;
          const full = typeof it['arguments'] === 'string' ? it['arguments'] : '';
          const buffered = block !== undefined ? block.arguments : this.pendingToolArgs.get(itemId) ?? '';
          const argsText = full.length > 0 ? full : buffered;
          const itemStatus = typeof it['status'] === 'string' ? it['status'] : 'completed';
          // X7: the done item is the last point where a call becomes
          // callable. Without a name or JSON-object arguments (or an id) it is
          // never emitted as a tool_use block.
          if (itemStatus !== 'incomplete') {
            if (name.trim().length === 0) return this.fail('upstream returned a function_call without a name');
            if (callId.length === 0) return this.fail('upstream returned a function_call without an id');
            if (!argumentsAreJsonObject(argsText)) {
              return this.fail('upstream returned function_call arguments that are not a JSON object');
            }
          }
          if (block === undefined) {
            block = this.openToolBlock(itemId, callId, name);
            out += this.emitStart() + this.blockStartEvent(block);
            const held = this.pendingToolArgs.get(itemId) ?? '';
            if (held.length > 0) out += this.argumentsDelta(block, held);
          }
          if (block.open && full.length > block.arguments.length && full.startsWith(block.arguments)) {
            out += this.argumentsDelta(block, full.slice(block.arguments.length));
          }
          out += this.closeBlock(block);
          this.pendingToolMeta.delete(itemId);
          this.pendingToolArgs.delete(itemId);
        } else if (it['type'] === 'message') {
          const content = it['content'];
          const parts = Array.isArray(content)
            ? content
            : typeof content === 'string'
              ? [{ type: 'output_text', text: content }]
              : [];
          const textParts = parts.filter(
            (p): p is JsonObject =>
              p !== null &&
              typeof p === 'object' &&
              !Array.isArray(p) &&
              (((p as JsonObject)['type'] === 'output_text' || (p as JsonObject)['type'] === 'text' || (p as JsonObject)['type'] === 'refusal')),
          );
          // Any text part that never produced a done event is flushed and closed here.
          for (let i = 0; i < textParts.length; i += 1) {
            const part = textParts[i];
            if (part === undefined) continue;
            const full = typeof part['text'] === 'string' ? part['text'] : typeof part['refusal'] === 'string' ? part['refusal'] : '';
            const existing = this.textBlocks.get(`${itemId}:${i}`);
            if (existing === undefined && full.length > 0) {
              const block = this.openTextBlock(itemId, i);
              out += this.emitStart() + this.blockStartEvent(block);
              out += this.textDelta(block, full);
              out += this.closeBlock(block);
            } else if (existing !== undefined) {
              if (existing.open && full.length > existing.text.length && full.startsWith(existing.text)) {
                out += this.textDelta(existing, full.slice(existing.text.length));
              }
              out += this.closeBlock(existing);
            }
          }
          // Close any other still-open text block for this item.
          for (const b of this.blocks) {
            if (b.type === 'text' && b.itemId === itemId && b.open && !textParts.some((_, i) => this.textBlocks.get(`${itemId}:${i}`) === b)) {
              out += this.closeBlock(b);
            }
          }
        }
      }
      return out;
    }

    if (type === 'response.completed' || type === 'response.incomplete') {
      const response = payload['response'];
      if (response === null || typeof response !== 'object' || Array.isArray(response)) {
        return this.fail('upstream returned a malformed terminal response');
      }
      const r = response as JsonObject;
      const problem = responsesStreamTerminalProblem(type, r);
      if (problem !== null) return this.fail(problem);
      if (type === 'response.completed') {
        const toolProblem = this.translatedToolProblem();
        if (toolProblem !== null) return this.fail(toolProblem);
      }
      this.noteUsage(r['usage']);
      out += this.finish(String(r['status'] ?? (type === 'response.incomplete' ? 'incomplete' : 'completed')), r);
      return out;
    }

    if (type === 'response.failed') {
      const response = payload['response'];
      let message = 'upstream response failed';
      if (response !== null && typeof response === 'object' && !Array.isArray(response)) {
        const err = (response as JsonObject)['error'];
        if (err !== null && typeof err === 'object' && !Array.isArray(err)) {
          const m = (err as JsonObject)['message'];
          if (typeof m === 'string' && m.length > 0) message = m;
        }
      }
      out += this.fail(message);
      return out;
    }

    if (type === 'error') {
      const err = payload['error'];
      let message = typeof payload['message'] === 'string' ? payload['message'] : 'upstream stream error';
      if (err !== null && typeof err === 'object' && !Array.isArray(err)) {
        const m = (err as JsonObject)['message'];
        if (typeof m === 'string' && m.length > 0) message = m;
      }
      out += this.fail(message);
      return out;
    }

    // ping, reasoning summaries, annotations, and other Responses-only events
    // have no Anthropic content equivalent.
    return out;
  }

  /** Tool calls streamed so far must be callable before a normal ending. */
  private translatedToolProblem(): string | null {
    for (const block of this.toolBlocks.values()) {
      if (block.toolName.trim().length === 0) return 'upstream streamed a function call without a name';
      if (block.toolCallId.trim().length === 0) return 'upstream streamed a function call without an id';
      if (!argumentsAreJsonObject(block.arguments)) {
        return 'upstream streamed function call arguments that are not a JSON object';
      }
    }
    return null;
  }

  private finish(status: string, response: JsonObject): string {
    if (this.finished || this.failed) return '';
    this.started = true;
    let out = '';
    // Partial completions keep their text but never emit tool calls from the
    // final payload: a truncated tool call is not executable evidence.
    const partial = status === 'incomplete';
    // Flush content the upstream only stated in its final response object.
    const output = Array.isArray(response['output']) ? response['output'] : [];
    for (const rawItem of output) {
      if (rawItem === null || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
      const item = rawItem as JsonObject;
      if (item['type'] === 'function_call') {
        if (partial) continue;
        const itemId = typeof item['id'] === 'string' && item['id'].length > 0 ? item['id'] : '';
        let block = itemId.length > 0 ? this.toolBlocks.get(itemId) : undefined;
        if (block === undefined) {
          // Tool call appears only in the final payload; emit it in order now.
          const callId =
            typeof item['call_id'] === 'string' && item['call_id'].length > 0
              ? item['call_id']
              : itemId.length > 0
                ? itemId
                : `toolu_${this.nextIndex}`;
          block = this.openToolBlock(itemId.length > 0 ? itemId : `final_${this.blocks.length}`, callId, typeof item['name'] === 'string' ? item['name'] : '');
          out += this.emitStart() + this.blockStartEvent(block);
        }
        const full = typeof item['arguments'] === 'string' ? item['arguments'] : '';
        if (block.open && full.length > block.arguments.length && full.startsWith(block.arguments)) {
          out += this.argumentsDelta(block, full.slice(block.arguments.length));
        }
      } else if (item['type'] === 'message') {
        const itemId = typeof item['id'] === 'string' && item['id'].length > 0 ? item['id'] : '';
        const content = item['content'];
        const parts = Array.isArray(content)
          ? content
          : typeof content === 'string'
            ? [{ type: 'output_text', text: content }]
            : [];
        for (let i = 0; i < parts.length; i += 1) {
          const part = parts[i];
          if (part === null || typeof part !== 'object' || Array.isArray(part)) continue;
          const p = part as JsonObject;
          const isText = p['type'] === 'output_text' || p['type'] === 'text' || p['type'] === 'refusal';
          if (!isText) continue;
          const full = typeof p['text'] === 'string' ? p['text'] : typeof p['refusal'] === 'string' ? p['refusal'] : '';
          const key = `${itemId}:${i}`;
          let block = this.textBlocks.get(key);
          if (block === undefined) {
            if (full.length === 0) continue;
            block = this.openTextBlock(itemId, i);
            out += this.emitStart() + this.blockStartEvent(block);
          }
          if (block.open && full.length > block.text.length && full.startsWith(block.text)) {
            out += this.textDelta(block, full.slice(block.text.length));
          }
        }
      }
    }
    out += this.closeAll();
    const incomplete = response['incomplete_details'];
    const incompleteReason =
      incomplete !== null && typeof incomplete === 'object' && !Array.isArray(incomplete)
        ? (incomplete as JsonObject)['reason']
        : undefined;
    const stopReason = stopReasonOf(status, incompleteReason, this.sawToolUse);
    const usage = anthropicUsage(response['usage']);
    if (this.cachedInputTokens !== undefined && this.cachedInputTokens > 0 && usage['cache_read_input_tokens'] === undefined) {
      usage['cache_read_input_tokens'] = this.cachedInputTokens;
    }
    if (usage['input_tokens'] === 0 && this.inputTokens > 0) usage['input_tokens'] = this.inputTokens;
    out += sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage,
    });
    out += sseEvent('message_stop', { type: 'message_stop' });
    this.finished = true;
    return out;
  }

  private fail(message: string): string {
    if (this.finished || this.failed) return '';
    this.failed = true;
    return sseEvent('error', anthropicError(502, message, 'api_error'));
  }

  /** Called when the upstream closes without a terminal event. */
  abort(message = 'upstream stream ended before response.completed'): string {
    if (this.finished || this.failed) return '';
    return this.fail(message);
  }
}
