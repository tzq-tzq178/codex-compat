/**
 * F-081-01/F-081-02 (R2-A, R3-A1): what an upstream payload actually reports
 * about its own completion.
 *
 * Translators only know how to map a well-formed body. Checking the terminal
 * facts here first means a cross-protocol conversion never invents a successful
 * ending (completed / stop / end_turn) for a payload that is explicitly
 * unfinished, missing its terminal status, contradictory, or structurally
 * malformed. Native pass-through keeps the upstream contract.
 *
 * R3 adds the structural evidence rules: tool calls need a callable identity
 * (name, id, JSON-object arguments), a completed Responses item list must not
 * contain items still in progress or failed, an empty completed output is
 * legal only when it is an explicit `output: []`, and a completed response with
 * output-shaped content must actually carry usable output.
 */
import { ENTRY_CHAT, ENTRY_RESPONSES, type EntryProtocol, type JsonObject } from './types.js';

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (isRecord(value) && typeof value['message'] === 'string' && value['message'].trim().length > 0) {
    return value['message'].trim();
  }
  return fallback;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export type ResponseFact =
  | { kind: 'ok' }
  | { kind: 'partial'; reason: 'max_output_tokens' | 'content_filter' }
  | { kind: 'failure'; message: string }
  | { kind: 'unfinished'; message: string }
  | { kind: 'malformed'; message: string };

export type IncompleteReason = 'max_output_tokens' | 'content_filter';

/** Response `incomplete_details.reason` values this gateway maps as partial. */
export function incompleteReasonOf(payload: JsonObject): IncompleteReason | null {
  const details = payload['incomplete_details'];
  const reason = isRecord(details) ? details['reason'] : undefined;
  if (reason === 'max_output_tokens' || reason === 'max_tokens') return 'max_output_tokens';
  if (reason === 'content_filter') return 'content_filter';
  return null;
}

/** True when a tool argument string is a JSON object once parsed. */
export function argumentsAreJsonObject(args: unknown): boolean {
  if (typeof args !== 'string') return false;
  const text = args.trim();
  if (text.length === 0) return false;
  try {
    return isRecord(JSON.parse(text));
  } catch {
    return false;
  }
}

/**
 * Arguments of one tool call. `partial` tolerates text that is cut off by a
 * legitimate max-token/content-filter stop; a value that parses to a
 * non-object is never acceptable when the target protocol needs an object.
 */
function argumentsProblem(args: unknown, partial: boolean): string | null {
  if (typeof args !== 'string') return 'upstream returned a tool call without arguments';
  const text = args.trim();
  if (text.length === 0) {
    return partial ? null : 'upstream returned a tool call with empty arguments';
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return 'upstream returned tool call arguments that are not a JSON object';
    return null;
  } catch {
    if (partial) return null;
    return 'upstream returned tool call arguments that are not valid JSON';
  }
}

/** Validate one Responses `function_call` item; null means usable. */
export function responsesFunctionCallProblem(item: JsonObject, partial: boolean): string | null {
  const callId = item['call_id'] ?? item['id'];
  if (!nonEmpty(callId)) return 'upstream returned a function_call without an id';
  if (!nonEmpty(item['name'])) return 'upstream returned a function_call without a name';
  return argumentsProblem(item['arguments'], partial);
}

function messagePartProblem(part: JsonObject): string | null {
  const type = part['type'];
  if (type === 'output_text' || type === 'text' || type === 'input_text') {
    return typeof part['text'] === 'string' ? null : 'upstream returned a malformed text part';
  }
  if (type === 'refusal') {
    return typeof part['refusal'] === 'string' ? null : 'upstream returned a malformed refusal part';
  }
  return 'upstream returned an unsupported message part type';
}

function responsesMessageProblem(item: JsonObject): string | null {
  const content = item['content'];
  if (content === undefined || content === null || content === '') return null;
  if (typeof content === 'string') return null;
  if (!Array.isArray(content)) return 'upstream returned a message with malformed content';
  for (const part of content) {
    if (!isRecord(part)) return 'upstream returned a message with malformed content';
    const problem = messagePartProblem(part);
    if (problem !== null) return problem;
  }
  return null;
}

/**
 * Validate one Responses output item. A completed response (`partial=false`)
 * must not contain items that explicitly say they are still in progress or
 * failed: that is a contradiction, not a completion.
 */
export function responsesItemProblem(item: unknown, partial: boolean): string | null {
  if (!isRecord(item)) return 'upstream returned an output item that is not an object';
  const type = item['type'];
  if (!nonEmpty(type)) return 'upstream returned an output item without a type';
  if (!partial) {
    const status = item['status'];
    if (status !== undefined && status !== null && status !== 'completed') {
      return `upstream reported a completed response with an output item in status ${String(status)}`;
    }
  }
  if (type === 'message') return responsesMessageProblem(item);
  if (type === 'function_call') return responsesFunctionCallProblem(item, partial);
  // Other item shapes (reasoning, ...) are auxiliary. They do not count as
  // usable output evidence, but they are allowed next to real output.
  return null;
}

