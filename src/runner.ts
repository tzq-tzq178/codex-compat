import type { HttpCapture, RawSnippet, SseFrame, SseParseIssue } from '../types.js';
import { Redactor } from '../security/redact.js';
import { RequestBudget, type Limits } from '../security/limits.js';
import { SseParser } from '../sse.js';

/**
 * The replay engine.
 *
 * Responsibilities, in order of importance:
 *  1. never exceed the request budget,
 *  2. never exceed the per-request timeout,
 *  3. never forward Authorization across an origin change,
 *  4. never retain more bytes than the cap,
 *  5. hand back a *redacted* capture that is safe to print or write to disk.
 *
 * It uses the platform `fetch` on purpose. The OpenAI SDK hides exactly the
 * protocol details this tool exists to measure.
 */

export interface RunRequest {
  method: 'POST';
  url: string;
  headers: Record<string, string>;
  body: unknown;
  /** Label used in errors and evidence, e.g. "scenario-b". */
  label: string;
  stream: boolean;
  /** Opt-in: keep a redacted raw snippet of request/response. */
  includeRawSnippets: boolean;
  snippetBytes: number;
}

export class RunnerError extends Error {
  constructor(
    message: string,
    readonly kind: 'budget' | 'transport' | 'timeout' | 'too-large' | 'redirect' | 'unsupported',
    readonly capture?: HttpCapture,
  ) {
    super(message);
    this.name = 'RunnerError';
  }
}

/** Response headers we are willing to surface. Everything else is dropped. */
const SAFE_RESPONSE_HEADERS = new Set([
  'content-type',
  'content-length',
  'date',
  'server',
  'retry-after',
  'x-request-id',
  'x-ratelimit-limit-requests',
  'x-ratelimit-remaining-requests',
  'x-ratelimit-reset-requests',
  'openai-processing-ms',
  'openai-version',
  'cache-control',
]);

export class Runner {
  private timeouts = 0;
  private redirectsStripped = 0;

  constructor(
    readonly budget: RequestBudget,
    readonly limits: Limits,
    private readonly redactor: Redactor,
  ) {}

  get stats(): { requests: number; timeouts: number; redirectsStripped: number } {
    return { requests: this.budget.used, timeouts: this.timeouts, redirectsStripped: this.redirectsStripped };
  }

  async post(request: RunRequest): Promise<HttpCapture> {
    if (!this.budget.tryReserve()) {
      throw new RunnerError(`request budget exhausted (${this.budget.max}) before ${request.label}`, 'budget');
    }
    return this.execute(request);
  }

