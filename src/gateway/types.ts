/**
 * Shared vocabulary for the protocol gateway: three entry protocols
 * (Anthropic Messages, OpenAI Responses and OpenAI Chat Completions), one
 * upstream route per model, and the frozen detection result shapes.
 */

export type EntryProtocol = 'anthropic-messages' | 'openai-responses' | 'openai-chat-completions';

export const ENTRY_MESSAGES: EntryProtocol = 'anthropic-messages';
export const ENTRY_RESPONSES: EntryProtocol = 'openai-responses';
export const ENTRY_CHAT: EntryProtocol = 'openai-chat-completions';

/** Exact entry path for each protocol (frozen, see docs/acceptance-0.6.md). */
export const ENTRY_PATHS: Record<EntryProtocol, string> = {
  [ENTRY_MESSAGES]: '/v1/messages',
  [ENTRY_RESPONSES]: '/v1/responses',
  [ENTRY_CHAT]: '/v1/chat/completions',
};

export function isEntryProtocol(value: unknown): value is EntryProtocol {
  return value === ENTRY_MESSAGES || value === ENTRY_RESPONSES || value === ENTRY_CHAT;
}

/** One model route: inbound model name -> upstream protocol, URL and model. */
export interface GatewayRoute {
  /** Inbound model name that selects this route (also the alias target). */
  model: string;
  /** Upstream base URL, e.g. `https://api.example.com` or `http://127.0.0.1:9000/v1`. */
  upstreamUrl: string;
  /** Protocol spoken to the upstream. */
  protocol: EntryProtocol;
  /** Model name sent upstream. */
  upstreamModel: string;
  /** Env var holding the upstream key. Absent means "forward the inbound key". */
  keyEnv?: string;
}

export interface GatewayOptions {
  /** 0 asks the OS for a free port. */
  port: number;
  /** Inbound model used when a request omits `model`. */
  defaultModel: string;
  /** Routes; the default model must have a route. */
  routes: GatewayRoute[];
  /** alias -> route model name. */
  aliases?: Record<string, string>;
  /** `anthropic-version` used when the inbound request does not carry one. */
  anthropicVersion?: string;
  /** Upstream request timeout in milliseconds. */
  upstreamTimeoutMs?: number;
  /** Optional log sink; never receives credentials. */
  log?: (line: string) => void;
}

export interface GatewayHandle {
  url: string;
  port: number;
  close: () => Promise<void>;
}

/** Plain JSON object helper type used across the translation modules. */
export type JsonObject = Record<string, unknown>;

/** Anthropic error envelope. */
export interface AnthropicErrorEnvelope {
  type: 'error';
  error: { type: string; message: string };
}

/** OpenAI error envelope. */
export interface ResponsesErrorEnvelope {
  error: { message: string; type: string; param: string | null; code: string | null };
}

/**
 * Frozen protocol detection precedence (see docs/acceptance-0.5.md):
 * 1. exact path `/v1/messages` -> anthropic-messages;
 * 2. exact path `/v1/responses` -> openai-responses;
 * 3. everything else -> unknown (404).
 * The body never selects a different chain: a body that clearly belongs to the
 * other protocol is rejected as a conflict in the path protocol's error format.
 */
export type DetectedRoute =
  | { kind: 'route'; protocol: EntryProtocol; path: '/v1/messages' | '/v1/responses' | '/v1/chat/completions' }
  | { kind: 'not-found' }
  | { kind: 'method-not-allowed'; protocol: EntryProtocol; allow: string };

export function protocolErrorBody(protocol: EntryProtocol, type: string, message: string): AnthropicErrorEnvelope | ResponsesErrorEnvelope {
  if (protocol === ENTRY_MESSAGES) {
    return { type: 'error', error: { type, message } };
  }
  // OpenAI error types do not include Anthropic's vocabulary; map the ones we emit.
  const openaiType = type === 'not_found_error' || type === 'authentication_error' || type === 'rate_limit_error' || type === 'permission_error'
    ? 'invalid_request_error'
    : type === 'api_error' || type === 'overloaded_error'
      ? 'server_error'
      : 'invalid_request_error';
  return { error: { message, type: openaiType, param: null, code: type } };
}
