import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { enforceHttpBoundary } from '../http-boundary.js';
import { MIN_SCRUBBABLE_SECRET, Redactor, containsAnySecretForm } from '../security/redact.js';
import { SecretStreamScrubber } from '../security/stream-redact.js';
import { StreamContentGuard } from '../security/stream-content-guard.js';
import { detectAndValidate } from './detect.js';
import { upstreamFailureOf } from './failure.js';
import { responseFactOf } from './response-fact.js';
import { anthropicErrorTypeForStatus, errorForEntryProtocol, responsesJsonToAnthropicMessage, type UpstreamError } from './translate-response.js';
import { AnthropicStreamTranslator } from './translate-stream.js';
import { anthropicToResponsesRequest, TranslationError } from './translate-request.js';
import {
  chatJsonToAnthropicMessage,
  chatJsonToResponses,
  chatToResponsesRequest,
  messagesToChatRequest,
  responsesJsonToChatCompletion,
  responsesToChatRequest,
} from './translate-chat.js';
import {
  AnthropicFromChatStreamTranslator,
  ChatFromResponsesStreamTranslator,
  ChatStreamValidator,
  ResponsesFromChatStreamTranslator,
} from './translate-chat-stream.js';
import {
  ENTRY_CHAT,
  ENTRY_MESSAGES,
  ENTRY_RESPONSES,
  protocolErrorBody,
  type AnthropicErrorEnvelope,
  type EntryProtocol,
  type GatewayHandle,
  type GatewayOptions,
  type GatewayRoute,
  type JsonObject,
  type ResponsesErrorEnvelope,
} from './types.js';

/**
 * Local protocol gateway (0.6). Three exact entry paths:
 *   POST /v1/messages          -> Anthropic Messages protocol
 *   POST /v1/responses         -> OpenAI Responses protocol
 *   POST /v1/chat/completions  -> OpenAI Chat Completions protocol
 *
 * Supported upstream combinations:
 *   messages  entry -> messages  upstream (passthrough)
 *   messages  entry -> responses upstream (request/response/SSE translation)
 *   messages  entry -> chat      upstream (request/response/SSE translation)
 *   responses entry -> responses upstream (passthrough + HTTP boundary)
 *   responses entry -> chat      upstream (request/response/SSE translation)
 *   chat      entry -> chat      upstream (passthrough, validating SSE)
 *   chat      entry -> responses upstream (request/response/SSE translation)
 *   responses entry -> messages  upstream (rejected: unsupported)
 *   chat      entry -> messages  upstream (rejected: unsupported)
 *
 * Each request has its own state (body, route, translator, AbortController);
 * nothing is shared across concurrent requests except the immutable options.
 */

const MAX_BODY_BYTES = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 300_000;

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function upstreamEndpoint(upstreamUrl: string, protocol: EntryProtocol): string {
  const target = protocol === ENTRY_MESSAGES ? '/v1/messages' : protocol === ENTRY_CHAT ? '/v1/chat/completions' : '/v1/responses';
  const trimmed = upstreamUrl.replace(/\/+$/, '');
  const suffixPattern = /\/v1\/(messages|responses|chat\/completions)$/;
  if (suffixPattern.test(trimmed)) return trimmed.replace(suffixPattern, target);
  if (/\/v1$/.test(trimmed)) return `${trimmed}${target.slice(3)}`;
  return `${trimmed}${target}`;
}

interface StreamTranslator {
  push(chunk: Uint8Array): string;
  end(): string;
  abort(message?: string): string;
  readonly isFinished: boolean;
  readonly isFailed: boolean;
}

/** Pick the translator for an entry/upstream protocol pair, or null for byte pass-through. */
function streamTranslatorFor(
  entryProtocol: EntryProtocol,
  upstreamProtocol: EntryProtocol,
  requestedModel: string,
): StreamTranslator | null {
  if (entryProtocol === ENTRY_MESSAGES && upstreamProtocol === ENTRY_RESPONSES) {
    return new AnthropicStreamTranslator({ model: requestedModel });
  }
  if (entryProtocol === ENTRY_MESSAGES && upstreamProtocol === ENTRY_CHAT) {
    return new AnthropicFromChatStreamTranslator({ model: requestedModel });
  }
  if (entryProtocol === ENTRY_CHAT && upstreamProtocol === ENTRY_RESPONSES) {
    return new ChatFromResponsesStreamTranslator({ model: requestedModel });
  }
  if (entryProtocol === ENTRY_RESPONSES && upstreamProtocol === ENTRY_CHAT) {
    return new ResponsesFromChatStreamTranslator({ model: requestedModel });
  }
  if (entryProtocol === ENTRY_CHAT && upstreamProtocol === ENTRY_CHAT) {
    return new ChatStreamValidator({ model: requestedModel });
  }
  return null;
}

