import {
  ENTRY_MESSAGES,
  type AnthropicErrorEnvelope,
  type EntryProtocol,
  type JsonObject,
  type ResponsesErrorEnvelope,
} from './types.js';

/**
 * Response translation for the gateway.
 *
 * `responsesJsonToAnthropicMessage` turns an OpenAI Responses response object
 * into an Anthropic Messages message (M01/M03/M04/M05, T01/T06).
 * The error helpers convert an upstream failure into the envelope of whichever
 * protocol the client spoke (P04).
 */

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Parse a function-call arguments string into the JSON object Anthropic expects. */
export function parseArgumentsToInput(argumentsText: unknown): JsonObject {
  if (isRecord(argumentsText)) return argumentsText;
  if (typeof argumentsText !== 'string' || argumentsText.trim().length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(argumentsText);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export type AnthropicStopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal';

export function stopReasonOf(status: unknown, incompleteReason: unknown, hasToolUse: boolean): AnthropicStopReason {
  if (status === 'incomplete') {
    if (incompleteReason === 'max_output_tokens' || incompleteReason === 'max_tokens') return 'max_tokens';
    if (incompleteReason === 'content_filter') return 'refusal';
    return 'end_turn';
  }
  return hasToolUse ? 'tool_use' : 'end_turn';
}

export function anthropicUsage(usage: unknown): JsonObject {
  const u = isRecord(usage) ? usage : {};
  const input = numberValue(u['input_tokens']) ?? 0;
  const output = numberValue(u['output_tokens']) ?? 0;
  const details = isRecord(u['input_tokens_details']) ? u['input_tokens_details'] : {};
  const cached = numberValue(details['cached_tokens']);
  const result: JsonObject = { input_tokens: input, output_tokens: output };
  if (cached !== undefined && cached > 0) result['cache_read_input_tokens'] = cached;
  return result;
}

export function messageIdFor(upstreamId: unknown): string {
  if (typeof upstreamId === 'string' && upstreamId.length > 0) {
    return upstreamId.startsWith('msg_') ? upstreamId : `msg_${upstreamId}`;
  }
  return `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Content blocks of a Responses response object, in order. Shared with the
 * streaming translator so both surfaces agree on what counts as tool_use.
 */
function textBlocksOf(parts: unknown, content: JsonObject[]): void {
  if (typeof parts === 'string') {
    content.push({ type: 'text', text: parts });
    return;
  }
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (!isRecord(part)) continue;
    const partType = part['type'];
    if (partType === 'output_text' || partType === 'text' || partType === 'input_text') {
      content.push({ type: 'text', text: typeof part['text'] === 'string' ? part['text'] : '' });
    } else if (partType === 'refusal') {
      content.push({ type: 'text', text: typeof part['refusal'] === 'string' ? part['refusal'] : '' });
    }
  }
}

export function contentBlocksOf(payload: JsonObject): { content: JsonObject[]; hasToolUse: boolean } {
  const output = Array.isArray(payload['output']) ? payload['output'] : [];
  const content: JsonObject[] = [];
  let hasToolUse = false;
  // An incomplete response must not turn a truncated tool call into an
  // executable tool_use block; the partial text stays, the tool evidence goes.
  const partial = payload['status'] === 'incomplete';

  for (const rawItem of output) {
    if (!isRecord(rawItem)) continue;
    const itemType = rawItem['type'];
    if (itemType === 'message') {
      textBlocksOf(rawItem['content'], content);
      continue;
    }
    if (itemType === 'function_call') {
      if (partial) continue;
      const callId = typeof rawItem['call_id'] === 'string' && rawItem['call_id'].length > 0 ? rawItem['call_id'] : rawItem['id'];
      const name = typeof rawItem['name'] === 'string' ? rawItem['name'] : '';
      content.push({
        type: 'tool_use',
        id: typeof callId === 'string' && callId.length > 0 ? callId : `toolu_${content.length}`,
        name,
        input: parseArgumentsToInput(rawItem['arguments']),
      });
      hasToolUse = true;
    }
  }

  // Simplified Responses shapes put the text at the top level. Without this
  // branch a legal `output_text` payload came back as a 200 with no content.
  const simplified = payload['output_text'];
  if (typeof simplified === 'string' && simplified.length > 0 && !content.some((block) => block['type'] === 'text')) {
    content.push({ type: 'text', text: simplified });
  }
  return { content, hasToolUse };
}

export function responsesJsonToAnthropicMessage(payload: JsonObject, requestedModel: string): JsonObject {
  const { content, hasToolUse } = contentBlocksOf(payload);
  const incompleteDetails = isRecord(payload['incomplete_details']) ? payload['incomplete_details'] : {};
  const stopReason = stopReasonOf(payload['status'], incompleteDetails['reason'], hasToolUse);
  return {
    id: messageIdFor(payload['id']),
    type: 'message',
    role: 'assistant',
    model: requestedModel,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: anthropicUsage(payload['usage']),
  };
}

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly rawText: string,
  ) {
    super(message);
  }
}

function extractErrorMessage(rawText: string): string {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return 'upstream returned an empty error body';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      const err = parsed['error'];
      if (isRecord(err) && typeof err['message'] === 'string' && err['message'].length > 0) return err['message'];
      if (typeof parsed['message'] === 'string' && parsed['message'].length > 0) return parsed['message'];
    }
  } catch {
    // fall through to the raw text
  }
  return trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed;
}

export function anthropicErrorTypeForStatus(status: number): string {
  switch (status) {
    case 400:
    case 422:
      return 'invalid_request_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'permission_error';
    case 404:
      return 'not_found_error';
    case 408:
      return 'api_error';
    case 413:
      return 'request_too_large';
    case 429:
      return 'rate_limit_error';
    case 529:
      return 'overloaded_error';
    default:
      return 'api_error';
  }
}

export function anthropicError(status: number, message: string, type?: string): AnthropicErrorEnvelope {
  return { type: 'error', error: { type: type ?? anthropicErrorTypeForStatus(status), message } };
}

export function responsesError(status: number, message: string, code?: string): ResponsesErrorEnvelope {
  return {
    error: {
      message,
      type: status >= 500 ? 'server_error' : 'invalid_request_error',
      param: null,
      code: code ?? null,
    },
  };
}

/** Convert an upstream failure body into the envelope for the entry protocol. */
export function errorForEntryProtocol(
  entryProtocol: EntryProtocol,
  status: number,
  rawText: string,
  fallbackMessage?: string,
): AnthropicErrorEnvelope | ResponsesErrorEnvelope {
  const message = rawText.trim().length > 0 ? extractErrorMessage(rawText) : fallbackMessage ?? `upstream returned HTTP ${status}`;
  if (entryProtocol === ENTRY_MESSAGES) return anthropicError(status, message);
  return responsesError(status, message);
}
