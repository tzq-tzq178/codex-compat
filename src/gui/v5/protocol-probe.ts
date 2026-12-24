/**
 * Minimal live probes for the two non-Responses protocols shown on the v5 detect page.
 *
 * The full compatibility ladder — the five Responses scenarios and their assertion
 * detail — stays with the existing detector. These probes send exactly one
 * non-streaming text request to each protocol endpoint, so the result page can say
 * "this endpoint answers Chat Completions" or "it does not". Nothing more is claimed:
 * a probe never runs a tool loop, never streams and never grades a result.
 *
 * A probe result is data for the result model only: no key, no host, no URL is stored
 * in it (the detail is redacted and size-capped), because run records are written to
 * disk and copied into diagnostic reports.
 */
import { redactSecrets } from './result.js';

export type V5ProtocolId = 'responses' | 'chat' | 'messages';
export type V5ProtocolStatus = 'passed' | 'failed' | 'running' | 'no-result' | 'not-run';
export type ProbedProtocolId = Exclude<V5ProtocolId, 'responses'>;

export interface V5ProtocolProbe {
  status: V5ProtocolStatus;
  httpStatus: number | null;
  /** Short Chinese sentence for the result page. Never carries the key or the host. */
  detail: string;
  responseModel: string | null;
  durationMs: number | null;
}

export interface ProtocolProbeInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  /** Upper bound on bytes read from a probe response (default 256 KiB). */
  maxBodyBytes?: number;
}

export const PROBE_DETAIL_MAX = 140;
const DEFAULT_PROBE_TIMEOUT_MS = 20_000;
const DEFAULT_PROBE_MAX_BODY = 256 * 1024;
const PROTOCOL_PATH_SUFFIX: Record<ProbedProtocolId, string> = {
  chat: 'chat/completions',
  messages: 'messages',
};
const API_PATH_TAIL = /\/(responses|chat\/completions|messages)$/;

/**
 * The endpoint a probe posts to. The user's address is whatever the form accepted for
 * the Responses detector, so the same shapes are understood: a base ending in `/v1`,
 * a base with no path at all, or a full endpoint URL for any of the three protocols
 * (the API path is swapped, never appended twice).
 */
export function protocolEndpoint(baseUrl: string, protocol: ProbedProtocolId): string {
  const trimmed = baseUrl.trim().replace(/[?#].*$/, '');
  let base = trimmed.replace(/\/+$/, '');
  const suffix = PROTOCOL_PATH_SUFFIX[protocol];
  if (API_PATH_TAIL.test(base)) return base.replace(API_PATH_TAIL, `/${suffix}`);
  base = base.replace(/\/v1$/, '');
  return `${base}/v1/${suffix}`;
}

function emptyProbe(status: V5ProtocolStatus, detail: string): V5ProtocolProbe {
  return { status, httpStatus: null, detail, responseModel: null, durationMs: null };
}

async function readLimited(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (body === null) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) {
        const room = maxBytes - size;
        if (room <= 0) break;
        const slice = value.byteLength > room ? value.subarray(0, room) : value;
        chunks.push(slice);
        size += slice.byteLength;
        if (size >= maxBytes) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The upstream error line, trimmed and redacted. It is the only response text kept. */
function upstreamErrorLine(parsed: unknown, bodyText: string): string {
  let raw = '';
  if (isRecord(parsed) && isRecord(parsed.error)) {
    const error = parsed.error;
    const parts = [error.type, error.code, error.message].filter(
      (v): v is string => typeof v === 'string' && v.trim() !== '',
    );
    raw = parts.join('：');
  } else if (isRecord(parsed) && typeof parsed.message === 'string') {
    raw = parsed.message;
  }
  if (raw === '') raw = bodyText.slice(0, 200);
  const cleaned = redactSecrets(raw.replace(/\s+/g, ' ').trim());
  return cleaned.length > PROBE_DETAIL_MAX ? `${cleaned.slice(0, PROBE_DETAIL_MAX - 1)}…` : cleaned;
}

function chatReplyText(message: unknown): string {
  if (!isRecord(message)) return '';
  const content = message.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (isRecord(part) && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}

function messagesReplyText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (typeof block === 'string') return block;
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') return block.text;
      return '';
    })
    .join('')
    .trim();
}

function responseModelOf(parsed: unknown): string | null {
  return isRecord(parsed) && typeof parsed.model === 'string' && parsed.model !== '' ? parsed.model : null;
}

function probeRequest(protocol: ProbedProtocolId, input: ProtocolProbeInput): { url: string; headers: Record<string, string>; body: string } {
  const url = protocolEndpoint(input.baseUrl, protocol);
  const prompt = 'Reply with the single word: pong';
  if (protocol === 'chat') {
    return {
      url,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
      }),
    };
  }
  return {
    url,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-api-key': input.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: input.model,
      max_tokens: 16,
      messages: [{ role: 'user', content: prompt }],
    }),
  };
}