/** Pick the JSON translator for an entry/upstream protocol pair, or null for byte pass-through. */
function jsonTranslatorFor(
  entryProtocol: EntryProtocol,
  upstreamProtocol: EntryProtocol,
): ((payload: JsonObject, requestedModel: string) => JsonObject) | null {
  if (entryProtocol === ENTRY_MESSAGES && upstreamProtocol === ENTRY_RESPONSES) {
    return (payload, requestedModel) => responsesJsonToAnthropicMessage(payload, requestedModel);
  }
  if (entryProtocol === ENTRY_MESSAGES && upstreamProtocol === ENTRY_CHAT) {
    return (payload, requestedModel) => chatJsonToAnthropicMessage(payload, requestedModel);
  }
  if (entryProtocol === ENTRY_CHAT && upstreamProtocol === ENTRY_RESPONSES) {
    return (payload, requestedModel) => responsesJsonToChatCompletion(payload, requestedModel);
  }
  if (entryProtocol === ENTRY_RESPONSES && upstreamProtocol === ENTRY_CHAT) {
    return (payload, requestedModel) => chatJsonToResponses(payload, requestedModel);
  }
  return null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let rejected = false;
    req.on('data', (chunk: Buffer) => {
      if (rejected) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejected = true;
        reject(new Error('request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (!rejected) reject(err);
    });
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string | undefined> = {}): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(text)),
    ...extraHeaders,
  });
  res.end(text);
}

function statusForUpstream(status: number): number {
  return status >= 400 && status <= 599 ? status : 502;
}

interface ResolvedModel {
  requestedModel: string;
  route: GatewayRoute;
}

function resolveModel(body: JsonObject, options: GatewayOptions): ResolvedModel | { error: string } {
  const bodyModel = typeof body['model'] === 'string' && body['model'].length > 0 ? body['model'] : undefined;
  const requestedModel = bodyModel ?? options.defaultModel;
  if (requestedModel.length === 0) return { error: 'model: field is required' };
  const aliases = options.aliases ?? {};
  let canonical = requestedModel;
  const seen = new Set<string>();
  while (Object.prototype.hasOwnProperty.call(aliases, canonical) && !seen.has(canonical)) {
    seen.add(canonical);
    canonical = aliases[canonical] ?? canonical;
  }
  const route =
    options.routes.find((r) => r.model === canonical) ??
    options.routes.find((r) => r.model === requestedModel) ??
    (bodyModel === undefined ? options.routes.find((r) => r.model === options.defaultModel) : undefined);
  if (route === undefined) return { error: `model not found: ${requestedModel}` };
  return { requestedModel, route };
}

/** Every credential this request carries: the one sent upstream and any inbound copy. */
function requestSecrets(inbound: IncomingMessage, route: GatewayRoute, upstreamKey: string | undefined): string[] {
  const secrets: string[] = [];
  const add = (value: string | undefined): void => {
    if (value !== undefined && value.trim().length > 0 && !secrets.includes(value)) secrets.push(value);
  };
  if (typeof inbound.headers['x-api-key'] === 'string') add(inbound.headers['x-api-key']);
  if (typeof inbound.headers['authorization'] === 'string') add(inbound.headers['authorization'].replace(/^Bearer\s+/i, ''));
  if (route.keyEnv !== undefined) add(process.env[route.keyEnv]);
  add(upstreamKey);
  return secrets;
}

