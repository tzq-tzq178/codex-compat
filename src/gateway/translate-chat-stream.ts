import { SseParser } from '../sse.js';
import { anthropicError, messageIdFor } from './translate-response.js';
import { chatCompletionIdFor } from './translate-chat.js';
import { sseEvent } from './translate-stream.js';
import { argumentsAreJsonObject, responsesStreamTerminalProblem, selectChatChoice } from './response-fact.js';
import type { SseFrame } from '../types.js';
import type { JsonObject } from './types.js';

/**
 * Streaming translation for the Chat Completions protocol (0.6).
 *
 * Four surfaces share one SSE parser:
 *   - Chat -> Chat: validating pass-through (frames forwarded as they arrive);
 *   - Chat -> Anthropic Messages: one text block plus one tool_use block per
 *     assistant tool call;
 *   - Chat -> Responses: message item + function_call items streamed as
 *     output_text / function_call_arguments events;
 *   - Responses -> Chat: chat.completion.chunk frames ending in [DONE].
 *
 * Terminal rule for every chat-upstream surface: a stream counts as complete
 * only after a non-null finish_reason AND the `[DONE]` terminator. A stream
 * that ends without either one is reported as an error in the entry protocol;
 * nothing is fabricated to make a truncated stream look complete.
 */

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function chatErrorFrame(message: string): string {
  return `data: ${JSON.stringify({ error: { message, type: 'upstream_error', param: null, code: null } })}\n\n`;
}

function responsesStreamErrorFrame(message: string): string {
  return sseEvent('error', { type: 'error', code: 'server_error', message, param: null });
}

function errorMessageFrom(payload: JsonObject, fallback: string): string {
  const err = payload['error'];
  if (isRecord(err)) {
    const message = stringValue(err['message']);
    if (message !== undefined && message.length > 0) return message;
  }
  const direct = stringValue(payload['message']);
  return direct !== undefined && direct.length > 0 ? direct : fallback;
}

function finishReasonOf(choice: JsonObject): string | null {
  const raw = choice['finish_reason'];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

const CHAT_FINISH_REASONS = new Set(['stop', 'length', 'tool_calls', 'content_filter', 'function_call']);

/**
 * F-081-02: a chunk's choices must be readable as stream chunks. A non-object
 * element, a non-object delta or an unvouched finish_reason is malformed, not
 * something to skip silently.
 */
function chatChunkProblem(payload: JsonObject): string | null {
  const choices = payload['choices'];
  if (choices === undefined) return null;
  if (!Array.isArray(choices)) return 'upstream returned a malformed choice';
  const seen = new Set<string>();
  for (const raw of choices) {
    if (!isRecord(raw)) return 'upstream returned a malformed choice';
    const index = raw['index'];
    if (index !== undefined && index !== null) {
      if (typeof index !== 'number' && typeof index !== 'string') {
        return 'upstream returned a malformed choice index';
      }
      const key = `${typeof index}:${String(index)}`;
      if (seen.has(key)) return 'upstream returned duplicate choice indexes';
      seen.add(key);
    }
    const delta = raw['delta'];
    if (delta !== undefined && !isRecord(delta)) return 'upstream returned a malformed choice';
    const finish = raw['finish_reason'];
    if (finish !== undefined && finish !== null && typeof finish !== 'string') {
      return 'upstream returned a malformed finish_reason';
    }
    if (typeof finish === 'string' && finish.length > 0 && !CHAT_FINISH_REASONS.has(finish)) {
      return `upstream returned unknown finish_reason "${finish}"`;
    }
    if (isRecord(delta)) {
      if (delta['function_call'] !== undefined && delta['function_call'] !== null) {
        return 'upstream streamed a legacy function_call, which is not supported';
      }
      const toolCalls = delta['tool_calls'];
      if (toolCalls !== undefined && toolCalls !== null) {
        if (!Array.isArray(toolCalls)) return 'upstream returned malformed tool_calls';
        for (const call of toolCalls) {
          if (!isRecord(call)) return 'upstream returned a malformed tool call';
          const callIndex = call['index'];
          if (callIndex !== undefined && callIndex !== null && typeof callIndex !== 'number') {
            return 'upstream returned a malformed tool call index';
          }
          const fn = call['function'];
          if (fn !== undefined && fn !== null) {
            if (!isRecord(fn)) return 'upstream returned a malformed tool call';
            for (const field of ['name', 'arguments'] as const) {
              const value = fn[field];
              if (value !== undefined && value !== null && typeof value !== 'string') {
                return 'upstream returned a malformed tool call';
              }
            }
          }
        }
      }
    }
  }
  return null;
}

function parseChunk(data: string): { payload: JsonObject } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { error: 'upstream returned a non-JSON stream chunk' };
  }
  if (!isRecord(parsed)) return { error: 'upstream returned a non-object stream chunk' };
  if (parsed['error'] !== undefined) return { error: errorMessageFrom(parsed, 'upstream stream error') };
  return { payload: parsed };
}

interface ChatUsageNumbers {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cachedTokens?: number;
}

function noteChatUsage(payload: JsonObject): ChatUsageNumbers | undefined {
  const usage = payload['usage'];
  if (!isRecord(usage)) return undefined;
  const input = numberValue(usage['prompt_tokens']) ?? 0;
  const output = numberValue(usage['completion_tokens']) ?? 0;
  const total = numberValue(usage['total_tokens']);
  const details = isRecord(usage['prompt_tokens_details']) ? usage['prompt_tokens_details'] : undefined;
  const cached = details !== undefined ? numberValue(details['cached_tokens']) : undefined;
  const result: ChatUsageNumbers = { inputTokens: input, outputTokens: output };
  if (total !== undefined) result.totalTokens = total;
  if (cached !== undefined && cached > 0) result.cachedTokens = cached;
  return result;
}

