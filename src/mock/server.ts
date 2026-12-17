import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { DEFAULT_MODEL, TOOL_NAME, VERSION } from '../constants.js';
import type { FixtureScenario } from '../types.js';
import { applyFailMode, configFromTrace, failModeNote, type MockConfig } from './transforms.js';

/**
 * The offline mock endpoint.
 *
 * It exists so the whole verdict pipeline can be demonstrated with no API key
 * and no network: `codex-compat check --mock pass` must reach
 * RESPONSES-COMPATIBLE from a cold start. The server therefore implements just
 * enough of the Responses surface to replay the fixtures and nothing more —
 * no auth, no model inference, no upstream calls.
 *
 * Two implementation details are load-bearing:
 *
 *  - Chunked writes. Frames are written as separate chunks with an optional
 *    delay, and scenario b's transcript contains a byte offset that lands
 *    *inside* a CJK character. If the client's SSE parser is not streaming-safe
 *    the assembled text grows a U+FFFD and B-MULTI-BYTE-UTF8 fails, which is
 *    exactly the defect this fixture is there to catch.
 *  - FIFO response queue. Ordering is the contract; a "smart" matcher that
 *    guessed which response to send would hide ordering bugs in the caller.
 */

export interface ScenarioQueue {
  scenario: string;
  label: string;
  mode: string;
  responses: MockConfig[];
  cursor: number;
}

export interface MockServerOptions {
  /** `off`, `pass`, or one of the fail modes. */
  mode: string;
  queues: ScenarioQueue[];
  /** Port 0 lets the OS pick a free port. */
  port?: number;
  host?: string;
  /** Secret used by tests to assert that nothing is echoed back. */
  canary?: string;
}

export class MockEndpoint {
  private readonly server: Server;
  private readonly requests: Array<{ path: string; scenario: string | null; mode: string; status: number; bytes: number }> = [];
  private url = '';

  private constructor(
    private readonly options: MockServerOptions,
    server: Server,
  ) {
    this.server = server;
  }

  static async start(options: MockServerOptions): Promise<MockEndpoint> {
    const instance = new MockEndpoint(
      options,
      createServer((request, response) => instance.handle(request, response)),
    );
    instance.server.on('clientError', (_error, socket) => {
      socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      instance.server.once('error', reject);
      instance.server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => resolve());
    });
    const address = instance.server.address() as AddressInfo;
    instance.url = `http://${address.address === '::' ? '127.0.0.1' : address.address}:${address.port}`;
    return instance;
  }

  get baseUrl(): string {
    return this.url;
  }

  get requestLog(): ReadonlyArray<{ path: string; scenario: string | null; mode: string; status: number; bytes: number }> {
    return this.requests;
  }

  /** Total requests served; the CLI compares this against its own counter. */
  get requestCount(): number {
    return this.requests.length;
  }

  async stop(): Promise<void> {
    if (!this.server.listening) return;
    this.server.close();
    await once(this.server, 'close').catch(() => undefined);
  }

  /** Progress without consuming anything, used by tests and by `--mock` dry runs. */
  peek(): { mode: string; queues: Array<{ scenario: string; remaining: number }> } {
    return {
      mode: this.options.mode,
      queues: this.options.queues.map((queue) => ({ scenario: queue.scenario, remaining: queue.responses.length - queue.cursor })),
    };
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const path = (request.url ?? '/').split('?')[0] ?? '/';
    const method = request.method ?? 'GET';

    if (method === 'GET' && (path === '/v1/meta' || path === '/meta')) {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(
        JSON.stringify({
          model: DEFAULT_MODEL,
          tool: TOOL_NAME,
          version: VERSION,
          mode: this.options.mode,
          note: failModeNote(this.options.mode),
          queues: this.options.queues.map((queue) => ({ scenario: queue.scenario, label: queue.label, mode: queue.mode, remaining: queue.responses.length - queue.cursor })),
        }),
      );
      return;
    }

    if (method !== 'POST' || (path !== '/v1/responses' && path !== '/responses')) {
      const status = 404;
      this.log(path, null, status, 0);
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: { message: `mock endpoint has no route for ${method} ${path}`, type: 'invalid_request_error', code: 'unknown_url' } }));
      return;
    }

    const bodyPromise = readAll(request);
    void bodyPromise.then(
      (rawBody) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          parsed = undefined;
        }
        const queue = this.selectQueue(parsed);
        if (!queue) {
          const status = 500;
          this.log(path, null, status, 0);
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
          response.end(
            JSON.stringify({
              error: {
                message: 'mock server has no more queued responses; raise --max-requests or rerun',
                type: 'mock_exhausted',
              },
            }),
          );
          return;
        }
        const config = queue.responses[queue.cursor];
        queue.cursor += 1;
        if (!config) {
          const status = 500;
          this.log(path, queue.scenario, status, 0);
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: { message: `queue for scenario ${queue.scenario} ran out`, type: 'mock_exhausted' } }));
          return;
        }
        if (this.options.canary && JSON.stringify(parsed ?? null).includes(this.options.canary)) {
          // Defensive: the CLI must never send its key to the mock either.
          this.log(path, queue.scenario, 400, 0);
          response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: { message: 'request body carried the canary secret', type: 'mock_canary_tripped' } }));
          return;
        }
        void this.writeConfig(queue, config, response, path);
      },
      (error: unknown) => {
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: { message: `failed to read request body: ${String(error)}`, type: 'mock_error' } }));
      },
    );
  }

  private selectQueue(parsed: unknown): ScenarioQueue | null {
    const body = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const hints = collectHints(body);
    for (const queue of this.options.queues) {
      if (hints.some((hint) => queue.label.includes(hint) || hint.includes(queue.label))) return queue;
    }
    return this.options.queues.find((queue) => queue.cursor < queue.responses.length) ?? null;
  }

  private async writeConfig(queue: ScenarioQueue, config: MockConfig, response: ServerResponse, path: string): Promise<void> {
    const headers: Record<string, string> = {
      'content-type': config.contentType,
      'x-mock-scenario': queue.scenario,
      'x-mock-mode': this.options.mode,
      'x-request-id': `mock-${queue.scenario}-${queue.cursor}`,
    };
    response.writeHead(config.status, headers);
    const bytes = Buffer.from(config.body, 'utf8');
    this.log(path, queue.scenario, config.status, bytes.length);
    // `splits` only exists on the ok variant: a fail response is deliberately
    // whole, so byte-splitting it would blur what the fail mode is testing.
    const splits = config.kind === 'ok' ? config.splits : [];
    if (config.splitDelayMs > 0 || splits.length > 0) {
      const parts = sliceBytes(bytes, splits);
      for (const [index, part] of parts.entries()) {
        response.write(part);
        if (config.splitDelayMs > 0 && index < parts.length - 1) {
          await sleep(config.splitDelayMs);
        }
      }
      response.end();
      return;
    }
    response.end(bytes);
  }

  private log(path: string, scenario: string | null, status: number, bytes: number): void {
    this.requests.push({ path, scenario, mode: this.options.mode, status, bytes });
  }
}

