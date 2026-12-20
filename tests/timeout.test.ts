/**
 * Regression for the P0-1 defect (review work order T1).
 *
 * The `--timeout` timer used to be cleared the moment `fetch` resolved — that is,
 * as soon as the response *headers* arrived. A gateway that answered `200`
 * immediately and then went silent half-way through a frame therefore hung the
 * tool forever, which is precisely the failure mode this tool exists to detect: a
 * diagnostic that hangs on a stalled stream cannot report one.
 *
 * Two independent deadlines now guard a single exchange, and they are configured
 * separately on purpose:
 *   - `--timeout`      (Limits.timeoutMs)      the whole exchange, headers + body
 *   - `--idle-timeout` (Limits.idleTimeoutMs)  the gap between body chunks
 *
 * Both are asserted here against a real HTTP server that really stalls, so this
 * file also guards the *first* of those timers against ever being cleared early
 * again.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EXIT_BELOW_FLOOR, main } from '../src/cli.js';
import { Runner, RunnerError, type RunRequest } from '../src/runner.js';
import { DEFAULT_LIMITS, RequestBudget, type Limits } from '../src/security/limits.js';
import { Redactor } from '../src/security/redact.js';
import type { ReportEnvelope } from '../src/types.js';

let port = 0;
let stalling: Server;

beforeAll(async () => {
  stalling = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    // One complete frame, then half of the next one, then deliberate silence:
    // the socket stays open and `res.end()` is never called.
    response.write('event: response.created\ndata: {"type":"response.created"}\n\n');
    response.write('event: response.output_text.delta\ndata: {"type":"response.output_text.del');
  });
  await new Promise<void>((resolve) => stalling.listen(0, '127.0.0.1', resolve));
  const address = stalling.address();
  if (address === null || typeof address === 'string') throw new Error('the stalling server reported no port');
  port = address.port;
});

afterAll(async () => {
  stalling.closeAllConnections();
  await new Promise<void>((resolve) => stalling.close(() => resolve()));
});

function runnerWith(overrides: Partial<Limits>): Runner {
  return new Runner(new RequestBudget(2), { ...DEFAULT_LIMITS, ...overrides }, new Redactor());
}

function stallingRequest(): RunRequest {
  return {
    method: 'POST',
    url: `http://127.0.0.1:${port}/v1/responses`,
    headers: { 'content-type': 'application/json' },
    body: { model: 'gpt-5-codex', input: 'ping', stream: true },
    label: 'stall-test',
    stream: true,
    includeRawSnippets: false,
    snippetBytes: 256,
  };
}

async function postFailure(runner: Runner): Promise<RunnerError> {
  const caught = await runner.post(stallingRequest()).then(
    () => null,
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(RunnerError);
  return caught as RunnerError;
}

async function runCli(argv: string[]): Promise<number> {
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    return await main(argv);
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
}

describe('the two request deadlines', () => {
  it('gives up on the overall deadline even though the headers arrived at once', async () => {
    const runner = runnerWith({ timeoutMs: 500, idleTimeoutMs: 10_000, maxRequests: 1 });
    const started = Date.now();
    const error = await postFailure(runner);
    const elapsed = Date.now() - started;

    expect(error.kind).toBe('timeout');
    expect(error.message).toContain('did not finish within the 500 ms overall deadline');
    expect(elapsed).toBeLessThan(2_000);
    expect(runner.stats.timeouts).toBe(1);
    // The evidence has to survive into the capture, or the report cannot say why.
    expect(error.capture?.transportError).toContain('timeout');
  });

  it('gives up on the idle deadline when the body stops mid-frame', async () => {
    const runner = runnerWith({ timeoutMs: 10_000, idleTimeoutMs: 400, maxRequests: 1 });
    const started = Date.now();
    const error = await postFailure(runner);
    const elapsed = Date.now() - started;

    expect(error.kind).toBe('timeout');
    expect(error.message).toContain('stalled for 400 ms without data');
    expect(elapsed).toBeLessThan(2_000);
    expect(runner.stats.timeouts).toBe(1);
  });

  it('names the two causes differently, so a stall is not reported as a slow endpoint', async () => {
    const overall = await postFailure(runnerWith({ timeoutMs: 400, idleTimeoutMs: 10_000, maxRequests: 1 }));
    const idle = await postFailure(runnerWith({ timeoutMs: 10_000, idleTimeoutMs: 400, maxRequests: 1 }));
    expect(overall.message).not.toBe(idle.message);
    expect(overall.message).toContain('overall deadline');
    expect(idle.message).toContain('stalled');
  });
});

describe('check against a stalling endpoint', () => {
  it('ends in NOT-READY with timeout evidence instead of hanging', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-compat-stall-'));
    try {
      process.env.CODEX_COMPAT_LIVE_KEY = 'sentinel-not-a-real-key';
      const code = await runCli([
        'check',
        '--base-url',
        `http://127.0.0.1:${port}`,
        '--api-key-env',
        'CODEX_COMPAT_LIVE_KEY',
        '--timeout',
        '600',
        '--format',
        'json',
        '--out',
        dir,
        '--out-base',
        'stall',
        '--quiet',
      ]);

      expect(code).toBe(EXIT_BELOW_FLOOR);
      const report = JSON.parse(readFileSync(join(dir, 'stall.json'), 'utf8')) as ReportEnvelope;
      expect(report.verdict.level).toBe('NOT-READY');
      expect(report.counters.timeouts).toBeGreaterThan(0);
      const evidence = report.assertions
        .flatMap((assertion) => [assertion.actual, assertion.evidence])
        .join(' ');
      expect(evidence).toContain('timeout');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
