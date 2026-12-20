/**
 * The body-read facts (work order: 0.1.7 leftover P1 + P2).
 *
 * One rule is pinned here in both shapes it can take: how many response-body
 * bytes actually arrived, and whether that read was cut short, has to survive
 * into all four channels. The redirect drain was the one path that read a body
 * and then dropped the count, so the same exchange came out as "0 bytes" when
 * it died and as a complete body when it did not — and "0 bytes" is exactly the
 * reading a legal empty response gives (P2).
 *
 * The socket-level cases drive the real `Runner` against a real server: a fact
 * about a dead read cannot be faked, and the point of these tests is that the
 * byte count and the incomplete flag both come out of the same exchange alive.
 *
 * The pre-fix readings these cases lock down were measured against a local
 * 127.0.0.1 stub before any code was touched:
 *   E02 (headers, then an immediate cut)  -> exit 1, 1 request, evidence `url (27ms)`, no bytes at all
 *   E03 (declares 500, delivers 64)       -> exit 1, 1 request, evidence `url (25ms)`, no bytes at all
 *   E05 (legal empty response)            -> exit 2, 1 request, evidence `HTTP 200 OK | ... | 0 bytes in 2ms`
 *   RD1 (302 declares 500, delivers 64)   -> exit 1, 1 request, evidence `url (27ms)`, capture bytes 0
 * Those exits are frozen as measured, and their codes come from the branches they came from: the 1
 * is a critical failure returning first (cli.ts:645) and the 2 is the restricted-run code, since every
 * case here drives `--only` and therefore sets verdict.incomplete (cli.ts:672-677). Neither branch is
 * about the body shape, and both read the same before and after the fix.
 * The work order forbids moving the verdict/exit mapping, so only the outward facts may change.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { main } from '../src/cli.js';
import type { ScenarioId } from '../src/constants.js';
import { renderHtml, renderJson, renderMarkdown, renderTerminal } from '../src/report/index.js';
import { Runner, RunnerError, type RunRequest } from '../src/runner.js';
import { runScenario, type ScenarioContext } from '../src/scenarios.js';
import { DEFAULT_LIMITS, RequestBudget } from '../src/security/limits.js';
import { Redactor } from '../src/security/redact.js';
import type { AssertionResult, FixtureScenario, ReportEnvelope } from '../src/types.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-body-facts-'));
process.env.CC_BODY_FACTS_KEY = 'sentinel-not-a-real-key';

function tracesOf(file: string): FixtureScenario[] {
  const raw = readFileSync(join(REPO_ROOT, 'fixtures', file), 'utf8');
  return (JSON.parse(raw) as { traces: FixtureScenario[] }).traces;
}

/* ------------------------------------------------------------------ */
/* Socket plumbing                                                     */
/* ------------------------------------------------------------------ */

const servers: Server[] = [];

async function listenAt(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<{ origin: string; url: string }> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('test server reported no port');
  const origin = `http://127.0.0.1:${address.port}`;
  return { origin, url: `${origin}/v1/responses` };
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (!server) continue;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function request(url: string): RunRequest {
  return {
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json', authorization: 'Bearer sk-live-0123456789abcdef' },
    body: { model: 'gpt-5-codex', input: 'hello', stream: false },
    label: 'body-facts',
    stream: false,
    includeRawSnippets: false,
    snippetBytes: 256,
  };
}

const runnerFor = (): Runner => new Runner(new RequestBudget(8), DEFAULT_LIMITS, new Redactor());

const thrown = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error);

/** A context that drives one scenario with an explicit budget, as the CLI builds it. */
function contextWith(scenarioId: ScenarioId, endpoint: string, maxRequests: number): ScenarioContext {
  const budget = new RequestBudget(maxRequests);
  return {
    runner: new Runner(budget, DEFAULT_LIMITS, new Redactor()),
    redactor: new Redactor(),
    limits: DEFAULT_LIMITS,
    model: 'gpt-5-codex',
    includeRawSnippets: false,
    endpoint,
    only: scenarioId,
    mock: false,
    requestsBefore: () => budget.used,
    captures: [],
  };
}