export interface ChatPassThroughOptions {
  model: string;
}

/**
 * Chat Completions SSE -> Chat Completions SSE.
 *
 * Frames are re-emitted with only their `data:` payload (the chat protocol has
 * no named events). The validator requires both a finish_reason and `[DONE]`:
 * a connection that closes early turns into an OpenAI-shaped error frame
 * instead of a silent truncation.
 */
export class ChatStreamValidator {
  private readonly parser = new SseParser();
  private started = false;
  private finished = false;
  private failed = false;
  private sawDone = false;
  private sawFinishReason = false;
  private sawFrame = false;

  constructor(private readonly options: ChatPassThroughOptions) {
    void this.options;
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

  push(chunk: Uint8Array): string {
    return this.handleFrames(this.parser.push(chunk));
  }

  end(): string {
    const out = this.handleFrames(this.parser.end());
    if (this.finished || this.failed) return out;
    if (!this.sawFrame) return out + this.fail('upstream stream ended without sending any data');
    if (!this.sawFinishReason) return out + this.fail('upstream stream ended before a finish_reason');
    if (!this.sawDone) return out + this.fail('upstream stream ended before [DONE]');
    return out;
  }

  abort(message = 'upstream stream ended before [DONE]'): string {
    if (this.finished || this.failed) return '';
    return this.fail(message);
  }

  private handleFrames(frames: SseFrame[]): string {
    let out = '';
    for (const frame of frames) {
      if (this.finished || this.failed) break;
      out += this.handleFrame(frame.data);
    }
    return out;
  }

  private handleFrame(data: string): string {
    if (data === '') return '';
    this.started = true;
    this.sawFrame = true;
    if (data === '[DONE]') {
      if (!this.sawFinishReason) return this.fail('upstream stream sent [DONE] before a finish_reason');
      this.sawDone = true;
      this.finished = true;
      return 'data: [DONE]\n\n';
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return this.fail('upstream returned a non-JSON stream chunk');
    }
    if (!isRecord(parsed)) return this.fail('upstream returned a non-object stream chunk');
    if (parsed['error'] !== undefined) {
      // Upstream reported an error inside the stream; forward it as-is.
      this.failed = true;
      return `data: ${JSON.stringify(parsed)}\n\n`;
    }
    const choices = parsed['choices'];
    if (Array.isArray(choices)) {
      for (const rawChoice of choices) {
        if (isRecord(rawChoice) && finishReasonOf(rawChoice) !== null) {
          this.sawFinishReason = true;
        }
      }
    }
    return `data: ${JSON.stringify(parsed)}\n\n`;
  }

  private fail(message: string): string {
    if (this.finished || this.failed) return '';
    this.failed = true;
    return chatErrorFrame(message);
  }
}

interface AnthropicTextBlock {
  index: number;
  text: string;
  open: boolean;
}

interface AnthropicToolBlock {
  /** -1 until the block is announced at a name-complete signal or at finish. */
  index: number;
  callId: string;
  name: string;
  /** Every argument fragment received so far, in arrival order. */
  arguments: string;
  open: boolean;
}

export interface AnthropicFromChatStreamOptions {
  /** Inbound model name echoed in message_start. */
  model: string;
  /** Override the Anthropic message id (tests). */
  messageId?: string;
}

/** Chat Completions SSE -> Anthropic Messages SSE. */
export class AnthropicFromChatStreamTranslator {
  private readonly parser = new SseParser();
  private readonly toolBlocks = new Map<number, AnthropicToolBlock>();
  /** Argument fragments waiting for their block announcement, in arrival order. */
  private pendingToolArguments: { block: AnthropicToolBlock; fragment: string }[] = [];
  private messageId: string;
  private started = false;
  private finished = false;
  private failed = false;
  private textBlock: AnthropicTextBlock | null = null;
  private nextBlockIndex = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private cachedInputTokens: number | undefined;
  private finishReason: string | null = null;
  private messageIdLocked: boolean;