function hasSupportedItem(item: unknown): boolean {
  if (!isRecord(item)) return false;
  return item['type'] === 'message' || item['type'] === 'function_call';
}

/** Validate a Responses `output` / `output_text` pair. Null means usable. */
function outputProblem(payload: JsonObject, partial: boolean): string | null {
  const output = payload['output'];
  const outputText = payload['output_text'];
  if (outputText !== undefined && outputText !== null && typeof outputText !== 'string') {
    return 'upstream returned a malformed output_text field';
  }
  if (output === undefined || output === null) {
    if (typeof outputText === 'string' && outputText.trim().length > 0) return null;
    return partial ? null : 'upstream returned a response without output evidence';
  }
  if (!Array.isArray(output)) return 'upstream returned a response whose output is not an array';
  let supported = 0;
  for (const item of output) {
    const problem = responsesItemProblem(item, partial);
    if (problem !== null) return problem;
    if (hasSupportedItem(item)) supported += 1;
  }
  if (!partial && output.length > 0 && supported === 0) {
    return 'upstream returned an output without usable content';
  }
  return null;
}

/** True when the payload carries usable output evidence (not just a status). */
function hasOutputEvidence(payload: JsonObject): boolean {
  const output = payload['output'];
  if (Array.isArray(output)) {
    for (const item of output) {
      if (hasSupportedItem(item)) return true;
    }
  }
  const outputText = payload['output_text'];
  return typeof outputText === 'string' && outputText.trim().length > 0;
}

function responsesFact(payload: JsonObject): ResponseFact {
  const status = payload['status'];
  if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
    const nested = isRecord(payload['response']) ? payload['response']['error'] : undefined;
    return { kind: 'failure', message: messageOf(nested, `upstream reported status ${String(status)}`) };
  }
  if (status === 'incomplete') {
    const reason = incompleteReasonOf(payload);
    if (reason === null) {
      return {
        kind: 'malformed',
        message: 'upstream reported an incomplete response without a recognised reason',
      };
    }
    const problem = outputProblem(payload, true);
    if (problem !== null) return { kind: 'malformed', message: problem };
    return { kind: 'partial', reason };
  }
  if (status === 'completed') {
    const problem = outputProblem(payload, false);
    if (problem !== null) return { kind: 'malformed', message: problem };
    return { kind: 'ok' };
  }
  if (typeof status === 'string' && status.length > 0) {
    // in_progress, queued, or any status this gateway cannot vouch for.
    return { kind: 'unfinished', message: `upstream reported status ${status}` };
  }
  if (status !== undefined && status !== null) {
    return { kind: 'malformed', message: 'upstream returned a malformed status' };
  }
  if (hasOutputEvidence(payload)) {
    const problem = outputProblem(payload, false);
    if (problem !== null) return { kind: 'malformed', message: problem };
    return { kind: 'ok' };
  }
  return { kind: 'malformed', message: 'upstream returned a response without a terminal status' };
}

function chatContentProblem(content: unknown): string | null {
  if (content === undefined || content === null || content === '') return null;
  if (typeof content === 'string') return null;
  if (!Array.isArray(content)) return 'upstream returned a chat message with malformed content';
  for (const part of content) {
    if (!isRecord(part)) return 'upstream returned a chat message with malformed content';
    const type = part['type'];
    if (type !== undefined && typeof type !== 'string') {
      return 'upstream returned a chat message with malformed content';
    }
  }
  return null;
}

/** Validate one Chat `tool_calls[]` entry; null means usable. */
function chatToolCallProblem(call: unknown, partial: boolean): string | null {
  if (!isRecord(call)) return 'upstream returned a malformed tool call';
  const fn = call['function'];
  if (!isRecord(fn)) return 'upstream returned a tool call without a function object';
  if (!nonEmpty(fn['name'])) return 'upstream returned a tool call without a name';
  if (!nonEmpty(call['id'])) return 'upstream returned a tool call without an id';
  return argumentsProblem(fn['arguments'], partial);
}

function chatMessageProblem(message: unknown, partial: boolean): string | null {
  if (!isRecord(message)) return 'upstream returned a choice without a message';
  const contentProblem = chatContentProblem(message['content']);
  if (contentProblem !== null) return contentProblem;
  if (message['function_call'] !== undefined && message['function_call'] !== null) {
    return 'upstream returned a legacy function_call message, which is not supported';
  }
  const toolCalls = message['tool_calls'];
  if (toolCalls === undefined || toolCalls === null) return null;
  if (!Array.isArray(toolCalls)) return 'upstream returned tool_calls that are not an array';
  for (const call of toolCalls) {
    const problem = chatToolCallProblem(call, partial);
    if (problem !== null) return problem;
  }
  return null;
}