  private async execute(request: RunRequest): Promise<HttpCapture> {
    const started = Date.now();
    const capture: HttpCapture = {
      url: this.redactor.url(request.url),
      method: request.method,
      status: null,
      statusText: '',
      requestBodyBytes: Buffer.byteLength(JSON.stringify(request.body), 'utf8'),
      responseBodyBytes: 0,
      contentType: null,
      responseHeaders: {},
      durationMs: 0,
      redirects: 0,
    };
    const requestBodyText = JSON.stringify(request.body);
    if (request.includeRawSnippets) {
      capture.rawRequestSnippet = this.snippet(requestBodyText, request.snippetBytes);
    }

    let currentUrl = request.url;
    let headers: Record<string, string> = { ...request.headers };
    const originAtStart = safeOrigin(currentUrl);

    for (let attempt = 0; attempt <= this.limits.maxRedirects; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.limits.timeoutMs);
      let response: Response;
      try {
        response = await fetch(currentUrl, {
          method: request.method,
          headers,
          body: requestBodyText,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (error) {
        clearTimeout(timer);
        const message = describeFetchError(error);
        if (message.kind === 'timeout') this.timeouts += 1;
        capture.durationMs = Date.now() - started;
        capture.transportError = message.text;
        throw new RunnerError(
          `${request.label}: ${message.text}`,
          message.kind === 'timeout' ? 'timeout' : 'transport',
          capture,
        );
      } finally {
        clearTimeout(timer);
      }

      // Redirect handling: we follow, but we treat an origin change as a hard
      // boundary for credentials.
      if (isRedirect(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          capture.durationMs = Date.now() - started;
          throw new RunnerError(`${request.label}: ${response.status} redirect without a Location header`, 'redirect', capture);
        }
        if (attempt === this.limits.maxRedirects) {
          capture.durationMs = Date.now() - started;
          throw new RunnerError(`${request.label}: exceeded ${this.limits.maxRedirects} redirects`, 'redirect', capture);
        }
        const nextUrl = new URL(location, currentUrl).toString();
        const nextOrigin = safeOrigin(nextUrl);
        if (nextOrigin !== originAtStart) {
          // Cross-origin: drop every credential-bearing header.
          const removed: string[] = [];
          for (const name of Object.keys(headers)) {
            if (/^(authorization|api-key|x-api-key|cookie|proxy-authorization)$/i.test(name)) {
              delete headers[name];
              removed.push(name);
            }
          }
          if (removed.length > 0) this.redirectsStripped += 1;
          capture.responseHeaders.redirectNote = `cross-origin redirect to a different host: dropped ${removed.join(', ') || 'no credential headers'}`;
        }
        capture.redirects += 1;
        currentUrl = nextUrl;
        // Drain the redirect body so the socket is not left half-read.
        await response.arrayBuffer().catch(() => undefined);
        continue;
      }

      capture.status = response.status;
      capture.statusText = response.statusText;
      capture.contentType = response.headers.get('content-type');
      capture.responseHeaders = pickSafeHeaders(response.headers);
      capture.url = this.redactor.url(currentUrl);

      const body = await this.readBody(response, request);
      capture.responseBodyBytes = body.bytes;
      capture.durationMs = Date.now() - started;

      if (body.tooLarge) {
        throw new RunnerError(
          `${request.label}: response exceeded the ${this.limits.maxResponseBytes}-byte cap`,
          'too-large',
          capture,
        );
      }

      if (request.includeRawSnippets) {
        capture.rawResponseSnippet = this.snippet(this.redactor.text(body.text), request.snippetBytes);
      }

      if (request.stream) {
        const parser = new SseParser();
        // Replay the recorded chunk boundaries through the parser so the
        // streaming path is exercised exactly like a live stream.
        for (const chunk of body.chunks) parser.push(chunk);
        parser.end();
        capture.frames = redactFrames(parser.collected, this.redactor);
        capture.parseIssues = parser.parseIssues;
      } else {
        capture.jsonBody = this.parseJsonBody(body.text);
      }
      return capture;
    }

    capture.durationMs = Date.now() - started;
    throw new RunnerError(`${request.label}: redirect loop`, 'redirect', capture);
  }

  private async readBody(
    response: Response,
    request: RunRequest,
  ): Promise<{ text: string; bytes: number; tooLarge: boolean; chunks: Uint8Array[] }> {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    const body = response.body;
    if (!body) {
      const text = await response.text();
      return { text, bytes: Buffer.byteLength(text, 'utf8'), tooLarge: false, chunks: [Buffer.from(text, 'utf8')] };
    }
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        bytes += value.byteLength;
        if (bytes > this.limits.maxResponseBytes) {
          await reader.cancel().catch(() => undefined);
          return { text: '', bytes, tooLarge: true, chunks: [] };
        }
        chunks.push(value);
      }
    } catch (error) {
      const described = describeFetchError(error);
      throw new RunnerError(`${request.label}: ${described.text}`, described.kind === 'timeout' ? 'timeout' : 'transport');
    }
    const merged = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
    return { text: merged, bytes, tooLarge: false, chunks };
  }

  private parseJsonBody(text: string): unknown {
    if (!text.trim()) return undefined;
    try {
      return this.redactor.json(JSON.parse(text));
    } catch {
      return { __unparsed: this.redactor.text(text.slice(0, 400)) };
    }
  }

  private snippet(text: string, maxBytes: number): RawSnippet {
    const truncated = this.redactor.truncate(this.redactor.text(text), maxBytes);
    return { text: truncated.text, truncated: truncated.truncated, bytes: truncated.bytes };
  }
}

function redactFrames(frames: SseFrame[], redactor: Redactor): SseFrame[] {
  return frames.map((frame) => ({
    ...frame,
    data: redactor.text(frame.data),
    raw: redactor.text(frame.raw),
  }));
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function pickSafeHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of headers.entries()) {
    if (SAFE_RESPONSE_HEADERS.has(name.toLowerCase())) out[name] = value;
  }
  return out;
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function describeFetchError(error: unknown): { kind: 'timeout' | 'transport'; text: string } {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    const causeText = cause instanceof Error ? `${cause.name}: ${cause.message}` : '';
    const combined = `${error.name}: ${error.message}${causeText ? ` (${causeText})` : ''}`;
    const isTimeout =
      error.name === 'AbortError' ||
      error.name === 'TimeoutError' ||
      /timeout|timed out/i.test(combined);
    return { kind: isTimeout ? 'timeout' : 'transport', text: isTimeout ? `timed out after the configured limit` : combined };
  }
  return { kind: 'transport', text: `unexpected fetch failure: ${String(error)}` };
}

export type { SseParseIssue };
