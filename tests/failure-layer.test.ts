/**
 * DB-005 / the result model (0.2): a failure that never reached HTTP must not attract a
 * routing hint, and where the run stopped must be readable in every channel.
 *
 * The old behaviour was not wrong about the facts, it was wrong about the advice: a run against
 * a closed port printed `[verified]` recommendations to re-mount the Responses route, which is a
 * confident answer to a question the run never asked. These cases pin both halves of the fix —
 * the connection-layer hints replace the routing hints when nothing answered, and the layer a run
 * stopped on travels as a field a consumer can route on (JSON) and as one word in the rendered
 * channels (terminal, markdown, HTML).
 *
 * The stubs are three: a port with no listener (the connection never completes), a listener that
 * accepts and never answers (the deadline expires), and a listener that answers 404 (HTTP was
 * reached, so the routing advice is correct and must stay).
 */
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { allFixes, connectionAdvice, connectionFixIndex, fixLayer } from '../src/fixes.js';
import { failureLayer, httpFacts } from '../src/verdict.js';
import { renderHtml } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { renderTerminal } from '../src/report/terminal.js';
import type { AssertionResult, ReportEnvelope } from '../src/types.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-layer-'));
const servers: Server[] = [];
afterAll(() => {
  for (const server of servers) server.close();
  rmSync(workDir, { recursive: true, force: true });
});

/** A failing row, built from the only two fields `httpFacts` reads. */
function failing(id: string, fields: { failureKind?: string; httpStatus?: number }): AssertionResult {
  return { id, status: 'fail', ...fields } as unknown as AssertionResult;
}

describe('DB-005: the layer is read from the facts', () => {
  it('calls a run with no failure at all "none", not "connection"', () => {
    expect(failureLayer([])).toBe('none');
  });

  it('groups transport, timeout and no-response under the connection layer', () => {
    for (const row of [failing('A-HTTP-STATUS', { failureKind: 'transport' }), failing('A-HTTP-STATUS', { failureKind: 'timeout' }), failing('A-HTTP-STATUS', {})]) {
      expect(failureLayer(httpFacts([row])), row.failureKind ?? 'no kind').toBe('connection');
    }
  });

  it('grades a run that reached HTTP as protocol, even when one exchange did not connect', () => {
    const mixed = httpFacts([failing('A-HTTP-STATUS', { failureKind: 'transport' }), failing('E-BAD-REQUEST-STATUS', { httpStatus: 503 })]);
    expect(failureLayer(mixed)).toBe('protocol');
  });

  it('offers the connection hint that matches the fact, and nothing for a protocol fact', () => {
    expect(connectionAdvice(httpFacts([failing('A-HTTP-STATUS', { failureKind: 'transport' })])).map((fix) => fix.id)).toEqual([
      'F-CONNECTION-REFUSED',
    ]);
    expect(connectionAdvice(httpFacts([failing('A-HTTP-STATUS', { failureKind: 'timeout' })])).map((fix) => fix.id)).toEqual([
      'F-CONNECTION-DEADLINE',
    ]);
    expect(connectionAdvice(httpFacts([failing('A-HTTP-STATUS', {})])).map((fix) => fix.id)).toEqual(['F-CONNECTION-NO-ANSWER']);
    expect(connectionAdvice(httpFacts([failing('A-HTTP-STATUS', { httpStatus: 404 })])).map((fix) => fix.id)).toEqual([]);
  });

  it('keeps the connection library out of the id-triggered library', () => {
    expect(connectionFixIndex()).toHaveLength(3);
    // Nothing in CHECK_REGISTRY can point at a fact-triggered entry, and the id-triggered library
    // promises every entry there is reachable from a registry id (tests/registry.test.ts) — so the
    // two libraries must not mix. A protocol hint also reads as `protocol` without saying so.
    for (const fix of allFixes()) expect(`${fix.id}:${fixLayer(fix)}`).not.toContain('F-CONNECTION');
    expect(fixLayer(allFixes()[0]!)).toBe('protocol');
  });
});

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): Promise<CliResult> {
  /*
   * The stubs live in this process, so the child has to run asynchronously:
   * `spawnSync` would block the event loop that serves them.
   */
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'cli.ts'), ...args], {
      cwd: REPO,
      env: { ...process.env, CODEX_COMPAT_LAYER_KEY: 'sentinel-not-a-real-key' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

/** A port nothing is listening on: bind, read the number, release it. */
function closedPort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

function report(dir: string): ReportEnvelope {
  const candidate = readdirSync(dir)
    .map((name) => join(dir, name))
    .find((path) => path.endsWith('.json'));
  if (candidate === undefined) throw new Error(`no JSON report was written in ${dir}`);
  return JSON.parse(readFileSync(candidate, 'utf8')) as ReportEnvelope;
}

const FAST = ['--timeout', '2000', '--idle-timeout', '2000', '--max-requests', '12', '--allow-private', '--api-key-env', 'CODEX_COMPAT_LAYER_KEY', '--only', 'a'];

describe('DB-005: a run that never reached HTTP gets connection advice', () => {
  it('replaces the routing hints with the connection hint, and says so in both channels', async () => {
    const port = await closedPort();
    const dir = join(workDir, 'refused');
    const live = await runCli(['check', '--base-url', `http://127.0.0.1:${port}/v1`, '--model', 'zen', '--format', 'terminal,json', '--out', dir, ...FAST]);
    const combined = `${live.stdout}${live.stderr}`;
    const parsed = report(dir);

    expect(parsed.verdict.failureLayer).toBe('connection');
    expect(parsed.fixes.map((fix) => fix.id)).toContain('F-CONNECTION-REFUSED');
    // The whole point: no routing advice for a port that refused the connection.
    expect(parsed.fixes.map((fix) => fix.id)).not.toContain('F-V1-RESPONSES-ROUTE');
    expect(parsed.fixes.map((fix) => fix.id)).not.toContain('F-ENDPOINT-BASE-URL');
    for (const fix of parsed.fixes) expect(fix.layer).toBe('connection');
    expect(combined).toContain('F-CONNECTION-REFUSED');
    expect(combined).not.toContain('F-V1-RESPONSES-ROUTE');
    expect(combined).toContain('failure layer connection');
    expect(combined).toContain('connection layer: how to reach the endpoint');
  });

  it('treats an endpoint that accepts and never answers as the connection layer too', async () => {
    const port = await listen((request) => {
      // Read the body, then say nothing: the deadline is the only thing that ends this exchange.
      request.on('data', () => {});
    });
    const dir = join(workDir, 'silent');
    const live = await runCli(['check', '--base-url', `http://127.0.0.1:${port}/v1`, '--model', 'zen', '--format', 'json', '--out', dir, ...FAST]);
    const parsed = report(dir);

    // No HTTP response arrived: no row may carry a status, whatever the runner called the stop.
    for (const row of parsed.assertions.filter((assertion) => assertion.status === 'fail')) {
      expect(row.httpStatus, `${row.id} carried a status`).toBeUndefined();
    }
    expect(parsed.verdict.failureLayer).toBe('connection');
    expect(parsed.fixes.map((fix) => fix.id)).not.toContain('F-V1-RESPONSES-ROUTE');
    for (const fix of parsed.fixes) expect(fix.layer).toBe('connection');
    expect(live.code).toBe(1);
  });
});

describe('the layer is visible in all four channels', () => {
  it('marks a 404 as a protocol result and keeps the routing advice', async () => {
    const port = await listen((_request, response) => {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'no such route', type: 'invalid_request_error' } }));
    });
    const dir = join(workDir, 'route404');
    await runCli(['check', '--base-url', `http://127.0.0.1:${port}/v1`, '--model', 'zen', '--format', 'terminal,md,html,json', '--out', dir, ...FAST]);
    const parsed = report(dir);

    expect(parsed.verdict.failureLayer).toBe('protocol');
    expect(parsed.fixes.map((fix) => fix.id)).toContain('F-V1-RESPONSES-ROUTE');
    expect(parsed.fixes.every((fix) => fix.layer === 'protocol')).toBe(true);
    expect(connectionAdvice(httpFacts(parsed.assertions)).map((fix) => fix.id)).toEqual([]);

    const channels = readdirSync(dir).map((name) => readFileSync(join(dir, name), 'utf8'));
    const marked = channels.filter((text) => text.includes('layer: protocol') || text.includes('Layer: protocol'));
    expect(marked.length, `no channel marked the protocol layer: ${readdirSync(dir).join(', ')}`).toBeGreaterThan(0);
  });

  it('renders the layer it reads, and the library default is protocol', () => {
    const envelope = report(join(workDir, 'route404'));
    expect(renderTerminal(envelope)).toContain('layer: protocol');
    expect(renderMarkdown(envelope)).toContain('Layer: protocol');
    expect(renderHtml(envelope)).toContain('layer: protocol');
    expect(fixLayer({ id: 'F-ANYTHING', title: 't', action: 'a', confidence: 'likely', appliesTo: [], triggeredBy: [] })).toBe('protocol');
  });
});

