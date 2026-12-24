import { ENTRY_CHAT, ENTRY_MESSAGES, ENTRY_RESPONSES, ENTRY_PATHS, type DetectedRoute, type EntryProtocol } from './types.js';

/**
 * Protocol detection (docs/acceptance-0.5.md and docs/acceptance-0.6.md).
 *
 * Precedence, highest first:
 *   1. exact pathname `/v1/messages`          -> anthropic-messages
 *   2. exact pathname `/v1/responses`         -> openai-responses
 *   3. exact pathname `/v1/chat/completions`  -> openai-chat-completions
 *   4. anything else                          -> not-found (404)
 *
 * The body never re-routes a request. A body that carries another protocol's
 * exclusive markers is a conflict and is rejected in the path protocol's error
 * format. Query strings are ignored; a trailing slash is tolerated.
 */
export function detectRoute(method: string, pathname: string): DetectedRoute {
  const path = normalizePath(pathname);
  const protocol: EntryProtocol | null =
    path === ENTRY_PATHS[ENTRY_MESSAGES]
      ? ENTRY_MESSAGES
      : path === ENTRY_PATHS[ENTRY_RESPONSES]
        ? ENTRY_RESPONSES
        : path === ENTRY_PATHS[ENTRY_CHAT]
          ? ENTRY_CHAT
          : null;
  if (protocol === null) return { kind: 'not-found' };
  if (method.toUpperCase() !== 'POST') {
    return { kind: 'method-not-allowed', protocol, allow: 'POST' };
  }
  return { kind: 'route', protocol, path: path as '/v1/messages' | '/v1/responses' | '/v1/chat/completions' };
}

