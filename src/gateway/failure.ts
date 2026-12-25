/**
 * F05: recognise an upstream failure before any protocol translation.
 *
 * A translator that only reads `output` / `choices` turns a failure payload into a
 * normal completion (`end_turn`, `stop`, `completed`). The gateway checks the
 * payload first and answers with the entry protocol's error envelope instead.
 *
 * Only explicit failure evidence is recognised here; a legal incomplete status
 * (max_tokens / length / content_filter) stays a partial completion and is mapped
 * by the translators as before.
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

export interface UpstreamFailure {
  message: string;
}

/**
 * Returns a failure description when `payload` is an upstream failure for the
 * given upstream protocol, otherwise null.
 */
export function upstreamFailureOf(protocol: EntryProtocol, payload: JsonObject): UpstreamFailure | null {
  const error = payload['error'];
  if (error !== undefined && error !== null && error !== false) {
    return { message: messageOf(error, 'upstream reported an error') };
  }
  if (protocol === ENTRY_RESPONSES) {
    const status = payload['status'];
    if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
      const nested = isRecord(payload['response']) ? payload['response']['error'] : undefined;
      return { message: messageOf(nested, `upstream reported status ${String(status)}`) };
    }
    return null;
  }
  if (protocol === ENTRY_CHAT) {
    const choices = payload['choices'];
    if (!Array.isArray(choices) || choices.length === 0) {
      return { message: 'upstream returned no choices' };
    }
    return null;
  }
  return null;
}