function collectHints(body: Record<string, unknown>): string[] {
  const hints: string[] = [];
  const metadata = body.metadata;
  if (typeof metadata === 'object' && metadata !== null) {
    const scenario = (metadata as Record<string, unknown>).scenario;
    if (typeof scenario === 'string') hints.push(scenario);
    const trace = (metadata as Record<string, unknown>).trace;
    if (typeof trace === 'string') hints.push(trace);
  }
  const previous = body.previous_response_id;
  if (typeof previous === 'string') hints.push('continuation');
  if (Array.isArray(body.tools) && body.tools.length > 0) hints.push('tools');
  if (body.stream === true) hints.push('stream');
  return hints;
}

/** Split a byte buffer at the requested offsets. Offsets past the end are ignored. */
export function sliceBytes(bytes: Buffer, splits: number[]): Buffer[] {
  const points = [...splits].sort((a, b) => a - b).filter((point) => point > 0 && point < bytes.length);
  if (points.length === 0) return [bytes];
  const parts: Buffer[] = [];
  let cursor = 0;
  for (const point of points) {
    parts.push(bytes.subarray(cursor, point));
    cursor = point;
  }
  parts.push(bytes.subarray(cursor));
  return parts;
}

function readAll(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build the response queues for a run.
 *
 * One queue per scenario, in the order the scenarios will be executed. Traces
 * that a failure mode targets get the injected defect; everything else stays
 * well-formed so a failing run still produces readable, non-cascading evidence.
 */
export function buildQueues(options: {
  mode: string;
  tracesByScenario: Map<string, FixtureScenario[]>;
  order: string[];
}): ScenarioQueue[] {
  const queues: ScenarioQueue[] = [];
  for (const scenario of options.order) {
    const traces = options.tracesByScenario.get(scenario);
    if (!traces || traces.length === 0) continue;
    queues.push({
      scenario,
      label: `${scenario}:${traces[0]?.name ?? scenario}`,
      mode: options.mode,
      cursor: 0,
      responses: traces.map((trace) => {
        const base = configFromTrace(trace);
        return options.mode === 'off' || options.mode === 'pass' ? base : applyFailMode(options.mode, base);
      }),
    });
  }
  return queues;
}
