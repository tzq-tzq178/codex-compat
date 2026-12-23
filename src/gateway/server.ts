import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { enforceHttpBoundary } from '../http-boundary.js';
import { detectAndValidate } from './detect.js';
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
  type EntryProtocol,
  type GatewayHandle,
  type GatewayOptions,
  type GatewayRoute,
  type JsonObject,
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

function upstreamHeaders(inbound: IncomingMessage, route: GatewayRoute, protocol: EntryProtocol, options: GatewayOptions): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const inboundKey =
    typeof inbound.headers['x-api-key'] === 'string'
      ? inbound.headers['x-api-key']
      : typeof inbound.headers['authorization'] === 'string'
        ? inbound.headers['authorization'].replace(/^Bearer\s+/i, '')
        : undefined;
  let key = inboundKey;
  if (route.keyEnv !== undefined) {
    const fromEnv = process.env[route.keyEnv];
    key = fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : undefined;
  }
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

async function writeChunk(res: ServerResponse, chunk: Uint8Array | string): Promise<void> {
  if (res.writableEnded || res.destroyed) return;
  if (!res.write(chunk)) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        res.off('drain', done);
        res.off('close', done);
        resolve();
      };
      res.on('drain', done);
      res.on('close', done);
    });
  }
}

export async function createGateway(options: GatewayOptions): Promise<GatewayHandle> {
  const activeControllers = new Set<AbortController>();
  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: { message: `internal gateway error: ${message}`, type: 'server_error', param: null, code: null } });
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const logLine = (protocol: string, model: string, status: number, entry: string): void => {
      options.log?.(`[gateway] ${method} ${url.pathname} entry=${entry} model=${model} upstream=${protocol} status=${status} ${Date.now() - started}ms`);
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
      const message = err instanceof TranslationError ? err.message : err instanceof Error ? err.message : 'invalid request';
      const status = 400;
      sendJson(res, status, entryErrorBody(entryProtocol, 'invalid_request_error', message));
      logLine(route.protocol, requestedModel, status, entryLabel);
      return;
    }

    const endpoint = upstreamEndpoint(route.upstreamUrl, route.protocol);
    const headers = upstreamHeaders(req, route, route.protocol, options);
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
      const message = timedOut ? `upstream timed out after ${timeoutMs}ms` : `upstream request failed: ${err instanceof Error ? err.message : String(err)}`;
      const status = timedOut ? 504 : 502;
      sendJson(res, status, entryErrorBody(entryProtocol, timedOut ? 'api_error' : 'api_error', message));
      logLine(route.protocol, requestedModel, status, entryLabel);
      return;
    }

    if (!upstreamResponse.ok) {
      const text = await upstreamResponse.text().catch(() => '');
      cleanup();
      const status = statusForUpstream(upstreamResponse.status);
      sendJson(res, status, errorForEntryProtocol(entryProtocol, status, text, `upstream returned HTTP ${upstreamResponse.status}`));
      logLine(route.protocol, requestedModel, status, entryLabel);
      return;
    }

    const upstreamIsStream = (upstreamResponse.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream') || stream;

    try {
      if (stream) {
        await forwardStream(res, upstreamResponse, entryProtocol, route.protocol, requestedModel, controller.signal);
        logLine(route.protocol, requestedModel, 200, entryLabel);
      } else {
        const rawText = await upstreamResponse.text();
        if (res.destroyed) return;
        const jsonTranslator = jsonTranslatorFor(entryProtocol, route.protocol as EntryProtocol);
        if (jsonTranslator !== null) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawText);
          } catch {
            sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', 'upstream returned a non-JSON response'));
            logLine(route.protocol, requestedModel, 502, entryLabel);
            return;
          }
          if (!isRecord(parsed)) {
            sendJson(res, 502, entryErrorBody(entryProtocol, 'api_error', 'upstream returned a non-object response'));
            logLine(route.protocol, requestedModel, 502, entryLabel);
            return;
          }
          const message = jsonTranslator(parsed, requestedModel);
          sendJson(res, 200, message);
          logLine(route.protocol, requestedModel, 200, entryLabel);
        } else {
          const contentType = upstreamResponse.headers.get('content-type') ?? 'application/json; charset=utf-8';
          if (!res.headersSent) res.writeHead(200, { 'Content-Type': contentType });
          res.end(rawText);
          logLine(route.protocol, requestedModel, 200, entryLabel);
        }
      }
    } catch (err) {
      if (!res.destroyed && !res.writableEnded) {
        if (res.headersSent) {
          res.end();
        } else {
          const message = timedOut ? `upstream timed out after ${timeoutMs}ms` : `upstream response failed: ${err instanceof Error ? err.message : String(err)}`;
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

  async function forwardStream(
    res: ServerResponse,
    upstreamResponse: Response,
    entryProtocol: EntryProtocol,
    upstreamProtocol: EntryProtocol,
    requestedModel: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!res.headersSent) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
    }
    const body = upstreamResponse.body;
    if (body === null) {
      const translator = streamTranslatorFor(entryProtocol, upstreamProtocol as EntryProtocol, requestedModel);
      if (translator !== null) {
        const tail = translator.end();
        if (tail.length > 0) await writeChunk(res, tail);
        if (!translator.isFinished && !translator.isFailed) await writeChunk(res, translator.abort());
      }
      res.end();
      return;
    }
    const reader = body.getReader();
    const translator = streamTranslatorFor(entryProtocol, upstreamProtocol as EntryProtocol, requestedModel);
    let aborted = false;
    signal.addEventListener('abort', () => {
      aborted = true;
      void reader.cancel().catch(() => undefined);
    });
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (res.destroyed || aborted) break;
        if (translator !== null) {
          const out = translator.push(value);
          if (out.length > 0) await writeChunk(res, out);
          if (translator.isFinished || translator.isFailed) break;
        } else {
          await writeChunk(res, value);
        }
      }
      if (translator !== null && !res.destroyed) {
        const tail = translator.end();
        if (tail.length > 0) await writeChunk(res, tail);
        if (!translator.isFinished && !translator.isFailed) {
          const errorTail = translator.abort();
          if (errorTail.length > 0) await writeChunk(res, errorTail);
        }
      }
    } catch (err) {
      if (translator !== null && !res.destroyed) {
        const tail = translator.isFinished || translator.isFailed ? '' : translator.abort(`upstream stream failed: ${err instanceof Error ? err.message : String(err)}`);
        if (tail.length > 0) await writeChunk(res, tail);
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // reader already closed
      }
      if (!res.writableEnded) res.end();
    }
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