  constructor(private readonly options: AnthropicFromChatStreamOptions) {
    this.messageId = options.messageId ?? messageIdFor(undefined);
    this.messageIdLocked = options.messageId !== undefined;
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

  push(chunk: Uint8Array): string {
    return this.handleFrames(this.parser.push(chunk));
  }

  end(): string {
    const out = this.handleFrames(this.parser.end());
    if (this.finished || this.failed) return out;
    return out + this.fail('upstream stream ended before [DONE]');
  }

  abort(message = 'upstream stream ended before [DONE]'): string {
    if (this.finished || this.failed) return '';
    const tail = this.handleFrames(this.parser.end());
    if (this.finished || this.failed) return tail;
    return tail + this.fail(message);
  }

  private handleFrames(frames: SseFrame[]): string {
    let out = '';
    for (const frame of frames) {
      if (this.finished || this.failed) break;
      out += this.handleFrame(frame.data);
    }
    return out;
  }

  private handleFrame(data: string): string {
    if (data === '') return '';
    if (data === '[DONE]') {
      // The transport terminator alone is not a successful completion: the
      // protocol also requires a finish_reason on a choice.
      if (this.finishReason === null) return this.fail('upstream stream sent [DONE] before a finish_reason');
      return this.finish();
    }
    const parsed = parseChunk(data);
    if ('error' in parsed) return this.fail(parsed.error);
    const payload = parsed.payload;
    const problem = chatChunkProblem(payload);
    if (problem !== null) return this.fail(problem);

    const id = stringValue(payload['id']);
    if (id !== undefined && id.length > 0 && !this.started && !this.messageIdLocked) {
      this.messageId = messageIdFor(id);
    }
    const usage = noteChatUsage(payload);
    if (usage !== undefined) {
      this.inputTokens = usage.inputTokens;
      this.outputTokens = usage.outputTokens;
      if (usage.cachedTokens !== undefined) this.cachedInputTokens = usage.cachedTokens;
    }

    const choice = selectChatChoice(payload);
    if (choice === null) return '';
    let out = this.emitStart();
    const delta = isRecord(choice['delta']) ? choice['delta'] : {};

    const content = stringValue(delta['content']) ?? '';
    if (content.length > 0) out += this.textDelta(content);
    const refusal = stringValue(delta['refusal']) ?? '';
    if (refusal.length > 0) out += this.textDelta(refusal);

    const toolCalls = delta['tool_calls'];
    let nameFragmentSeen = false;
    if (Array.isArray(toolCalls)) {
      for (const rawCall of toolCalls) {
        if (this.collectToolDelta(rawCall)) nameFragmentSeen = true;
      }
    }

    const finishReason = finishReasonOf(choice);
    if (finishReason !== null) this.finishReason = finishReason;
    const partialFinish = finishReason === 'length' || finishReason === 'content_filter';
    // The announcement is bound to the name-complete signal: a frame that
    // carries no name fragment (or the finish). A frame that still carries
    // name fragments keeps every tool block buffered, so a same-frame
    // interleaving of name prefix / arguments / rest of name cannot announce a
    // truncated name. A partial finish never announces a fresh tool block.
    if (!nameFragmentSeen && !partialFinish) out += this.flushToolBlocks();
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

  private textDelta(text: string): string {
    let out = '';
    if (this.textBlock === null || !this.textBlock.open) {
      this.textBlock = { index: this.nextBlockIndex++, text: '', open: true };
      out += sseEvent('content_block_start', {
        type: 'content_block_start',
        index: this.textBlock.index,
        content_block: { type: 'text', text: '' },
      });
    }
    this.textBlock.text += text;
    out += sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: this.textBlock.index,
      delta: { type: 'text_delta', text },
    });
    return out;
  }

  private closeTextBlock(): string {
    if (this.textBlock === null || !this.textBlock.open) return '';
    this.textBlock.open = false;
    return sseEvent('content_block_stop', { type: 'content_block_stop', index: this.textBlock.index });
  }

  /**
   * Buffer one tool-call fragment. Returns true when the fragment carried a
   * name fragment: that keeps the block announcement buffered until a frame
   * without any name fragment (the name-complete signal) or the finish.
   */
  private collectToolDelta(rawCall: unknown): boolean {
    if (!isRecord(rawCall)) return false;
    const callIndex = numberValue(rawCall['index']) ?? 0;
    const id = stringValue(rawCall['id']) ?? '';
    const fn = isRecord(rawCall['function']) ? rawCall['function'] : {};
    const nameFragment = stringValue(fn['name']) ?? '';
    const argsFragment = stringValue(fn['arguments']) ?? '';

    let block = this.toolBlocks.get(callIndex);
    if (block === undefined) {
      if (nameFragment.length === 0 && argsFragment.length === 0 && id.length === 0) return false;
      block = {
        index: -1,
        callId: id.length > 0 ? id : `toolu_${this.toolBlocks.size}`,
        name: '',
        arguments: '',
        open: true,
      };
      this.toolBlocks.set(callIndex, block);
    }
    if (nameFragment.length > 0) block.name += nameFragment;
    if (argsFragment.length > 0) {
      block.arguments += argsFragment;
      this.pendingToolArguments.push({ block, fragment: argsFragment });
    }
    return nameFragment.length > 0;
  }

  /**
   * Announce every tool block that is still pending and replay its buffered
   * argument fragments, in chronological arrival order across all calls, after
   * the content_block_start events. Called on a frame without any name fragment
   * and at finish; this is what keeps content_block_start bound to the complete
   * name while preserving the upstream fragment interleaving.
   */
  private flushToolBlocks(allowStart = true): string {
    let out = '';
    if (allowStart) {
      for (const block of this.toolBlocks.values()) {
        if (block.index < 0 && block.name.trim().length === 0) continue;
        out += this.startToolBlock(block);
      }
    }
    const remaining: { block: AnthropicToolBlock; fragment: string }[] = [];
    for (const entry of this.pendingToolArguments) {
      if (entry.block.index < 0) {
        remaining.push(entry);
        continue;
      }
      out += sseEvent('content_block_delta', {
        type: 'content_block_delta',
        index: entry.block.index,
        delta: { type: 'input_json_delta', partial_json: entry.fragment },
      });
    }
    this.pendingToolArguments = remaining;
    return out;
  }

  private startToolBlock(block: AnthropicToolBlock): string {
    if (block.index >= 0) return '';
    if (block.name.trim().length === 0) return '';
    // Content blocks must stream sequentially; close an open text block first.
    let out = this.closeTextBlock();
    block.index = this.nextBlockIndex++;
    out += sseEvent('content_block_start', {
      type: 'content_block_start',
      index: block.index,
      content_block: { type: 'tool_use', id: block.callId, name: block.name, input: {} },
    });
    return out;
  }

  /** Tool calls streamed so far must be callable before a normal ending. */
  private toolEvidenceProblem(): string | null {
    for (const block of this.toolBlocks.values()) {
      if (block.name.trim().length === 0) return 'upstream streamed a function call without a name';
      if (block.callId.trim().length === 0) return 'upstream streamed a function call without an id';
      if (!argumentsAreJsonObject(block.arguments)) {
        return 'upstream streamed function call arguments that are not a JSON object';
      }
    }
    return null;
  }

