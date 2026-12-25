/**
 * F-081-01/F-081-02 (R2-A): what a non-streaming upstream payload actually
 * reports about its own completion.
 *
 * Translators only know how to map a well-formed body. Checking the terminal
 * facts here first means a cross-protocol conversion never invents a successful
 * ending (completed / stop / end_turn) for a payload that is explicitly
 * unfinished, missing its terminal status, or structurally malformed. Native
 * pass-through keeps the upstream contract and does not use this module.
 *
 * The distinction matters: absence of an explicit `error` is not success, and
 * receiving a terminal status is not by itself success either. Legal partial
 * completions (incomplete max_tokens / length / content_filter) stay partial
 * and are mapped by the translators as before.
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

export type ResponseFact =
  | { kind: 'ok' }
  | { kind: 'partial'; reason: 'max_output_tokens' | 'content_filter' }
  | { kind: 'failure'; message: string }
  | { kind: 'unfinished'; message: string }
  | { kind: 'malformed'; message: string };

/** True when a Responses `output` item list is structurally usable. */
function outputStructureOk(payload: JsonObject): boolean {
  const output = payload['output'];
  if (output !== undefined) {
    if (!Array.isArray(output)) return false;
    for (const item of output) {
      if (!isRecord(item)) return false;
      if (item['type'] === 'message') {
        const content = item['content'];
        if (content !== undefined && content !== null && content !== '') {
          if (typeof content === 'string') continue;
          if (!Array.isArray(content)) return false;
          for (const part of content) if (!isRecord(part)) return false;
        }
      }
    }
  }
  const outputText = payload['output_text'];
  if (outputText !== undefined && typeof outputText !== 'string') return false;
  return true;
}

/** True when the payload carries usable output evidence (not just a status). */
function hasOutputEvidence(payload: JsonObject): boolean {
  const output = payload['output'];
  if (Array.isArray(output) && output.length > 0) return true;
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
    const details = payload['incomplete_details'];
    const reason = isRecord(details) ? details['reason'] : undefined;
    if (reason === 'max_output_tokens' || reason === 'max_tokens') {
      if (!outputStructureOk(payload)) return { kind: 'malformed', message: 'upstream returned a malformed response' };
      return { kind: 'partial', reason: 'max_output_tokens' };
    }
    if (reason === 'content_filter') {
      if (!outputStructureOk(payload)) return { kind: 'malformed', message: 'upstream returned a malformed response' };
      return { kind: 'partial', reason: 'content_filter' };
    }
    return {
      kind: 'malformed',
      message: 'upstream reported an incomplete response without a recognised reason',
    };
  }
  if (status === 'completed') {
    if (!outputStructureOk(payload)) return { kind: 'malformed', message: 'upstream returned a malformed response' };
    return { kind: 'ok' };
  }
  if (typeof status === 'string' && status.length > 0) {
    // in_progress, queued, or any status this gateway cannot vouch for.
    return { kind: 'unfinished', message: `upstream reported status ${status}` };
  }
  if (status !== undefined && status !== null) {
    return { kind: 'malformed', message: 'upstream returned a malformed status' };
  }
  if (hasOutputEvidence(payload) && outputStructureOk(payload)) return { kind: 'ok' };
  return { kind: 'malformed', message: 'upstream returned a response without a terminal status' };
}

function chatMessageOk(message: JsonObject): boolean {
  const content = message['content'];
  if (content !== undefined && content !== null) {
    if (typeof content === 'string') {
      // fine
    } else if (Array.isArray(content)) {
      for (const part of content) if (!isRecord(part)) return false;
    } else {
      return false;
    }
  }
  const toolCalls = message['tool_calls'];
  if (toolCalls !== undefined) {
    if (!Array.isArray(toolCalls)) return false;
    for (const call of toolCalls) {
      if (!isRecord(call)) return false;
      const fn = call['function'];
      if (!isRecord(fn)) return false;
      if (typeof fn['name'] !== 'string' || fn['name'].length === 0) return false;
      if (typeof fn['arguments'] !== 'string') return false;
    }
  }
  return true;
}

function chatFact(payload: JsonObject): ResponseFact {
  const choices = payload['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    return { kind: 'malformed', message: 'upstream returned no choices' };
  }
  for (const choice of choices) {
    if (!isRecord(choice)) return { kind: 'malformed', message: 'upstream returned a malformed choice' };
  }
  const choice = choices.find((entry) => (entry as JsonObject)['index'] === 0) ?? (choices[0] as JsonObject);
  const message = choice['message'];
  if (!isRecord(message) || !chatMessageOk(message)) {
    return { kind: 'malformed', message: 'upstream returned a malformed choice' };
  }
  const finish = choice['finish_reason'];
  if (finish === null || finish === undefined) {
    return { kind: 'unfinished', message: 'upstream returned no finish_reason' };
  }
  if (typeof finish !== 'string' || finish.length === 0) {
    return { kind: 'malformed', message: 'upstream returned a malformed finish_reason' };
  }
  if (finish === 'length') return { kind: 'partial', reason: 'max_output_tokens' };
  if (finish === 'content_filter') return { kind: 'partial', reason: 'content_filter' };
  if (finish === 'stop' || finish === 'tool_calls' || finish === 'function_call') {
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

/** Response `incomplete_details.reason` values this gateway maps as partial. */
export function incompleteReasonOf(payload: JsonObject): 'max_output_tokens' | 'content_filter' | null {
  const details = payload['incomplete_details'];
  const reason = isRecord(details) ? details['reason'] : undefined;
  if (reason === 'max_output_tokens' || reason === 'max_tokens') return 'max_output_tokens';
  if (reason === 'content_filter') return 'content_filter';
  return null;
}