export function normalizePath(pathname: string): string {
  const q = pathname.indexOf('?');
  let path = q >= 0 ? pathname.slice(0, q) : pathname;
  if (path.length > 1 && path.endsWith('/')) path = path.replace(/\/+$/, '');
  return path;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** True when the body carries markers exclusive to OpenAI Responses requests. */
export function looksLikeResponsesBody(body: unknown): boolean {
  if (!isRecord(body)) return false;
  return (
    (Object.prototype.hasOwnProperty.call(body, 'input') && body['input'] !== undefined) ||
    typeof body['previous_response_id'] === 'string' ||
    typeof body['instructions'] === 'string'
  );
}

/** True when the body carries markers exclusive to Anthropic Messages requests. */
export function looksLikeMessagesBody(body: unknown): boolean {
  if (!isRecord(body)) return false;
  return (
    Array.isArray(body['messages']) ||
    typeof body['system'] === 'string' ||
    Array.isArray(body['system']) ||
    body['max_tokens'] !== undefined
  );
}

/**
 * True when the body carries top-level markers that belong to a Responses or
 * Messages request but never to a Chat Completions request. `max_tokens` and
 * `messages` are shared with Chat Completions and are not markers here.
 */
export function looksLikeChatConflictBody(body: unknown): boolean {
  if (!isRecord(body)) return false;
  return (
    looksLikeResponsesBody(body) ||
    typeof body['system'] === 'string' ||
    Array.isArray(body['system'])
  );
}

const CHAT_ROLES = new Set(['system', 'developer', 'user', 'assistant', 'tool']);

export interface DetectionError {
  ok: false;
  status: number;
  protocol: EntryProtocol | null;
  type: string;
  message: string;
  code?: string;
}

export interface DetectionOk {
  ok: true;
  protocol: EntryProtocol;
  body: Record<string, unknown>;
}

export type DetectionResult = DetectionOk | DetectionError;

/**
 * Validate a request body against the protocol selected by its path.
 * Returns the parsed object on success, or a ready-to-send error.
 */
export function detectAndValidate(method: string, pathname: string, rawBody: string): DetectionResult {
  const route = detectRoute(method, pathname);
  if (route.kind === 'not-found') {
    return { ok: false, status: 404, protocol: null, type: 'not_found_error', message: `no such route: ${normalizePath(pathname)}` };
  }
  if (route.kind === 'method-not-allowed') {
    return { ok: false, status: 405, protocol: route.protocol, type: 'invalid_request_error', message: `method not allowed; use ${route.allow} on ${normalizePath(pathname)}` };
  }

  let parsed: unknown;
  try {
    parsed = rawBody.trim().length === 0 ? undefined : JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'request body is not valid JSON' };
  }
  if (!isRecord(parsed)) {
    return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'request body must be a JSON object' };
  }

  if (route.protocol === ENTRY_MESSAGES) {
    if (looksLikeResponsesBody(parsed)) {
      return {
        ok: false,
        status: 400,
        protocol: route.protocol,
        type: 'invalid_request_error',
        message: 'protocol conflict: /v1/messages received an OpenAI Responses-shaped body (input / instructions / previous_response_id)',
      };
    }
    if (!Array.isArray(parsed['messages'])) {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'messages: field is required and must be an array' };
    }
    if (parsed['messages'].length === 0) {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'messages: at least one message is required' };
    }
    if (typeof parsed['max_tokens'] !== 'number' || !Number.isFinite(parsed['max_tokens']) || parsed['max_tokens'] <= 0) {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'max_tokens: field is required and must be a positive number' };
    }
    if (parsed['model'] !== undefined && typeof parsed['model'] !== 'string') {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'model: must be a string' };
    }
    if (parsed['stream'] !== undefined && typeof parsed['stream'] !== 'boolean') {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'stream: must be a boolean' };
    }
    const messages = parsed['messages'] as unknown[];
    for (let i = 0; i < messages.length; i += 1) {
      const message = messages[i];
      if (!isRecord(message) || typeof message['role'] !== 'string' || (message['role'] !== 'user' && message['role'] !== 'assistant')) {
        return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}: role must be "user" or "assistant"` };
      }
      const content = message['content'];
      if (typeof content !== 'string' && !Array.isArray(content)) {
        return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}.content: must be a string or an array of blocks` };
      }
    }
    return { ok: true, protocol: route.protocol, body: parsed };
  }

  if (route.protocol === ENTRY_CHAT) {
    if (looksLikeChatConflictBody(parsed)) {
      return {
        ok: false,
        status: 400,
        protocol: route.protocol,
        type: 'invalid_request_error',
        message: 'protocol conflict: /v1/chat/completions received an OpenAI Responses- or Anthropic Messages-shaped body (input / instructions / previous_response_id / system)',
      };
    }
    const messages = parsed['messages'];
    if (!Array.isArray(messages)) {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'messages: field is required and must be an array' };
    }
    if (messages.length === 0) {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'messages: at least one message is required' };
    }
    for (let i = 0; i < messages.length; i += 1) {
      const message = messages[i];
      if (!isRecord(message) || typeof message['role'] !== 'string' || !CHAT_ROLES.has(message['role'])) {
        return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}: role must be "system", "developer", "user", "assistant" or "tool"` };
      }
      const content = message['content'];
      const hasToolCalls = Array.isArray(message['tool_calls']);
      if (content !== undefined && content !== null && typeof content !== 'string' && !Array.isArray(content)) {
        return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}.content: must be a string or an array of parts` };
      }
      if (content === undefined && !(message['role'] === 'assistant' && hasToolCalls)) {
        return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}.content: is required` };
      }
      if (message['role'] === 'tool' && (typeof message['tool_call_id'] !== 'string' || message['tool_call_id'].length === 0)) {
        return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}.tool_call_id: is required for a tool message` };
      }
      const toolCalls = message['tool_calls'];
      if (toolCalls !== undefined) {
        if (!Array.isArray(toolCalls)) {
          return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}.tool_calls: must be an array` };
        }
        for (let j = 0; j < toolCalls.length; j += 1) {
          const call = toolCalls[j];
          const fn = isRecord(call) ? call['function'] : undefined;
          if (!isRecord(call) || typeof call['id'] !== 'string' || !isRecord(fn) || typeof fn['name'] !== 'string') {
            return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}.tool_calls.${j}: id, function.name and function.arguments are required` };
          }
          // Some clients send function.arguments as a JSON object. The protocol
          // carries a JSON string, so normalize exactly once here; the same
          // value is then forwarded to every upstream protocol.
          const rawArguments = fn['arguments'];
          if (isRecord(rawArguments)) {
            fn['arguments'] = JSON.stringify(rawArguments);
          } else if (typeof rawArguments !== 'string') {
            return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: `messages.${i}.tool_calls.${j}.function.arguments: must be a string or an object` };
          }
        }
      }
    }
    if (parsed['model'] !== undefined && typeof parsed['model'] !== 'string') {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'model: must be a string' };
    }
    if (parsed['stream'] !== undefined && typeof parsed['stream'] !== 'boolean') {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'stream: must be a boolean' };
    }
    if (parsed['tools'] !== undefined && !Array.isArray(parsed['tools'])) {
      return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'tools: must be an array' };
    }
    return { ok: true, protocol: route.protocol, body: parsed };
  }

  // openai-responses entry
  if (looksLikeMessagesBody(parsed) && !looksLikeResponsesBody(parsed)) {
    return {
      ok: false,
      status: 400,
      protocol: route.protocol,
      type: 'invalid_request_error',
      message: 'protocol conflict: /v1/responses received an Anthropic Messages-shaped body (messages / system / max_tokens)',
    };
  }
  if (parsed['input'] === undefined) {
    return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'input: field is required for /v1/responses' };
  }
  if (typeof parsed['input'] !== 'string' && !Array.isArray(parsed['input'])) {
    return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'input: must be a string or an array of items' };
  }
  if (parsed['model'] !== undefined && typeof parsed['model'] !== 'string') {
    return { ok: false, status: 400, protocol: route.protocol, type: 'invalid_request_error', message: 'model: must be a string' };
  }
  return { ok: true, protocol: route.protocol, body: parsed };
}