  private finish(): string {
    if (this.finished || this.failed) return '';
    const finishReason = this.finishReason;
    if (finishReason === 'function_call') {
      return this.fail('upstream finished with legacy function_call, which is not supported');
    }
    const partial = finishReason === 'length' || finishReason === 'content_filter';
    if (!partial && finishReason === 'tool_calls' && this.toolBlocks.size === 0) {
      return this.fail('upstream finished with tool_calls but sent no tool calls');
    }
    if (!partial) {
      const problem = this.toolEvidenceProblem();
      if (problem !== null) return this.fail(problem);
    }
    let out = this.emitStart();
    out += this.flushToolBlocks(!partial);
    out += this.closeTextBlock();
    for (const block of this.toolBlocks.values()) {
      if (block.index < 0 || !block.open) continue;
      block.open = false;
      out += sseEvent('content_block_stop', { type: 'content_block_stop', index: block.index });
    }
    let stopReason: string;
    if (partial) {
      stopReason = finishReason === 'length' ? 'max_tokens' : 'refusal';
    } else if (finishReason === 'tool_calls') stopReason = 'tool_use';
    else stopReason = 'end_turn';
    const usage: JsonObject = { input_tokens: this.inputTokens, output_tokens: this.outputTokens };
    if (this.cachedInputTokens !== undefined && this.cachedInputTokens > 0) {
      usage['cache_read_input_tokens'] = this.cachedInputTokens;
    }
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
}

interface ResponsesMessageItem {
  id: string;
  outputIndex: number;
  text: string;
}

interface ResponsesToolItem {
  callIndex: number;
  id: string;
  /** -1 until the output item is announced at a name-complete signal or at finish. */
  outputIndex: number;
  callId: string;
  name: string;
  /** Every argument fragment received so far, in arrival order. */
  args: string;
  started: boolean;
}

export interface ResponsesFromChatStreamOptions {
  /** Inbound model name echoed in the response envelope. */
  model: string;
  /** Override the response id (tests). */
  responseId?: string;
}

/** Chat Completions SSE -> OpenAI Responses SSE. */
export class ResponsesFromChatStreamTranslator {
  private readonly parser = new SseParser();
  private readonly toolItems = new Map<number, ResponsesToolItem>();
  /** Argument fragments waiting for their item announcement, in arrival order. */
  private pendingToolArgs: { item: ResponsesToolItem; fragment: string }[] = [];
  private messageItem: ResponsesMessageItem | null = null;
  private responseId: string | undefined;
  private created = Math.floor(Date.now() / 1000);
  private started = false;
  private finished = false;
  private failed = false;
  private nextOutputIndex = 0;
  private finishReason: string | null = null;
  private usage: JsonObject | undefined;

  constructor(private readonly options: ResponsesFromChatStreamOptions) {
    this.responseId = options.responseId;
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

  push(chunk: Uint8Array): string {
    return this.handleFrames(this.parser.push(chunk));
  }

  end(): string {
    const out = this.handleFrames(this.parser.end());
    if (this.finished || this.failed) return out;
    return out + this.fail('upstream stream ended before [DONE]');
  }

  abort(message = 'upstream stream ended before [DONE]'): string {
    if (this.finished || this.failed) return '';
    const tail = this.handleFrames(this.parser.end());
    if (this.finished || this.failed) return tail;
    return tail + this.fail(message);
  }

  private handleFrames(frames: SseFrame[]): string {
    let out = '';
    for (const frame of frames) {
      if (this.finished || this.failed) break;
      out += this.handleFrame(frame.data);
    }
    return out;
  }

  private handleFrame(data: string): string {
    if (data === '') return '';
    if (data === '[DONE]') {
      // [DONE] without a finish_reason is an incomplete stream, not a success.
      if (this.finishReason === null) return this.fail('upstream stream sent [DONE] before a finish_reason');
      return this.finish();
    }
    const parsed = parseChunk(data);
    if ('error' in parsed) return this.fail(parsed.error);
    const payload = parsed.payload;
    const problem = chatChunkProblem(payload);
    if (problem !== null) return this.fail(problem);

    const id = stringValue(payload['id']);
    if (id !== undefined && id.length > 0 && this.responseId === undefined) this.responseId = messageIdFor(id);
    const created = numberValue(payload['created']);
    if (created !== undefined && !this.started) this.created = created;
    const usage = noteChatUsage(payload);
    if (usage !== undefined) {
      const mapped: JsonObject = {
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        total_tokens: usage.totalTokens ?? usage.inputTokens + usage.outputTokens,
      };
      if (usage.cachedTokens !== undefined) mapped['input_tokens_details'] = { cached_tokens: usage.cachedTokens };
      this.usage = mapped;
    }

    const choice = selectChatChoice(payload);
    if (choice === null) return '';
    let out = this.ensureStarted();
    const delta = isRecord(choice['delta']) ? choice['delta'] : {};

    const content = stringValue(delta['content']) ?? '';
    if (content.length > 0) out += this.textDelta(content);
    const refusal = stringValue(delta['refusal']) ?? '';
    if (refusal.length > 0) out += this.textDelta(refusal);

    const toolCalls = delta['tool_calls'];
    let nameFragmentSeen = false;
    if (Array.isArray(toolCalls)) {
      for (const rawCall of toolCalls) {
        if (this.collectToolDelta(rawCall)) nameFragmentSeen = true;
      }
    }

    const finishReason = finishReasonOf(choice);
    if (finishReason !== null) this.finishReason = finishReason;
    const partialFinish = finishReason === 'length' || finishReason === 'content_filter';
    // Same name-complete signal as the Messages surface: announce buffered
    // function_call items only on a frame with no name fragment, or at finish.
    // A partial finish never announces a fresh tool item.
    if (!nameFragmentSeen) out += this.flushToolItems(!partialFinish);
    return out;
  }

  private ensureStarted(): string {
    if (this.started) return '';
    this.started = true;
    if (this.responseId === undefined) this.responseId = messageIdFor(undefined);
    const inProgress: JsonObject = {
      id: this.responseId,
      object: 'response',
      created_at: this.created,
      status: 'in_progress',
      model: this.options.model,
      output: [],
    };
    return (
      sseEvent('response.created', { type: 'response.created', response: inProgress }) +
      sseEvent('response.in_progress', { type: 'response.in_progress', response: { ...inProgress, output: [] } })
    );
  }

  private ensureMessageItem(): string {
    if (this.messageItem !== null) return '';
    const outputIndex = this.nextOutputIndex++;
    const itemId = `msg_${this.responseId ?? 'stream'}`;
    this.messageItem = { id: itemId, outputIndex, text: '' };
    return (
      sseEvent('response.output_item.added', {
        type: 'response.output_item.added',
        output_index: outputIndex,
        item: { id: itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
      }) +
      sseEvent('response.content_part.added', {
        type: 'response.content_part.added',
        item_id: itemId,
        output_index: outputIndex,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] },
      })
    );
  }