function resolveUpstreamKey(inbound: IncomingMessage, route: GatewayRoute): string | undefined {
  const inboundKey =
    typeof inbound.headers['x-api-key'] === 'string'
      ? inbound.headers['x-api-key']
      : typeof inbound.headers['authorization'] === 'string'
        ? inbound.headers['authorization'].replace(/^Bearer\s+/i, '')
        : undefined;
  if (route.keyEnv !== undefined) {
    const fromEnv = process.env[route.keyEnv];
    return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : undefined;
  }
  return inboundKey;
}

function upstreamHeaders(inbound: IncomingMessage, protocol: EntryProtocol, options: GatewayOptions, key: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (protocol === ENTRY_MESSAGES) {
    const version = typeof inbound.headers['anthropic-version'] === 'string' ? inbound.headers['anthropic-version'] : options.anthropicVersion ?? '2023-06-01';
    headers['anthropic-version'] = version;
    if (typeof inbound.headers['anthropic-beta'] === 'string' && inbound.headers['anthropic-beta'].length > 0) {
      headers['anthropic-beta'] = inbound.headers['anthropic-beta'];
    }
    if (key !== undefined && key.length > 0) headers['x-api-key'] = key;
  } else {
    if (key !== undefined && key.length > 0) headers['Authorization'] = `Bearer ${key}`;
  }
  return headers;
}

function entryErrorBody(protocol: EntryProtocol | null, type: string, message: string): unknown {
  if (protocol !== null) return protocolErrorBody(protocol, type, message);
  return { error: { message, type: 'invalid_request_error', param: null, code: type } };
}

/**
 * Diagnostic used whenever upstream text cannot be relayed safely (a credential
 * that is too short to scrub, or a message that still carries a known form).
 */
const UNRELAYABLE_UPSTREAM_TEXT = 'the upstream response contained content that could not be safely relayed';

/** Mask a credential that is too short to scrub without damaging protocol text. */
const SHORT_CREDENTIAL_STREAM = 'the upstream stream contained a credential that could not be safely relayed';

/** A chunk held a short credential; relaying must stop at once. */
class ShortCredentialSeen extends Error {}

/** Scrub every registered credential (all common encoded forms) out of an error envelope. */
function scrubEnvelope(
  envelope: AnthropicErrorEnvelope | ResponsesErrorEnvelope,
  redactor: Redactor,
): AnthropicErrorEnvelope | ResponsesErrorEnvelope {
  envelope.error.message = redactor.text(envelope.error.message);
  return envelope;
}

/** The last frame of a native (non-translating) SSE stream when relaying is stopped. */
function nativeStreamErrorFrame(protocol: EntryProtocol, message: string): string {
  if (protocol === ENTRY_MESSAGES) {
    return `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message } })}\n\n`;
  }
  if (protocol === ENTRY_RESPONSES) {
    return `event: error\ndata: ${JSON.stringify({ type: 'error', code: 'server_error', message, param: null })}\n\n`;
  }
  return `data: ${JSON.stringify({ error: { message, type: 'api_error', param: null, code: null } })}\n\ndata: [DONE]\n\n`;
}

/** Scrub registered credentials out of JSON keys and values, recursively. */
function scrubJsonValue(value: unknown, redactor: Redactor): unknown {
  if (typeof value === 'string') return redactor.literalText(value);
  if (Array.isArray(value)) return value.map((item) => scrubJsonValue(item, redactor));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[redactor.literalText(key)] = scrubJsonValue(item, redactor);
    }
    return out;
  }
  return value;
}

/**
 * Every string literal in raw text, decoded when it is a valid JSON string.
 * Keys and values are included, duplicates included, and a malformed literal
 * yields its raw inner text so a truncated escaped secret is still inspected.
 */
function decodedJsonStrings(raw: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < raw.length) {
    const open = raw.indexOf('"', i);
    if (open === -1) break;
    let j = open + 1;
    let escaped = false;
    let close = -1;
    while (j < raw.length) {
      const ch = raw[j];
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        close = j;
        break;
      }
      j += 1;
    }
    if (close === -1) {
      out.push(raw.slice(open + 1));
      break;
    }
    const inner = raw.slice(open + 1, close);
    try {
      const value: unknown = JSON.parse(raw.slice(open, close + 1));
      out.push(typeof value === 'string' ? value : inner);
    } catch {
      out.push(inner);
    }
    i = close + 1;
  }
  return out;
}