/* ------------------------------------------------------------------ */
/* The five endpoint shapes the work order names                        */
/* ------------------------------------------------------------------ */

/** Headers, then `bytes` bytes, then an abrupt socket death. */
function cutAfter(declaredLength: number, bytes: string): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    request.resume();
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': String(declaredLength) });
    if (bytes.length > 0) response.write(bytes);
    setTimeout(() => response.destroy(), 20);
  };
}

/** A legal, complete, empty body: nothing arrived and nothing failed. */
const emptyResponse = (request: IncomingMessage, response: ServerResponse): void => {
  request.resume();
  response.writeHead(200, { 'content-type': 'application/json', 'content-length': '0' });
  response.end('');
};

/* ------------------------------------------------------------------ */
/* Runner level — P2                                                   */
/* ------------------------------------------------------------------ */

describe('P2: the redirect drain reports the bytes a dead read carried', () => {
  it('keeps the bytes, the incomplete flag and the transport error when a drained hop dies mid-body', async () => {
    // Hop 1 answers 302 and declares 500 bytes, delivers 64, then drops the socket.
    const { origin, url } = await listenAt((request, response) => {
      request.resume();
      response.writeHead(302, { location: `${origin}/final`, 'content-length': '500' });
      response.write('z'.repeat(64));
      setTimeout(() => response.destroy(), 20);
    });
    const error = await thrown(runnerFor().post(request(url)));
    expect(error).toBeInstanceOf(RunnerError);
    const failure = error as RunnerError;
    expect(failure.kind).toBe('transport');
    const capture = failure.capture;
    expect(capture?.status).toBe(302);
    expect(capture?.redirects).toBe(1);
    // The two facts the drain path used to drop: how far the read got, and that
    // it did not finish.
    expect(capture?.responseBodyBytes).toBe(64);
    expect(capture?.responseBodyIncomplete).toBe(true);
    expect(capture?.transportError ?? '').not.toBe('');
    // The count also travels on the error itself, the way the graded path sends it.
    expect(failure.bodyBytesRead).toBe(64);
  });

  it('leaves a complete redirect drain unmarked', async () => {
    const { origin, url } = await listenAt((request, response) => {
      request.resume();
      if (request.url !== '/v1/responses') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
        return;
      }
      response.writeHead(302, { location: `${origin}/final` });
      response.end('drained in full');
    });
    const capture = await runnerFor().post(request(url));
    expect(capture.status).toBe(200);
    expect(capture.redirects).toBe(1);
    expect(capture.responseBodyIncomplete ?? false).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Scenario level — P1, the source of the evidence text                */
/* ------------------------------------------------------------------ */

describe('P1: an interrupted read and a legal empty body are told apart', () => {
  it('marks the bytes a dead read carried, and the plain zero of an empty body', async () => {
    const cut64 = await listenAt(cutAfter(500, 'y'.repeat(64)));
    const empty = await listenAt(emptyResponse);

    const cut = await runScenario('e', tracesOf('scenario-e.json'), contextWith('e', cut64.url, 8));
    const row = cut.assertions[0];
    expect(row?.evidence).toContain('64 bytes (incomplete)');
    expect(row?.responseBodyBytes).toBe(64);
    expect(row?.responseBodyIncomplete).toBe(true);

    const legal = await runScenario('e', tracesOf('scenario-e.json'), contextWith('e', empty.url, 8));
    const statusRow = legal.assertions.find((assertion) => assertion.id === 'E-BAD-REQUEST-STATUS');
    expect(statusRow?.evidence).toContain('0 bytes');
    expect(statusRow?.evidence).not.toContain('(incomplete)');
    expect(statusRow?.responseBodyBytes).toBe(0);
    expect(statusRow?.responseBodyIncomplete).toBe(false);
  });

  it('keeps the read facts out of a row that never had a capture', async () => {
    const empty = await listenAt(emptyResponse);
    const legal = await runScenario('e', tracesOf('scenario-e.json'), contextWith('e', empty.url, 8));
    // A classifier row derived without an exchange carries neither field, so a
    // consumer can read "no capture" instead of "zero bytes".
    const classifier = legal.assertions.find((assertion) => assertion.id === 'E-AUTH-ERROR-CLASS');
    expect(classifier?.responseBodyBytes).toBeUndefined();
    expect(classifier?.responseBodyIncomplete).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* CLI level — the four channels                                       */
/* ------------------------------------------------------------------ */

interface RunResult {
  code: number;
  envelope: ReportEnvelope | undefined;
  requests: number | undefined;
}

function reportIn(dir: string): ReportEnvelope {
  const candidate = readdirSync(dir)
    .map((name) => join(dir, name))
    .find((path) => path.endsWith('.json'));
  if (candidate === undefined) throw new Error(`no JSON report was written in ${dir}`);
  return JSON.parse(readFileSync(candidate, 'utf8')) as ReportEnvelope;
}

async function runCli(args: string[], dir: string): Promise<RunResult> {
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  process.exitCode = undefined;
  let code = -1;
  try {
    code = await main([
      'check',
      '--base-url',
      args[0] as string,
      '--model',
      'zen',
      '--allow-private',
      '--api-key-env',
      'CC_BODY_FACTS_KEY',
      '--only',
      args[1] as string,
      '--format',
      'json',
      '--out',
      dir,
      '--quiet',
    ]);
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
  const envelope = reportIn(dir);
  return { code, envelope, requests: envelope.counters.requests };
}

/** The four channels, rendered from the same envelope the run wrote. */
function channelsOf(envelope: ReportEnvelope): Record<string, string> {
  return {
    json: renderJson(envelope),
    markdown: renderMarkdown(envelope),
    html: renderHtml(envelope),
    terminal: renderTerminal(envelope, { color: false }),
  };
}

function rowOf(envelope: ReportEnvelope, id: string): AssertionResult {
  const row = envelope.assertions.find((assertion) => assertion.id === id);
  if (row === undefined) throw new Error(`no assertion row ${id} in this report`);
  return row;
}

describe('P1: all four channels carry the read facts', () => {
  it('shows 64 bytes (incomplete) for a partial read in every channel', async () => {
    const endpoint = await listenAt(cutAfter(500, 'y'.repeat(64)));
    const run = await runCli([`${endpoint.origin}/v1`, 'e'], join(workDir, 'p1-64'));
    // The exit and the request count are frozen at the measured pre-fix values.
    expect(run.code).toBe(1);
    expect(run.requests).toBe(1);
    const envelope = run.envelope as ReportEnvelope;
    const row = rowOf(envelope, 'E-HTTP-STATUS');
    expect(row.responseBodyBytes).toBe(64);
    expect(row.responseBodyIncomplete).toBe(true);

    const channels = channelsOf(envelope);
    expect(channels.json).toContain('"responseBodyBytes": 64');
    expect(channels.json).toContain('"responseBodyIncomplete": true');
    for (const name of ['markdown', 'html', 'terminal'] as const) {
      expect(channels[name], name).toContain('64 bytes (incomplete)');
    }
  });

  it('shows 0 bytes (incomplete) for a read that died before the first byte', async () => {
    const endpoint = await listenAt(cutAfter(500, ''));
    const run = await runCli([`${endpoint.origin}/v1`, 'e'], join(workDir, 'p1-0'));
    expect(run.code).toBe(1);
    expect(run.requests).toBe(1);
    const envelope = run.envelope as ReportEnvelope;
    const row = rowOf(envelope, 'E-HTTP-STATUS');
    expect(row.responseBodyBytes).toBe(0);
    expect(row.responseBodyIncomplete).toBe(true);

    const channels = channelsOf(envelope);
    expect(channels.json).toContain('"responseBodyBytes": 0');
    expect(channels.json).toContain('"responseBodyIncomplete": true');
    for (const name of ['markdown', 'html', 'terminal'] as const) {
      expect(channels[name], name).toContain('0 bytes (incomplete)');
    }
  });

  it('shows a plain 0 bytes and an explicit false for a legal empty response', async () => {
    const endpoint = await listenAt(emptyResponse);
    const run = await runCli([`${endpoint.origin}/v1`, 'e'], join(workDir, 'p1-empty'));
    // The 2 is the restricted-run code, not a reading of the body: this helper runs `--only e`, so
    // verdict.incomplete is set and cli.ts returns "a partial run is triage evidence" (cli.ts:672-677).
    // E02 and E03 exit 1 instead because a critical failure returns first (cli.ts:645). Measured pre-fix
    // this shape also ended at 2, so the fix did not move the code.
    expect(run.code).toBe(2);
    expect(run.requests).toBe(1);
    const envelope = run.envelope as ReportEnvelope;
    const row = rowOf(envelope, 'E-BAD-REQUEST-STATUS');
    expect(row.responseBodyBytes).toBe(0);
    expect(row.responseBodyIncomplete).toBe(false);
    expect(row.evidence).toContain('0 bytes');
    expect(row.evidence).not.toContain('(incomplete)');

    const channels = channelsOf(envelope);
    expect(channels.json).toContain('"responseBodyBytes": 0');
    // A boolean that is always emitted, so "false" is readable and not just absent.
    expect(channels.json).toContain('"responseBodyIncomplete": false');
    for (const name of ['markdown', 'html', 'terminal'] as const) {
      expect(channels[name], name).toContain('0 bytes');
      expect(channels[name], name).not.toContain('(incomplete)');
    }
  });

  it('cannot be confused with the row that carries no capture at all', async () => {
    const endpoint = await listenAt(emptyResponse);
    const envelope = (await runCli([`${endpoint.origin}/v1`, 'e'], join(workDir, 'p1-nocapture'))).envelope as ReportEnvelope;
    const json = renderJson(envelope);
    const classifier = rowOf(envelope, 'E-AUTH-ERROR-CLASS');
    expect(classifier.responseBodyBytes).toBeUndefined();
    // The row without a capture must not answer the byte question either way.
    const block = json.slice(json.indexOf('"id": "E-AUTH-ERROR-CLASS"'));
    const next = block.indexOf('"id":');
    const slice = next === -1 ? block : block.slice(0, next);
    expect(slice).not.toContain('responseBodyBytes');
    expect(slice).not.toContain('responseBodyIncomplete');
  });
});

describe('P1 + P2 meet: a redirect drain that dies mid-body', () => {
  it('reports 64 bytes (incomplete) through every channel', async () => {
    const endpoint = await listenAt((request, response) => {
      request.resume();
      response.writeHead(302, { location: `${endpoint.origin}/final`, 'content-length': '500' });
      response.write('z'.repeat(64));
      setTimeout(() => response.destroy(), 20);
    });
    const run = await runCli([`${endpoint.origin}/v1`, 'd'], join(workDir, 'rd1'));
    // Measured pre-fix with this stub: one request, exit 1.
    expect(run.code).toBe(1);
    expect(run.requests).toBe(1);
    const envelope = run.envelope as ReportEnvelope;
    const row = rowOf(envelope, 'D-HTTP-STATUS');
    expect(row.httpStatus).toBe(302);
    expect(row.responseBodyBytes).toBe(64);
    expect(row.responseBodyIncomplete).toBe(true);
    // The transport description has to travel too, so the row says why the read stopped.
    expect(row.actual).toContain('transport');

    const channels = channelsOf(envelope);
    expect(channels.json).toContain('"responseBodyIncomplete": true');
    for (const name of ['markdown', 'html', 'terminal'] as const) {
      expect(channels[name], name).toContain('64 bytes (incomplete)');
    }
  });
});