  private textDelta(text: string): string {
    let out = this.ensureMessageItem();
    const item = this.messageItem;
    if (item === null) return out;
    item.text += text;
    out += sseEvent('response.output_text.delta', {
      type: 'response.output_text.delta',
      item_id: item.id,
      output_index: item.outputIndex,
      content_index: 0,
      delta: text,
    });
    return out;
  }

  /**
   * Buffer one tool-call fragment. Returns true when the fragment carried a
   * name fragment, which keeps buffered items from being announced until a
   * frame without any name fragment (the name-complete signal) or the finish.
   */
  private collectToolDelta(rawCall: unknown): boolean {
    if (!isRecord(rawCall)) return false;
    const callIndex = numberValue(rawCall['index']) ?? 0;
    const id = stringValue(rawCall['id']) ?? '';
    const fn = isRecord(rawCall['function']) ? rawCall['function'] : {};
    const nameFragment = stringValue(fn['name']) ?? '';
    const argsFragment = stringValue(fn['arguments']) ?? '';

    let item = this.toolItems.get(callIndex);
    if (item === undefined) {
      if (nameFragment.length === 0 && argsFragment.length === 0 && id.length === 0) return false;
      item = {
        callIndex,
        id: `fc_${callIndex}`,
        outputIndex: -1,
        callId: id.length > 0 ? id : `call_${callIndex}`,
        name: '',
        args: '',
        started: false,
      };
      this.toolItems.set(callIndex, item);
    }
    if (nameFragment.length > 0) item.name += nameFragment;
    if (argsFragment.length > 0) {
      item.args += argsFragment;
      this.pendingToolArgs.push({ item, fragment: argsFragment });
    }
    return nameFragment.length > 0;
  }

  /**
   * Announce every buffered function_call item whose name is complete and
   * replay its argument fragments, in chronological arrival order across all
   * calls, right after the output_item.added events.
   */
  private flushToolItems(allowStart = true): string {
    let out = '';
    if (allowStart) {
      for (const item of this.toolItems.values()) {
        if (!item.started && item.name.trim().length === 0) continue;
        out += this.startToolItem(item);
      }
    }
    const remaining: { item: ResponsesToolItem; fragment: string }[] = [];
    for (const entry of this.pendingToolArgs) {
      if (!entry.item.started) {
        remaining.push(entry);
        continue;
      }
      out += sseEvent('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: entry.item.id,
        output_index: entry.item.outputIndex,
        delta: entry.fragment,
      });
    }
    this.pendingToolArgs = remaining;
    return out;
  }

  private startToolItem(item: ResponsesToolItem): string {
    if (item.started) return '';
    if (item.name.trim().length === 0) return '';
    item.started = true;
    item.outputIndex = this.nextOutputIndex++;
    return sseEvent('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: item.outputIndex,
      item: {
        id: item.id,
        type: 'function_call',
        status: 'in_progress',
        call_id: item.callId,
        name: item.name,
        arguments: '',
      },
    });
  }

  /** Tool calls streamed so far must be callable before a normal ending. */
  private toolEvidenceProblem(): string | null {
    for (const item of this.toolItems.values()) {
      if (item.name.trim().length === 0) return 'upstream streamed a function call without a name';
      if (item.callId.trim().length === 0) return 'upstream streamed a function call without an id';
      if (!argumentsAreJsonObject(item.args)) {
        return 'upstream streamed function call arguments that are not a JSON object';
      }
    }
    return null;
  }