/**
 * One probe = one real request. Liveness: the error detail never leaves this function
 * with the key or an address in it, and a non-JSON or empty reply is 'no-result'
 * rather than a failure dressed as success.
 */
export async function probeProtocol(protocol: ProbedProtocolId, input: ProtocolProbeInput): Promise<V5ProtocolProbe> {
  let request: { url: string; headers: Record<string, string>; body: string };
  try {
    const parsed = new URL(input.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return emptyProbe('failed', 'API 地址需要是 http:// 或 https:// 开头。');
    }
    request = probeRequest(protocol, input);
  } catch {
    return emptyProbe('failed', 'API 地址无法解析，请检查后再试。');
  }
  if (input.model.trim() === '') {
    return emptyProbe('not-run', '没有模型名，未发送探测请求。');
  }

  const started = Date.now();
  const timeoutMs = input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const maxBodyBytes = input.maxBodyBytes ?? DEFAULT_PROBE_MAX_BODY;
  let response: Response;
  try {
    response = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    const message = error instanceof Error ? error.message : String(error);
    const detail =
      name === 'TimeoutError' || name === 'AbortError'
        ? '请求超时：到时间没有收到回复。'
        : /redirect/i.test(message)
          ? '上游返回了重定向；探测不跟随重定向，以免把密钥带到别的主机。'
          : '连接失败：网络不可达或 TLS 出错。';
    return { status: 'failed', httpStatus: null, detail, responseModel: null, durationMs: Date.now() - started };
  }

  const httpStatus = response.status;
  let bodyText = '';
  try {
    bodyText = await readLimited(response, maxBodyBytes);
  } catch {
    return {
      status: 'failed',
      httpStatus,
      detail: '读取上游回复失败：连接中断。',
      responseModel: null,
      durationMs: Date.now() - started,
    };
  }
  const durationMs = Date.now() - started;

  let parsed: unknown = null;
  let parsedOk = false;
  try {
    const trimmed = bodyText.trim();
    if (trimmed !== '') {
      parsed = JSON.parse(trimmed);
      parsedOk = true;
    }
  } catch {
    parsedOk = false;
  }

  if (httpStatus < 200 || httpStatus >= 300) {
    const line = upstreamErrorLine(parsed, bodyText);
    return {
      status: 'failed',
      httpStatus,
      detail: line === '' ? `HTTP ${String(httpStatus)}` : `HTTP ${String(httpStatus)}：${line}`,
      responseModel: null,
      durationMs,
    };
  }
  if (!parsedOk) {
    return {
      status: 'no-result',
      httpStatus,
      detail: 'HTTP 2xx，但回复不是 JSON，读不出文本结论。',
      responseModel: null,
      durationMs,
    };
  }

  const responseModel = responseModelOf(parsed);
  let reply = '';
  if (protocol === 'chat') {
    const choice = isRecord(parsed) && Array.isArray(parsed.choices) && isRecord(parsed.choices[0]) ? parsed.choices[0] : null;
    reply = chatReplyText(choice?.message);
  } else {
    reply = messagesReplyText(isRecord(parsed) ? parsed.content : null);
  }
  if (reply === '') {
    return {
      status: 'no-result',
      httpStatus,
      detail: 'HTTP 2xx，但没有返回文本回复（空内容）。',
      responseModel,
      durationMs,
    };
  }
  return {
    status: 'passed',
    httpStatus,
    detail: `HTTP ${String(httpStatus)}，收到文本回复。`,
    responseModel,
    durationMs,
  };
}

/** Both probes, concurrently. A run never waits for one protocol before starting the other. */
export async function probeProtocols(input: ProtocolProbeInput): Promise<{ chat: V5ProtocolProbe; messages: V5ProtocolProbe }> {
  const [chat, messages] = await Promise.all([probeProtocol('chat', input), probeProtocol('messages', input)]);
  return { chat, messages };
}