/**
 * F04: a stalled drain wait must end when the request is cancelled.
 *
 * Waiting on `drain` alone is unbounded: an upstream timeout aborts the fetch but
 * leaves the write waiting on a client that paused reading. The abort signal ends
 * the wait, the stalled connection is closed (the headers are already gone, so
 * there is no status left to set) and the request's resources are released.
 */
async function writeChunk(res: ServerResponse, chunk: Uint8Array | string, signal?: AbortSignal): Promise<void> {
  if (res.writableEnded || res.destroyed) return;
  if (!res.write(chunk)) {
    await new Promise<void>((resolve) => {
      const cleanup = (): void => {
        res.off('drain', done);
        res.off('close', done);
        res.off('error', done);
        signal?.removeEventListener('abort', onAbort);
      };
      const done = (): void => {
        cleanup();
        resolve();
      };
      const onAbort = (): void => {
        cleanup();
        if (!res.destroyed) res.destroy();
        resolve();
      };
      res.on('drain', done);
      res.on('close', done);
      res.on('error', done);
      signal?.addEventListener('abort', onAbort, { once: true });
      // The signal may have been aborted between the check above and the listener.
      if (signal?.aborted) onAbort();
    });
  }
}

export async function createGateway(options: GatewayOptions): Promise<GatewayHandle> {
  const activeControllers = new Set<AbortController>();
  const server = createServer((req, res) => {
    // A cancelled client or an abort-destroyed socket can emit 'error' late; without
    // a listener that becomes an uncaught exception and takes the gateway down.
    res.on('error', () => undefined);
    void handleRequest(req, res).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: { message: `internal gateway error: ${message}`, type: 'server_error', param: null, code: null } });
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const logLine = (protocol: string, model: string, status: number, entry: string, detail?: string): void => {
      options.log?.(
        `[gateway] ${method} ${url.pathname} entry=${entry} model=${model} upstream=${protocol} status=${status} ${Date.now() - started}ms${detail === undefined ? '' : ` ${detail}`}`,
      );
    };

    if (method !== 'POST') {
      const detection = detectAndValidate(method, url.pathname, '');
      if (detection.ok === false) {
        const headers: Record<string, string> = detection.status === 405 ? { Allow: 'POST' } : {};
        sendJson(res, detection.status, entryErrorBody(detection.protocol, detection.type, detection.message), headers);
        logLine('-', '-', detection.status, detection.protocol ?? 'unknown');
        return;
      }
    }

    let rawBody: string;
    try {
      rawBody = await readBody(req);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'could not read request body';
      sendJson(res, message.includes('too large') ? 413 : 400, entryErrorBody(null, 'invalid_request_error', message));
      logLine('-', '-', 400, 'unknown');
      return;
    }

    const detection = detectAndValidate(method, url.pathname, rawBody);
    if (detection.ok === false) {
      const headers: Record<string, string> = detection.status === 405 ? { Allow: 'POST' } : {};
      sendJson(res, detection.status, entryErrorBody(detection.protocol, detection.type, detection.message), headers);
      logLine('-', '-', detection.status, detection.protocol ?? 'unknown');
      return;
    }
    const entryProtocol = detection.protocol;
    const body = detection.body;
    const stream = body['stream'] === true;
    const entryLabel = entryProtocol === ENTRY_MESSAGES ? 'messages' : entryProtocol === ENTRY_CHAT ? 'chat' : 'responses';

    const resolved = resolveModel(body, options);
    if ('error' in resolved) {
      const status = 404;
      sendJson(res, status, entryErrorBody(entryProtocol, 'not_found_error', resolved.error));
      logLine('-', '-', status, entryLabel);
      return;
    }
    const { requestedModel, route } = resolved;

    if (
      (entryProtocol === ENTRY_RESPONSES || entryProtocol === ENTRY_CHAT) &&
      route.protocol === ENTRY_MESSAGES
    ) {
      const status = 400;
      const entryName = entryProtocol === ENTRY_CHAT ? 'OpenAI Chat Completions' : 'OpenAI Responses';
      const message = `unsupported protocol combination: ${entryName} entry with an Anthropic Messages upstream is not supported`;
      sendJson(res, status, entryErrorBody(entryProtocol, 'invalid_request_error', message));
      logLine('messages', requestedModel, status, entryLabel);
      return;
    }

    const upstreamKey = resolveUpstreamKey(req, route);
    const secrets = requestSecrets(req, route, upstreamKey);
    const redactor = new Redactor({ literals: secrets });
    // R2-B: a credential shorter than MIN_SCRUBBABLE_SECRET cannot be replaced
    // inside protocol text without shredding normal content. Such a credential
    // is accepted (no global length rule) but its upstream echo is never
    // relayed: upstream text is withheld, or the stream is stopped.
    const shortSecrets = secrets.filter((value) => {
      const trimmed = value.trim();
      return trimmed.length > 0 && trimmed.length < MIN_SCRUBBABLE_SECRET;
    });
    if (shortSecrets.length > 0) {
      // R3-B4: short credentials are accepted (no global minimum length), but a
      // response that echoes one cannot be relayed safely. Tell the operator
      // once per request; the value itself is never logged.
      options.log?.(
        `[gateway] warning: a request credential is shorter than ${MIN_SCRUBBABLE_SECRET} characters; any response containing it will be withheld`,
      );
    }
    const unsafeShortSecretIn = (text: string): boolean =>
      shortSecrets.length > 0 && containsAnySecretForm(text, shortSecrets);
    /** Short credential in raw text or in any decoded JSON string (keys included). */
    const decodedShortSecretIn = (text: string): boolean =>
      shortSecrets.length > 0 &&
      (containsAnySecretForm(text, shortSecrets) ||
        decodedJsonStrings(text).some((value) => containsAnySecretForm(value, shortSecrets)));
    /** A registered long credential survives decoding (escaped/encoded forms included). */
    const decodedLongSecretIn = (text: string): boolean =>
      decodedJsonStrings(text).some((value) => redactor.literalText(value) !== value);
    const safeMessage = (text: string): string => {
      if (unsafeShortSecretIn(text)) return UNRELAYABLE_UPSTREAM_TEXT;
      return redactor.text(text);
    };

    let upstreamBody: JsonObject;
    try {
      if (entryProtocol === ENTRY_MESSAGES && route.protocol === ENTRY_MESSAGES) {
        upstreamBody = { ...body, model: route.upstreamModel };
      } else if (entryProtocol === ENTRY_CHAT && route.protocol === ENTRY_CHAT) {
        upstreamBody = { ...body, model: route.upstreamModel };
      } else if (entryProtocol === ENTRY_MESSAGES && route.protocol === ENTRY_RESPONSES) {
        const translated = anthropicToResponsesRequest(body, route.upstreamModel);
        upstreamBody = enforceHttpBoundary(translated).body as JsonObject;
      } else if (entryProtocol === ENTRY_MESSAGES && route.protocol === ENTRY_CHAT) {
        upstreamBody = messagesToChatRequest(body, route.upstreamModel);
      } else if (entryProtocol === ENTRY_CHAT && route.protocol === ENTRY_RESPONSES) {
        const translated = chatToResponsesRequest(body, route.upstreamModel);
        upstreamBody = enforceHttpBoundary(translated).body as JsonObject;
      } else if (entryProtocol === ENTRY_RESPONSES && route.protocol === ENTRY_CHAT) {
        upstreamBody = responsesToChatRequest(body, route.upstreamModel);
      } else {
        const bounded = enforceHttpBoundary({ ...body, model: route.upstreamModel }).body;
        upstreamBody = bounded as JsonObject;
      }
    } catch (err) {
      const raw = err instanceof TranslationError ? err.message : err instanceof Error ? err.message : 'invalid request';
      const message = safeMessage(raw);
      const status = 400;
      sendJson(res, status, entryErrorBody(entryProtocol, 'invalid_request_error', message));
      logLine(route.protocol, requestedModel, status, entryLabel);
      return;
    }

    const endpoint = upstreamEndpoint(route.upstreamUrl, route.protocol);
    const headers = upstreamHeaders(req, route.protocol, options, upstreamKey);
    if (stream) headers['Accept'] = 'text/event-stream';

    const controller = new AbortController();
    activeControllers.add(controller);
    let timedOut = false;
    const timeoutMs = options.upstreamTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onClientClose = (): void => {
      if (!res.writableFinished) controller.abort();
    };
    res.on('close', onClientClose);

    const cleanup = (): void => {
      clearTimeout(timer);
      res.off('close', onClientClose);
      activeControllers.delete(controller);
    };

    let upstreamResponse: Response;
    try {
      upstreamResponse = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(upstreamBody),
        signal: controller.signal,
      });
    } catch (err) {
      cleanup();
      if (res.destroyed) return;
      const raw = timedOut ? `upstream timed out after ${timeoutMs}ms` : `upstream request failed: ${err instanceof Error ? err.message : String(err)}`;
      const message = safeMessage(raw);
      const status = timedOut ? 504 : 502;
      sendJson(res, status, entryErrorBody(entryProtocol, 'api_error', message));
      logLine(route.protocol, requestedModel, status, entryLabel);
      return;
    }

    if (!upstreamResponse.ok) {
      const text = await upstreamResponse.text().catch(() => '');
      cleanup();
      if (res.destroyed) return;
      const status = statusForUpstream(upstreamResponse.status);
      // R3-B1: a credential that can be decoded from the error body (plain JSON
      // escapes, including per-character \uXXXX forms) must be judged on the
      // decoded value, not only on raw bytes. The envelope message is scrubbed
      // again by scrubEnvelope() after extractErrorMessage() decodes it.
      const upstreamText = decodedShortSecretIn(text) ? '' : redactor.text(text);
      const envelope = errorForEntryProtocol(
        entryProtocol,
        status,
        upstreamText,
        `upstream returned HTTP ${upstreamResponse.status}`,
      );
      sendJson(res, status, scrubEnvelope(envelope, redactor));
      logLine(route.protocol, requestedModel, status, entryLabel);
      return;
    }

    const upstreamIsStream = (upstreamResponse.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream') || stream;

    try {
      if (stream) {
        const outcome = await forwardStream(
          res,
          upstreamResponse,
          entryProtocol,
          route.protocol as EntryProtocol,
          requestedModel,
          controller.signal,
          redactor,
          secrets,
        );
        const terminal = timedOut ? 'timeout' : controller.signal.aborted ? 'aborted' : outcome;
        logLine(route.protocol, requestedModel, 200, entryLabel, `stream=${terminal}`);
      } else {
        const rawText = await upstreamResponse.text();
        if (res.destroyed) return;
        const jsonTranslator = jsonTranslatorFor(entryProtocol, route.protocol as EntryProtocol);
        let parsed: unknown;
        let parseOk = true;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parseOk = false;
        }
        if (jsonTranslator !== null) {
          if (!parseOk) {
            sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', 'upstream returned a non-JSON response'));
            logLine(route.protocol, requestedModel, 502, entryLabel);
            return;
          }
          if (!isRecord(parsed)) {
            sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', 'upstream returned a non-object response'));
            logLine(route.protocol, requestedModel, 502, entryLabel);
            return;
          }
          const fact = responseFactOf(route.protocol as EntryProtocol, parsed);
          if (fact.kind === 'failure' || fact.kind === 'unfinished' || fact.kind === 'malformed') {
            const status = 502;
            sendJson(res, status, entryErrorBody(entryProtocol, 'api_error', safeMessage(fact.message)));
            logLine(route.protocol, requestedModel, status, entryLabel, 'upstream-failure');
            return;
          }
          const message = jsonTranslator(parsed, requestedModel);
          // R3-B1: the converted body (keys and values, decoded JSON escapes) must
          // not carry a short credential. A decoded long credential is scrubbed.
          if (decodedShortSecretIn(JSON.stringify(message))) {
            sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', UNRELAYABLE_UPSTREAM_TEXT));
            logLine(route.protocol, requestedModel, 502, entryLabel, 'short-credential');
            return;
          }
          sendJson(res, 200, scrubJsonValue(message, redactor));
          logLine(route.protocol, requestedModel, 200, entryLabel);
        } else {
          // F-081-01/F-081-02: a native Chat body still has to be a readable
          // chat completion. Structural invalid or unfinished bodies are not
          // forwarded as success; Responses keeps its own pass-through contract.
          if (route.protocol === ENTRY_CHAT && parseOk && isRecord(parsed)) {
            const fact = responseFactOf(ENTRY_CHAT, parsed);
            if (fact.kind === 'unfinished' || fact.kind === 'malformed') {
              sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', safeMessage(fact.message)));
              logLine(route.protocol, requestedModel, 502, entryLabel, 'upstream-failure');
              return;
            }
          }
          if (decodedShortSecretIn(rawText)) {
            sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', UNRELAYABLE_UPSTREAM_TEXT));
            logLine(route.protocol, requestedModel, 502, entryLabel, 'short-credential');
            return;
          }
          const contentType = upstreamResponse.headers.get('content-type') ?? 'application/json; charset=utf-8';
          const failure = parseOk && isRecord(parsed) ? upstreamFailureOf(route.protocol as EntryProtocol, parsed) : null;
          if (decodedLongSecretIn(rawText)) {
            // R3-B1: the raw bytes carry a credential the decoded view proves is
            // there. Re-encode the scrubbed decoded value so no untrusted raw
            // bytes (including duplicate keys the parser dropped) are forwarded.
            if (parseOk && isRecord(parsed)) {
              sendJson(res, 200, scrubJsonValue(parsed, redactor));
              logLine(route.protocol, requestedModel, 200, entryLabel, 'scrubbed');
            } else {
              sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', UNRELAYABLE_UPSTREAM_TEXT));
              logLine(route.protocol, requestedModel, 502, entryLabel, 'encoded-credential');
            }
            return;
          }
          if (!res.headersSent) res.writeHead(200, { 'Content-Type': contentType });
          // R2-B: byte pass-through stays byte-identical unless the upstream
          // echoed a registered credential (in any common encoded form).
          res.end(failure === null ? redactor.literalText(rawText) : safeMessage(rawText));
          logLine(route.protocol, requestedModel, 200, entryLabel, failure === null ? undefined : 'upstream-failure');
        }
      }
    } catch (err) {
      if (!res.destroyed && !res.writableEnded) {
        if (res.headersSent) {
          res.end();
        } else {
          const raw = timedOut ? `upstream timed out after ${timeoutMs}ms` : `upstream response failed: ${err instanceof Error ? err.message : String(err)}`;
          const message = safeMessage(raw);
          const status = timedOut ? 504 : 502;
          sendJson(res, status, entryErrorBody(entryProtocol, 'api_error', message));
          logLine(route.protocol, requestedModel, status, entryLabel);
        }
      }
    } finally {
      cleanup();
    }
    void upstreamIsStream;
  }

  type StreamOutcome = 'ok' | 'error' | 'unconfirmed';

  async function forwardStream(
    res: ServerResponse,
    upstreamResponse: Response,
    entryProtocol: EntryProtocol,
    upstreamProtocol: EntryProtocol,
    requestedModel: string,
    signal: AbortSignal,
    redactor: Redactor,
    secrets: readonly string[],
  ): Promise<StreamOutcome> {
    if (!res.headersSent) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
    }
    // F06: every byte written downstream passes the per-request scrubber, including
    // native pass-through frames, before it leaves the gateway.
    const scrubber = new SecretStreamScrubber(secrets);
    // R3-B2: the byte scrubber cannot see a credential assembled from separate
    // SSE deltas. The content guard holds back only frames that could still
    // complete a registered credential and releases everything else in order.
    const guard = new StreamContentGuard(entryProtocol, secrets);
    let securityBlocked = false;
    let downstreamFailed = false;
    const writeDownstream = async (bytes: Buffer): Promise<void> => {
      if (res.destroyed || res.writableEnded) {
        downstreamFailed = true;
        return;
      }
      await writeChunk(res, bytes, signal);
      if (res.destroyed || res.writableEnded) downstreamFailed = true;
    };
    const emit = async (chunk: Uint8Array | string): Promise<void> => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      const scrubbed = scrubber.push(bytes);
      if (scrubber.isBlocked) {
        securityBlocked = true;
        throw new ShortCredentialSeen();
      }
      const guarded = guard.push(Buffer.from(scrubbed));
      if (guard.isBlocked) {
        securityBlocked = true;
        throw new ShortCredentialSeen();
      }
      if (guarded.byteLength > 0) await writeDownstream(guarded);
    };
    const flushSecurity = async (): Promise<void> => {
      const rest = scrubber.end();
      if (scrubber.isBlocked || guard.isBlocked) {
        securityBlocked = true;
        return;
      }
      const guarded = guard.push(Buffer.from(rest));
      if (guard.isBlocked) {
        securityBlocked = true;
        return;
      }
      const released = guard.end();
      if (guard.isBlocked) {
        securityBlocked = true;
        return;
      }
      const tail = Buffer.concat([Buffer.from(guarded), Buffer.from(released)]);
      if (tail.byteLength > 0) await writeDownstream(tail);
    };
    // R3-B3: a security stop always closes with a protocol-shaped error frame
    // that quotes nothing from the upstream. It is written directly because the
    // scrubber and the guard now discard every byte. translator.abort() is not
    // used here because it flushes buffered parser content, which may be the
    // very bytes that were held back.
    const writeSecurityError = async (): Promise<void> => {
      if (res.destroyed || res.writableEnded) return;
      const frame = nativeStreamErrorFrame(entryProtocol, SHORT_CREDENTIAL_STREAM);
      await writeChunk(res, Buffer.from(frame, 'utf8'), signal);
    };
    let outcome: StreamOutcome = 'unconfirmed';
    const body = upstreamResponse.body;
    if (body === null) {
      const translator = streamTranslatorFor(entryProtocol, upstreamProtocol, requestedModel);
      try {
        if (translator !== null) {
          const tail = translator.end();
          if (tail.length > 0) await emit(tail);
          if (!translator.isFinished && !translator.isFailed) await emit(translator.abort());
        }
        await flushSecurity();
      } catch (err) {
        outcome = 'error';
        if (securityBlocked || scrubber.isBlocked || guard.isBlocked || err instanceof ShortCredentialSeen) {
          securityBlocked = true;
          await writeSecurityError();
        }
      } finally {
        if (!res.writableEnded) res.end();
      }
      if (securityBlocked) return 'error';
      if (translator === null) return 'unconfirmed';
      return translator.isFinished ? 'ok' : translator.isFailed ? 'error' : 'unconfirmed';
    }
    const reader = body.getReader();
    const translator = streamTranslatorFor(entryProtocol, upstreamProtocol, requestedModel);
    let aborted = false;
    const onAbort = (): void => {
      aborted = true;
      void reader.cancel().catch(() => undefined);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        if (aborted || res.destroyed) break;
        const { done, value } = await reader.read();
        if (done) break;
        if (res.destroyed || aborted) break;
        if (translator !== null) {
          const out = translator.push(value);
          if (out.length > 0) await emit(out);
          if (translator.isFinished || translator.isFailed) break;
        } else {
          await emit(value);
        }
      }
      if (translator !== null && !res.destroyed) {
        const tail = translator.end();
        if (tail.length > 0) await emit(tail);
        if (!translator.isFinished && !translator.isFailed) {
          const errorTail = translator.abort();
          if (errorTail.length > 0) await emit(errorTail);
        }
      }
      await flushSecurity();
    } catch (err) {
      outcome = 'error';
      if (securityBlocked || scrubber.isBlocked || guard.isBlocked || err instanceof ShortCredentialSeen) {
        securityBlocked = true;
        await writeSecurityError();
      } else if (!res.destroyed) {
        if (translator !== null && !(translator.isFinished || translator.isFailed)) {
          const reason = redactor.text(`upstream stream failed: ${err instanceof Error ? err.message : String(err)}`);
          const tail = translator.abort(reason);
          if (tail.length > 0) await emit(tail);
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      try {
        await reader.cancel();
      } catch {
        // reader already closed
      }
      await flushSecurity().catch(() => undefined);
      if (!res.writableEnded) res.end();
    }
    if (securityBlocked || scrubber.isBlocked || guard.isBlocked) return 'error';
    if (downstreamFailed) {
      return translator !== null && translator.isFailed ? 'error' : 'unconfirmed';
    }
    if (translator !== null) {
      return translator.isFailed ? 'error' : translator.isFinished ? 'ok' : outcome;
    }
    return aborted ? 'unconfirmed' : outcome;
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : options.port;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: async () => {
      for (const controller of activeControllers) controller.abort();
      activeControllers.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export type { UpstreamError };
export { anthropicErrorTypeForStatus };