  private finish(): string {
    if (this.finished || this.failed) return '';
    const finishReason = this.finishReason;
    if (finishReason === 'function_call') {
      return this.fail('upstream finished with legacy function_call, which is not supported');
    }
    const partial = finishReason === 'length' || finishReason === 'content_filter';
    if (!partial && finishReason === 'tool_calls' && this.toolItems.size === 0) {
      return this.fail('upstream finished with tool_calls but sent no tool calls');
    }
    if (!partial) {
      const problem = this.toolEvidenceProblem();
      if (problem !== null) return this.fail(problem);
    }
    let out = this.ensureStarted();
    out += this.flushToolItems(!partial);
    const finals: { outputIndex: number; item: JsonObject }[] = [];

    const message = this.messageItem;
    if (message !== null) {
      out += sseEvent('response.output_text.done', {
        type: 'response.output_text.done',
        item_id: message.id,
        output_index: message.outputIndex,
        content_index: 0,
        text: message.text,
      });
      out += sseEvent('response.content_part.done', {
        type: 'response.content_part.done',
        item_id: message.id,
        output_index: message.outputIndex,
        content_index: 0,
        part: { type: 'output_text', text: message.text, annotations: [] },
      });
      const doneItem: JsonObject = {
        id: message.id,
        type: 'message',
        status: partial ? 'incomplete' : 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: message.text, annotations: [] }],
      };
      out += sseEvent('response.output_item.done', {
        type: 'response.output_item.done',
        output_index: message.outputIndex,
        item: doneItem,
      });
      finals.push({ outputIndex: message.outputIndex, item: doneItem });
    }

    for (const tool of this.toolItems.values()) {
      if (tool.outputIndex < 0) continue;
      out += sseEvent('response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done',
        item_id: tool.id,
        output_index: tool.outputIndex,
        arguments: tool.args,
      });
      const doneItem: JsonObject = {
        id: tool.id,
        type: 'function_call',
        status: partial ? 'incomplete' : 'completed',
        call_id: tool.callId,
        name: tool.name,
        arguments: tool.args,
      };
      out += sseEvent('response.output_item.done', {
        type: 'response.output_item.done',
        output_index: tool.outputIndex,
        item: doneItem,
      });
      finals.push({ outputIndex: tool.outputIndex, item: doneItem });
    }

    finals.sort((a, b) => a.outputIndex - b.outputIndex);
    let status = 'completed';
    let incompleteDetails: JsonObject | undefined;
    if (finishReason === 'length') {
      status = 'incomplete';
      incompleteDetails = { reason: 'max_output_tokens' };
    } else if (finishReason === 'content_filter') {
      status = 'incomplete';
      incompleteDetails = { reason: 'content_filter' };
    }
    const response: JsonObject = {
      id: this.responseId,
      object: 'response',
      created_at: this.created,
      status,
      model: this.options.model,
      output: finals.map((entry) => entry.item),
    };
    if (incompleteDetails !== undefined) response['incomplete_details'] = incompleteDetails;
    if (this.usage !== undefined) response['usage'] = this.usage;
    const eventName = status === 'incomplete' ? 'response.incomplete' : 'response.completed';
    out += sseEvent(eventName, { type: eventName, response });
    this.finished = true;
    return out;
  }

  private fail(message: string): string {
    if (this.finished || this.failed) return '';
    this.failed = true;
    return responsesStreamErrorFrame(message);
  }
}

interface ChatToolState {
  index: number;
  callId: string;
  name: string;
  arguments: string;
}

export interface ChatFromResponsesStreamOptions {
  /** Inbound model name echoed in every chunk. */
  model: string;
  /** Override the completion id (tests). */
  completionId?: string;
}

/** OpenAI Responses SSE -> Chat Completions SSE. */
export class ChatFromResponsesStreamTranslator {
  private readonly parser = new SseParser();
  private readonly emittedText = new Map<string, string>();
  private readonly toolByItem = new Map<string, ChatToolState>();
  private readonly itemIdByOutputIndex = new Map<number, string>();
  private completionId: string;
  private created = Math.floor(Date.now() / 1000);
  private started = false;
  private finished = false;
  private failed = false;
  private nextToolIndex = 0;
  private sawToolUse = false;
  private idLocked: boolean;