describe('the result model stays readable for older reports', () => {
  it('renders a report written before the layer fields existed', () => {
    // A report from an earlier build has neither `verdict.failureLayer` nor `fixes[].layer`. Both fields are
    // additions, so a consumer holding an old report keeps working: what is there decides the layer, and a
    // missing field reads as `protocol` — the layer the library had before this round — instead of as a hole.
    const envelope = report(join(workDir, 'route404'));
    const older = JSON.parse(JSON.stringify(envelope)) as ReportEnvelope & {
      verdict: { failureLayer?: string };
      fixes: Array<{ layer?: string }>;
    };
    delete older.verdict.failureLayer;
    for (const fix of older.fixes) delete fix.layer;

    expect(renderTerminal(older)).toContain('layer: protocol');
    expect(renderMarkdown(older)).toContain('Layer: protocol');
    expect(renderHtml(older)).toContain('layer: protocol');
    for (const fix of older.fixes) expect(fixLayer(fix)).toBe('protocol');
  });

  it('renders the committed samples, whatever build wrote them', () => {
    const root = join(REPO, 'examples', 'verdicts');
    const dirs = readdirSync(root);
    expect(dirs.length).toBeGreaterThan(0);
    for (const name of dirs) {
      const raw = JSON.parse(readFileSync(join(root, name, 'report.json'), 'utf8')) as ReportEnvelope;
      expect(raw.assertions.length).toBeGreaterThan(0);
      expect(() => renderTerminal(raw)).not.toThrow();
      expect(() => renderMarkdown(raw)).not.toThrow();
      expect(() => renderHtml(raw)).not.toThrow();
      for (const fix of raw.fixes) expect(['protocol', 'connection']).toContain(fixLayer(fix));
    }
  });
});
