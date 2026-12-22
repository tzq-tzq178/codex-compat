import type { HttpCapture, RawSnippet, SseFrame, SseParseIssue } from './types.js';
import { Redactor } from './security/redact.js';
import { RequestBudget, type Limits } from './security/limits.js';
import { SseParser } from './sse.js';
import { enforceHttpBoundary } from './http-boundary.js';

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

/** How wide one summary line of a response body may be. */
const BODY_SUMMARY_LIMIT = 200;

/**
 * The first non-empty line of an already-redacted body, or undefined when the body carried no
 * text at all.
 *
 * §2.5 of the second segment: this line is kept on every capture, so a report can say what the
 * gateway answered without the reader opting into `--include-raw-snippets`.
 */
function bodySummaryLine(redacted: string): string | undefined {
  const line = redacted
    .split(/\r?\n/)
    .find((part) => part.trim() !== '')
    ?.trim();
  if (line === undefined || line === '') return undefined;
  return line.length > BODY_SUMMARY_LIMIT ? `${line.slice(0, BODY_SUMMARY_LIMIT - 1)}…` : line;
}

export class RunnerError extends Error {  constructor(
    message: string,
    readonly kind: 'budget' | 'transport' | 'timeout' | 'too-large' | 'redirect' | 'unsupported',
    readonly capture?: HttpCapture,
    /**
     * How many response-body bytes had arrived when the read failed (B1).
     *
     * Without it the capture kept the 0 it was born with, so a stream that died
     * mid-body was reported as a body that never carried any bytes at all.
     */
    readonly bodyBytesRead?: number,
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
    /**
     * Re-checks one redirect hop, after the URL policy has been applied to it.
     * Returns the hop's class for the record, or throws to refuse the hop.
     */
    private readonly guardRedirect?: (url: string, hop: number) => string,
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
    // The HTTP boundary: every request body passes through it once, here,
    // before the bytes are counted or sent. `store` is forced to `false` and a
    // non-null `previous_response_id` is removed — HTTP continuation is a full
    // input replay, never a reference to server-side state.
    const boundary = enforceHttpBoundary(request.body);
    const requestBodyText = JSON.stringify(boundary.body);
    const capture: HttpCapture = {
      url: this.redactor.url(request.url),
      method: request.method,
      status: null,
      statusText: '',
      requestBodyBytes: Buffer.byteLength(requestBodyText, 'utf8'),
      responseBodyBytes: 0,
      contentType: null,
      responseHeaders: {},
      durationMs: 0,
      redirects: 0,
    };
    if (request.includeRawSnippets) {
      // Redacted at the source, not only on the way out: a request built from a
      // fixture carries fixture text today, and this is the one place where the
      // bytes actually left the process.
      capture.rawRequestSnippet = this.snippet(this.redactor.text(requestBodyText), request.snippetBytes);
    }

    let currentUrl = request.url;
    const headers: Record<string, string> = { ...request.headers };
    const originAtStart = safeOrigin(currentUrl);

    for (let attempt = 0; attempt <= this.limits.maxRedirects; attempt += 1) {
      // Two independent deadlines guard one attempt, and neither is cleared when
      // the response headers land: an endpoint that answers instantly and then
      // goes silent mid-body is precisely the failure this tool exists to catch,
      // so the body phase stays covered and the evidence can say *which* deadline
      // fired. They are separate knobs (--timeout / --idle-timeout) because "too
      // slow overall" and "stopped sending data" are different diagnoses.
      /*
       * P1-3: the timeout is a budget for the whole exchange, not one per hop. A
       * chain of redirects used to reset the clock on every attempt, so N hops
       * bought N × --timeout and the deadline the report advertises was not the
       * one that applied. What each hop may spend is what is left of the budget.
       */
      const elapsedBeforeHop = Date.now() - started;
      const remaining = this.limits.timeoutMs - elapsedBeforeHop;
      if (remaining <= 0) {
        capture.durationMs = elapsedBeforeHop;
        capture.transportError = deadlineText('overall', this.limits);
        this.timeouts += 1;
        throw new RunnerError(`${request.label}: ${capture.transportError}`, 'timeout', capture);
      }
      const deadline = new AttemptDeadline(remaining, this.limits.idleTimeoutMs);
      let response: Response;
      try {
        deadline.armOverall();
        response = await fetch(currentUrl, {
          method: request.method,
          headers,
          body: requestBodyText,
          redirect: 'manual',
          signal: deadline.signal,
        });
      } catch (error) {
        const described = describeFetchError(error);
        const tripped = deadline.trippedBy;
        const timedOut = tripped !== null || described.kind === 'timeout';
        if (timedOut) this.timeouts += 1;
        deadline.disarm();
        const text = tripped ? deadlineText(tripped, this.limits) : described.text;
        capture.durationMs = Date.now() - started;
        capture.transportError = text;
        /*
         * P1: the exchange is over and no complete body was read. The zero-byte
         * cut (a response that declares a length, delivers nothing, then drops
         * the socket) ends here rather than in the reader, so the mark has to be
         * set here too — otherwise that row showed the same `0 bytes` a legal
         * empty body shows. `httpStatus` stays absent, which is what keeps "no
         * response arrived" a separate fact from "a response arrived empty".
         */
        capture.responseBodyIncomplete = true;
        throw new RunnerError(`${request.label}: ${text}`, timedOut ? 'timeout' : 'transport', capture);
      }

      /*
       * The hop's own status is recorded before anything below can throw: a
       * redirect that is refused, or that runs into the hop budget, is still a
       * response that arrived, and P1-3 wants the 3xx to survive into the
       * evidence instead of being reported as "no response".
       */
      capture.status = response.status;
      capture.statusText = response.statusText;
      capture.contentType = response.headers.get('content-type');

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
        const hop = capture.redirects + 1;
        // A redirect is a fresh decision: `Location` is chosen by the endpoint,
        // not by the operator, so the policy runs again for every hop. A public
        // host is free to answer `302 http://169.254.169.254/…`.
        let hopNote = '';
        if (this.guardRedirect) {
          try {
            hopNote = `hop ${hop} classified ${this.guardRedirect(nextUrl, hop)}`;
          } catch (error) {
            capture.durationMs = Date.now() - started;
            throw new RunnerError(
              `${request.label}: refused redirect hop ${hop}: ${error instanceof Error ? error.message : String(error)}`,
              'unsupported',
              capture,
            );
          }
        }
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
        } else {
          capture.responseHeaders.redirectNote = '';
        }
        if (hopNote) {
          capture.responseHeaders.redirectNote = capture.responseHeaders.redirectNote
            ? `${capture.responseHeaders.redirectNote}; ${hopNote}`
            : hopNote;
        }
        capture.redirects += 1;
        /*
         * P1-3: the hop is recorded as data, not only as a count. Which address
         * the chain walked to, and whether that hop crossed an origin boundary,
         * is what makes a refused or over-budget chain diagnosable afterwards.
         */
        capture.redirectHistory = [
          ...(capture.redirectHistory ?? []),
          { status: response.status, location: this.redactor.url(nextUrl), crossOrigin: nextOrigin !== originAtStart },
        ];
        currentUrl = nextUrl;
        /*
         * Drain the redirect body so the socket is not left half-read — through
         * the same reader as a graded body, so the byte cap and both deadlines
         * apply here as well: a redirect that stalls, or answers with a
         * gigabyte, must not be a hole in the limits this run advertises. A
         * drain failure is a real failure now; swallowing it hid the timeout
         * (P1-3).
         */
        deadline.armIdle();
        try {
          const drained = await this.readBody(response, request, deadline);
          if (drained.tooLarge) {
            capture.durationMs = Date.now() - started;
            throw new RunnerError(
              `${request.label}: the redirect body exceeded the ${this.limits.maxResponseBytes}-byte cap`,
              'too-large',
              capture,
            );
          }
        } catch (error) {
          capture.durationMs = Date.now() - started;
          throw absorbFailedBodyRead(capture, error, request.label);
        } finally {
          deadline.disarm();
        }
        continue;
      }