  constructor(private readonly options: ChatFromResponsesStreamOptions) {
    this.completionId = options.completionId ?? chatCompletionIdFor(undefined);
    this.idLocked = options.completionId !== undefined;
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

  push(chunk: Uint8Array): string {
    return this.handleFrames(this.parser.push(chunk));
  }

  end(): string {
    const out = this.handleFrames(this.parser.end());
    if (this.finished || this.failed) return out;
    return out + this.fail('upstream stream ended before response.completed');
  }

  abort(message = 'upstream stream ended before response.completed'): string {
    if (this.finished || this.failed) return '';
    const tail = this.handleFrames(this.parser.end());
    if (this.finished || this.failed) return tail;
    return tail + this.fail(message);
  }

  private handleFrames(frames: SseFrame[]): string {
    let out = '';
    for (const frame of frames) {
      if (this.finished || this.failed) break;
      out += this.handleFrame(frame.event, frame.data);
    }
    return out;
  }

  private chunkFrame(delta: JsonObject, finishReason: string | null = null): string {
    return `data: ${JSON.stringify({
      id: this.completionId,
      object: 'chat.completion.chunk',
      created: this.created,
      model: this.options.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;
  }

  private emitStart(): string {
    if (this.started) return '';
    this.started = true;
    return this.chunkFrame({ role: 'assistant' });
  }

  private emitText(itemId: string, contentIndex: number, text: string): string {
    if (text.length === 0) return '';
    const key = `${itemId}:${contentIndex}`;
    const previous = this.emittedText.get(key) ?? '';
    this.emittedText.set(key, previous + text);
    return this.chunkFrame({ content: text });
  }

  private flushText(itemId: string, contentIndex: number, full: string): string {
    const key = `${itemId}:${contentIndex}`;
    const previous = this.emittedText.get(key) ?? '';
    if (full.length > previous.length && full.startsWith(previous)) {
      return this.emitText(itemId, contentIndex, full.slice(previous.length));
    }
    return '';
  }

  private emitToolName(state: ChatToolState, name: string): string {
    if (name.length === 0 || state.name.length > 0) return '';
    state.name = name;
    return this.chunkFrame({
      tool_calls: [{ index: state.index, function: { name } }],
    });
  }

  private ensureTool(itemId: string, callId: string, name: string): { state: ChatToolState; out: string } {
    let state = this.toolByItem.get(itemId);
    if (state !== undefined) return { state, out: this.emitToolName(state, name) };
    state = { index: this.nextToolIndex++, callId: callId.length > 0 ? callId : itemId, name, arguments: '' };
    this.toolByItem.set(itemId, state);
    this.sawToolUse = true;
    const frame = this.chunkFrame({
      tool_calls: [
        {
          index: state.index,
          id: state.callId,
          type: 'function',
          function: { name: state.name, arguments: '' },
        },
      ],
    });
    return { state, out: frame };
  }

  private emitArguments(state: ChatToolState, partial: string): string {
    if (partial.length === 0) return '';
    state.arguments += partial;
    return this.chunkFrame({
      tool_calls: [{ index: state.index, function: { arguments: partial } }],
    });
  }

  private flushArguments(state: ChatToolState, full: string): string {
    if (full.length > state.arguments.length && full.startsWith(state.arguments)) {
      return this.emitArguments(state, full.slice(state.arguments.length));
    }
    return '';
  }

  private resolveItemId(payload: JsonObject, fallbackPrefix: string): string {
    const itemId = stringValue(payload['item_id']);
    if (itemId !== undefined && itemId.length > 0) return itemId;
    // Some arguments events carry no item_id; output_index still identifies
    // the item announced earlier.
    const outputIndex = numberValue(payload['output_index']);
    if (outputIndex !== undefined) {
      const known = this.itemIdByOutputIndex.get(outputIndex);
      if (known !== undefined) return known;
      return `${fallbackPrefix}_${outputIndex}`;
    }
    return `${fallbackPrefix}_${this.toolByItem.size}`;
  }

  private handleFrame(eventName: string | undefined, data: string): string {
    if (data === '') return '';
    if (data === '[DONE]') {
      // [DONE] is not the protocol's terminal event; without response.completed
      // the stream is incomplete.
      return this.fail('upstream stream sent [DONE] before response.completed');
    }
    let payload: JsonObject;
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.fail('upstream returned a non-object stream chunk');
      }
      payload = parsed as JsonObject;
    } catch {
      return this.fail('upstream returned a non-JSON stream chunk');
    }
    const type = typeof payload['type'] === 'string' ? payload['type'] : eventName ?? '';
    let out = '';

    if (type === 'response.created' || type === 'response.in_progress') {
      const response = payload['response'];
      if (isRecord(response)) {
        if (!this.started && !this.idLocked) {
          const id = stringValue(response['id']);
          if (id !== undefined && id.length > 0) this.completionId = chatCompletionIdFor(id);
          const createdAt = numberValue(response['created_at']);
          if (createdAt !== undefined) this.created = createdAt;
        }
      }
      out += this.emitStart();
      return out;
    }

    if (type === 'response.output_item.added') {
      out += this.emitStart();
      const item = payload['item'];
      if (isRecord(item) && item['type'] === 'function_call') {
        const itemId = stringValue(item['id']) ?? `item_${payload['output_index'] ?? this.toolByItem.size}`;
        const addedIndex = numberValue(payload['output_index']);
        if (addedIndex !== undefined) this.itemIdByOutputIndex.set(addedIndex, itemId);
        const callId = stringValue(item['call_id']) ?? stringValue(item['id']) ?? '';
        const name = stringValue(item['name']) ?? '';
        const { state, out: intro } = this.ensureTool(itemId, callId, name);
        out += intro;
        const args = stringValue(item['arguments']) ?? '';
        if (args.length > 0) out += this.emitArguments(state, args);
      }
      return out;
    }

    if (type === 'response.content_part.added') {
      out += this.emitStart();
      const part = payload['part'];
      if (isRecord(part) && (part['type'] === 'output_text' || part['type'] === 'text' || part['type'] === 'refusal')) {
        const itemId = stringValue(payload['item_id']) ?? 'item_0';
        const contentIndex = numberValue(payload['content_index']) ?? 0;
        const seed = stringValue(part['text']) ?? stringValue(part['refusal']) ?? '';
        out += this.emitText(itemId, contentIndex, seed);
      }
      return out;
    }

    if (
      type === 'response.output_text.delta' ||
      type === 'response.text.delta' ||
      type === 'response.refusal.delta'
    ) {
      out += this.emitStart();
      const delta = stringValue(payload['delta']) ?? '';
      if (delta.length > 0) {
        const itemId = stringValue(payload['item_id']) ?? 'item_0';
        const contentIndex = numberValue(payload['content_index']) ?? 0;
        out += this.emitText(itemId, contentIndex, delta);
      }
      return out;
    }

    if (
      type === 'response.output_text.done' ||
      type === 'response.text.done' ||
      type === 'response.refusal.done'
    ) {
      out += this.emitStart();
      const itemId = stringValue(payload['item_id']) ?? 'item_0';
      const contentIndex = numberValue(payload['content_index']) ?? 0;
      const full = stringValue(payload['text']) ?? stringValue(payload['refusal']) ?? '';
      out += this.flushText(itemId, contentIndex, full);
      return out;
    }

    if (type === 'response.content_part.done') {
      const itemId = stringValue(payload['item_id']) ?? 'item_0';
      const contentIndex = numberValue(payload['content_index']) ?? 0;
      const part = payload['part'];
      if (isRecord(part)) {
        const full = stringValue(part['text']) ?? stringValue(part['refusal']) ?? '';
        out += this.flushText(itemId, contentIndex, full);
      }
      return out;
    }

    if (type === 'response.function_call_arguments.delta') {
      out += this.emitStart();
      const itemId = this.resolveItemId(payload, 'call');
      const delta = stringValue(payload['delta']) ?? '';
      const { state, out: intro } = this.ensureTool(itemId, itemId, '');
      out += intro;
      out += this.emitArguments(state, delta);
      return out;
    }

    if (type === 'response.function_call_arguments.done') {
      const itemId = this.resolveItemId(payload, 'call');
      const full = stringValue(payload['arguments']) ?? '';
      const { state, out: intro } = this.ensureTool(itemId, itemId, '');
      out += intro;
      out += this.flushArguments(state, full);
      return out;
    }

    if (type === 'response.output_item.done') {
      const item = payload['item'];
      if (isRecord(item)) {
        const itemId = stringValue(item['id']) ?? `item_${payload['output_index'] ?? 0}`;
        const doneIndex = numberValue(payload['output_index']);
        if (doneIndex !== undefined) this.itemIdByOutputIndex.set(doneIndex, itemId);
        if (item['type'] === 'function_call') {
          const callId = stringValue(item['call_id']) ?? stringValue(item['id']) ?? '';
          const name = stringValue(item['name']) ?? '';
          const { state, out: intro } = this.ensureTool(itemId, callId, name);
          out += intro;
          const full = stringValue(item['arguments']) ?? '';
          out += this.flushArguments(state, full);
        } else if (item['type'] === 'message') {
          const parts = Array.isArray(item['content']) ? item['content'] : [];
          for (let i = 0; i < parts.length; i += 1) {
            const part = parts[i];
            if (!isRecord(part)) continue;
            const isText = part['type'] === 'output_text' || part['type'] === 'text' || part['type'] === 'refusal';
            if (!isText) continue;
            const full = stringValue(part['text']) ?? stringValue(part['refusal']) ?? '';
            out += this.flushText(itemId, i, full);
          }
        }
      }
      return out;
    }

    if (type === 'response.completed' || type === 'response.incomplete') {
      const response = payload['response'];
      if (!isRecord(response)) return this.fail('upstream returned a malformed terminal response');
      const problem = responsesStreamTerminalProblem(type, response);
      if (problem !== null) return this.fail(problem);
      if (type === 'response.completed') {
        const toolProblem = this.toolEvidenceProblem();
        if (toolProblem !== null) return this.fail(toolProblem);
      }
      out += this.finish(
        String(response['status'] ?? (type === 'response.incomplete' ? 'incomplete' : 'completed')),
        response,
      );
      return out;
    }

    if (type === 'response.failed') {
      const response = payload['response'];
      const message = isRecord(response) ? errorMessageFrom(response, 'upstream response failed') : 'upstream response failed';
      out += this.fail(message);
      return out;
    }

    if (type === 'error') {
      out += this.fail(errorMessageFrom(payload, 'upstream stream error'));
      return out;
    }

    return out;
  }

  /** Tool calls streamed so far must be callable before a normal ending. */
  private toolEvidenceProblem(): string | null {
    for (const state of this.toolByItem.values()) {
      if (state.name.trim().length === 0) return 'upstream streamed a function call without a name';
      if (state.callId.trim().length === 0) return 'upstream streamed a function call without an id';
      if (!argumentsAreJsonObject(state.arguments)) {
        return 'upstream streamed function call arguments that are not a JSON object';
      }
    }
    return null;
  }

  private finish(status: string, response: JsonObject): string {
    if (this.finished || this.failed) return '';
    let out = this.emitStart();
    const output = Array.isArray(response['output']) ? response['output'] : [];
    for (const rawItem of output) {
      if (!isRecord(rawItem)) continue;
      if (rawItem['type'] === 'function_call') {
        const itemId = stringValue(rawItem['id']) ?? '';
        const callId = stringValue(rawItem['call_id']) ?? itemId;
        const name = stringValue(rawItem['name']) ?? '';
        const { state, out: intro } = this.ensureTool(itemId.length > 0 ? itemId : `final_${this.toolByItem.size}`, callId, name);
        out += intro;
        out += this.flushArguments(state, stringValue(rawItem['arguments']) ?? '');
      } else if (rawItem['type'] === 'message') {
        const itemId = stringValue(rawItem['id']) ?? '';
        const parts = Array.isArray(rawItem['content']) ? rawItem['content'] : [];
        for (let i = 0; i < parts.length; i += 1) {
          const part = parts[i];
          if (!isRecord(part)) continue;
          const isText = part['type'] === 'output_text' || part['type'] === 'text' || part['type'] === 'refusal';
          if (!isText) continue;
          const full = stringValue(part['text']) ?? stringValue(part['refusal']) ?? '';
          out += this.flushText(itemId, i, full);
        }
      }
    }

    const incomplete = isRecord(response['incomplete_details']) ? response['incomplete_details'] : {};
    let finishReason: string;
    if (status === 'incomplete') {
      finishReason = incomplete['reason'] === 'content_filter' ? 'content_filter' : 'length';
    } else {
      finishReason = this.sawToolUse ? 'tool_calls' : 'stop';
    }
    out += this.chunkFrame({}, finishReason);

    const usage = response['usage'];
    if (isRecord(usage)) {
      const input = numberValue(usage['input_tokens']) ?? 0;
      const outputTokens = numberValue(usage['output_tokens']) ?? 0;
      const details = isRecord(usage['input_tokens_details']) ? usage['input_tokens_details'] : undefined;
      const cached = details !== undefined ? numberValue(details['cached_tokens']) : undefined;
      const chatUsage: JsonObject = {
        prompt_tokens: input,
        completion_tokens: outputTokens,
        total_tokens: numberValue(usage['total_tokens']) ?? input + outputTokens,
      };
      if (cached !== undefined) chatUsage['prompt_tokens_details'] = { cached_tokens: cached };
      out += `data: ${JSON.stringify({
        id: this.completionId,
        object: 'chat.completion.chunk',
        created: this.created,
        model: this.options.model,
        choices: [],
        usage: chatUsage,
      })}\n\n`;
    }
    out += 'data: [DONE]\n\n';
    this.finished = true;
    return out;
  }

  private fail(message: string): string {
    if (this.finished || this.failed) return '';
    this.failed = true;
    return chatErrorFrame(message);
  }
}