/**
 * Pick the one choice both validation and translation use. Index 0 wins when
 * present (the R2 contract); otherwise the first choice in the list. Duplicate
 * or non-scalar indexes are ambiguous and rejected.
 */
export function selectChatChoice(payload: JsonObject): JsonObject | null {
  const choices = payload['choices'];
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const seen = new Set<string>();
  const records: JsonObject[] = [];
  for (const raw of choices) {
    if (!isRecord(raw)) return null;
    const index = raw['index'];
    if (index !== undefined && index !== null) {
      if (typeof index !== 'number' && typeof index !== 'string') return null;
      const key = `${typeof index}:${String(index)}`;
      if (seen.has(key)) return null;
      seen.add(key);
    }
    records.push(raw);
  }
  return records.find((entry) => entry['index'] === 0) ?? records[0] ?? null;
}

function chatFact(payload: JsonObject): ResponseFact {
  const choices = payload['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    return { kind: 'malformed', message: 'upstream returned no choices' };
  }
  const choice = selectChatChoice(payload);
  if (choice === null) return { kind: 'malformed', message: 'upstream returned a malformed choice' };
  const finish = choice['finish_reason'];
  if (finish === null || finish === undefined) {
    const problem = chatMessageProblem(choice['message'], true);
    if (problem !== null) return { kind: 'malformed', message: problem };
    return { kind: 'unfinished', message: 'upstream returned no finish_reason' };
  }
  if (typeof finish !== 'string' || finish.length === 0) {
    return { kind: 'malformed', message: 'upstream returned a malformed finish_reason' };
  }
  if (finish === 'length') {
    const problem = chatMessageProblem(choice['message'], true);
    if (problem !== null) return { kind: 'malformed', message: problem };
    return { kind: 'partial', reason: 'max_output_tokens' };
  }
  if (finish === 'content_filter') {
    const problem = chatMessageProblem(choice['message'], true);
    if (problem !== null) return { kind: 'malformed', message: problem };
    return { kind: 'partial', reason: 'content_filter' };
  }
  if (finish === 'function_call') {
    return { kind: 'malformed', message: 'upstream finished with legacy function_call, which is not supported' };
  }
  if (finish === 'tool_calls') {
    const problem = chatMessageProblem(choice['message'], false);
    if (problem !== null) return { kind: 'malformed', message: problem };
    const message = choice['message'];
    const calls = isRecord(message) ? message['tool_calls'] : undefined;
    if (!Array.isArray(calls) || calls.length === 0) {
      return { kind: 'malformed', message: 'upstream finished with tool_calls but sent no tool calls' };
    }
    return { kind: 'ok' };
  }
  if (finish === 'stop') {
    const problem = chatMessageProblem(choice['message'], false);
    if (problem !== null) return { kind: 'malformed', message: problem };
    return { kind: 'ok' };
  }
  return { kind: 'malformed', message: `upstream returned unknown finish_reason "${finish}"` };
}

/**
 * Classify a non-streaming payload for the given upstream protocol. Only
 * Responses and Chat are translated by this gateway; Messages pass through.
 */
export function responseFactOf(protocol: EntryProtocol, payload: JsonObject): ResponseFact {
  const error = payload['error'];
  if (error !== undefined && error !== null && error !== false) {
    return { kind: 'failure', message: messageOf(error, 'upstream reported an error') };
  }
  if (protocol === ENTRY_RESPONSES) return responsesFact(payload);
  if (protocol === ENTRY_CHAT) return chatFact(payload);
  return { kind: 'ok' };
}

/**
 * Validate the `response` carried by a streaming terminal event. Unlike a
 * non-streaming body, a terminal event is allowed to omit `output` (earlier
 * events already supplied the content); when `output` is present it must be
 * consistent with the terminal type.
 */
export function responsesStreamTerminalProblem(type: string, response: unknown): string | null {
  if (!isRecord(response)) return 'upstream terminal event is missing its response object';
  const status = response['status'];
  if (type === 'response.completed' && status !== undefined && status !== null && status !== 'completed') {
    return `upstream reported status ${String(status)} in response.completed`;
  }
  if (type === 'response.incomplete' && status !== undefined && status !== null && status !== 'incomplete') {
    return `upstream reported status ${String(status)} in response.incomplete`;
  }
  if (type === 'response.incomplete' && incompleteReasonOf(response) === null) {
    return 'upstream reported an incomplete response without a recognised reason';
  }
  if (response['output'] !== undefined && response['output'] !== null) {
    const problem = outputProblem(response, type !== 'response.completed');
    if (problem !== null) return problem;
  }
  return null;
}