      // The redirect notes were written while the chain was being followed, and
      // the allow-listed headers of the *final* response would otherwise wipe
      // them — leaving the one record of where the chain went unreadable.
      const redirectNote = capture.responseHeaders.redirectNote;
      capture.responseHeaders = pickSafeHeaders(response.headers);
      if (redirectNote !== undefined) capture.responseHeaders.redirectNote = redirectNote;
      capture.url = this.redactor.url(currentUrl);

      try {
        const body = await this.readBody(response, request, deadline);
        capture.responseBodyBytes = body.bytes;
        capture.durationMs = Date.now() - started;

        if (body.tooLarge) {
          throw new RunnerError(
            `${request.label}: response exceeded the ${this.limits.maxResponseBytes}-byte cap`,
            'too-large',
            capture,
          );
        }

        /*
         * §2.5: one redacted line of the body is kept for every capture — the report summarises
         * what the gateway said by default, while `--include-raw-snippets` stays the opt-in
         * extra it always was.
         */
        capture.bodySummary = bodySummaryLine(this.redactor.text(body.text));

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
      } catch (error) {
        // A failure raised while the body was being read has to carry the
        // capture, or the timeout/stall that caused it never reaches the report.
        capture.durationMs = Date.now() - started;
        throw absorbFailedBodyRead(capture, error, request.label);
      } finally {
        deadline.disarm();
      }
    }

    capture.durationMs = Date.now() - started;
    throw new RunnerError(`${request.label}: redirect loop`, 'redirect', capture);
  }

  private async readBody(
    response: Response,
    request: RunRequest,
    deadline: AttemptDeadline,
  ): Promise<{ text: string; bytes: number; tooLarge: boolean; chunks: Uint8Array[] }> {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    const body = response.body;
    if (!body) {
      deadline.armIdle();
      try {
        const text = await response.text();
        return { text, bytes: Buffer.byteLength(text, 'utf8'), tooLarge: false, chunks: [Buffer.from(text, 'utf8')] };
      } catch (error) {
        /*
         * P0-2: the two read paths wrap their failures identically. This branch
         * used to let a plain Error escape, so a timeout here arrived downstream
         * as "unexpected failure" with no capture and no kind — the endpoint was
         * blamed for the checker's own omission.
         */
        const described = describeFetchError(error);
        const tripped = deadline.trippedBy;
        const timedOut = tripped !== null || described.kind === 'timeout';
        if (timedOut) this.timeouts += 1;
        const text = tripped ? deadlineText(tripped, this.limits) : described.text;
        throw new RunnerError(`${request.label}: ${text}`, timedOut ? 'timeout' : 'transport');
      } finally {
        deadline.clearIdle();
      }
    }
    const reader = body.getReader();
    try {
      for (;;) {
        // Arm the idle deadline *before* waiting for the next chunk: if nothing
        // arrives, this timer is what explains the hang, and the resulting
        // evidence names a stall rather than a generally slow endpoint.
        deadline.armIdle();
        const { done, value } = await reader.read();
        deadline.clearIdle();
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
      const tripped = deadline.trippedBy;
      const timedOut = tripped !== null || described.kind === 'timeout';
      if (timedOut) this.timeouts += 1;
      const text = tripped ? deadlineText(tripped, this.limits) : described.text;
      // B1: the bytes counted so far travel with the failure. A partial body is
      // evidence about how far the exchange got, and dropping the count here is
      // what made a mid-stream reset read as "0 bytes".
      throw new RunnerError(`${request.label}: ${text}`, timedOut ? 'timeout' : 'transport', undefined, bytes);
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

/**
 * P2: what a body read leaves on the capture when it dies in the middle.
 *
 * Two readers reach this state — the graded body and the redirect drain — and
 * both have to record the same things about a read that did not finish: the
 * bytes that did arrive, that the read was short, the transport cause, and the
 * count on the error itself. Written twice, the drain's copy drifted and lost
 * the byte count, so a hop that answered 64 bytes and then dropped the
 * connection reported `0 bytes` — the same reading a complete empty response
 * produces. One function serves both now.
 *
 * A failure before the first byte marks the read short as well, so an
 * interrupted read is never mistaken for a complete empty body, and `0 bytes`
 * on a row always means one of the two rather than "nobody looked".
 */
function absorbFailedBodyRead(capture: HttpCapture, error: unknown, label: string): RunnerError {
  if (error instanceof RunnerError) {
    /*
     * The cause that stopped the exchange travels with the capture; without it a
     * stall reads as a plain failure and the verdict has to guess from wording.
     */
    if ((error.kind === 'transport' || error.kind === 'timeout') && capture.transportError === undefined) {
      capture.transportError = stripLabel(error.message, label);
    }
    if (error.bodyBytesRead !== undefined) capture.responseBodyBytes = error.bodyBytesRead;
    capture.responseBodyIncomplete = true;
    return error.capture === undefined ? new RunnerError(error.message, error.kind, capture, error.bodyBytesRead) : error;
  }
  /*
   * P0-2: anything else raised while the body was being read is still an
   * execution failure. Letting it escape bare cost the run its capture and
   * turned a real timeout into "unexpected failure", which the verdict then had
   * to guess about from text.
   */
  capture.responseBodyIncomplete = true;
  const described = describeFetchError(error);
  return new RunnerError(`${label}: ${described.text}`, described.kind, capture);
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

/**
 * One attempt's two deadlines.
 *
 * `overallMs` caps the whole exchange — connect, response headers, body, and any
 * redirect drain. `idleMs` caps the gap between two arrivals of body data.
 * Neither is cleared when the response headers land; clearing the timer there was
 * exactly the P0 defect that let a server which answers and then stalls hang the
 * tool forever. The first deadline to fire wins, so the evidence can name the
 * real cause instead of guessing.
 */
class AttemptDeadline {
  private readonly controller = new AbortController();
  private overall: NodeJS.Timeout | undefined;
  private idle: NodeJS.Timeout | undefined;
  trippedBy: 'overall' | 'idle' | null = null;

  constructor(
    private readonly overallMs: number,
    private readonly idleMs: number,
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  armOverall(): void {
    this.overall = setTimeout(() => this.trip('overall'), this.overallMs);
    this.overall.unref();
  }

  armIdle(): void {
    this.clearIdle();
    this.idle = setTimeout(() => this.trip('idle'), this.idleMs);
    this.idle.unref();
  }

  clearIdle(): void {
    if (this.idle) {
      clearTimeout(this.idle);
      this.idle = undefined;
    }
  }

  disarm(): void {
    this.clearIdle();
    if (this.overall) {
      clearTimeout(this.overall);
      this.overall = undefined;
    }
  }

  private trip(which: 'overall' | 'idle'): void {
    this.trippedBy ??= which;
    this.controller.abort();
  }
}

function deadlineText(which: 'overall' | 'idle', limits: Limits): string {
  return which === 'overall'
    ? `timeout: the exchange did not finish within the ${limits.timeoutMs} ms overall deadline`
    : `timeout: the response body stalled for ${limits.idleTimeoutMs} ms without data`;
}

/** Strip the `label: ` prefix a Runner message carries, for use as evidence. */
function stripLabel(message: string, label: string): string {
  const prefix = `${label}: `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

export type { SseParseIssue };
