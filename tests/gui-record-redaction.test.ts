/**
 * P0-8: the run record is an export surface, and it used to hand the raw endpoint over twice —
 * in `config.baseUrl` and inside the argv line of the lifecycle log, which D02 renders. Both now
 * carry the same masked token the CLI's own report carries, so a reader can line the two up, and
 * a loopback endpoint (which names nobody) stays readable exactly as it does in the CLI.
 *
 * The cases below drive the real server over a real port, because the leak was never in a
 * function: it was in what the pages and the record published.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';

import { Redactor, readableHost } from '../src/security/redact.js';
import { buildD03View } from '../src/gui/d03-view.js';
import { renderD03Page } from '../src/gui/d03/render.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const HISTORY = mkdtempSync(join(tmpdir(), 'gui-redaction-'));
/** A key-shaped sentinel. It is not a credential; every assertion below looks for its absence. */
const TYPED_KEY = 'sk-redaction-sentinel-not-a-real-key';
/**
 * A public address that never answers. The run is expected to fail: what is under test is what the
 * record says about it, and a run that produced a record and a report is the only interesting one.
 */
const PUBLIC_HOST = '10.0.0.1:8000';
const PUBLIC_URL = `http://${PUBLIC_HOST}/v1`;
const TOKEN_RE = /(?:ip|endpoint)-[0-9a-f]{5}/;

let gui: ChildProcess;
let base = '';
let stub: Server;
let stubPort = 0;

/** The token the CLI would print for the same address: same rule, same hash, same string. */
function expectedMask(url: string, host: string): string {
  const redactor = new Redactor();
  redactor.addHost(host);
  redactor.addHost(host.split(':')[0] ?? host);
  return redactor.text(url);
}

async function post(path: string, form: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: await adminForm(base, form),
    redirect: 'manual',
  });
}

async function snapshot(runId: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}/api/run/${runId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

async function waitForTerminal(runId: string, timeoutMs = 120_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    last = await snapshot(runId);
    if (['completed', 'stopped', 'failed'].includes(String(last.state))) return last;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`run ${runId} did not finish: ${JSON.stringify(last)}`);
}

/** One real run, started the way the page starts one, and its id. */
async function startRealRun(baseUrl: string, extra: Record<string, string> = {}): Promise<string> {
  const started = await post('/run', {
    mode: 'real',
    baseUrl,
    apiKey: TYPED_KEY,
    consent: '1',
    model: 'redaction-model',
    timeoutMs: '1200',
    scenarios: 'a',
    ...extra,
  });
  expect(started.status).toBe(303);
  const location = started.headers.get('location') ?? '';
  expect(location.startsWith('/run/')).toBe(true);
  await waitForTerminal(location.replace('/run/', ''));
  return location.replace('/run/', '');
}

function recordFiles(runId: string): string[] {
  const dir = join(HISTORY, runId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((name) => join(dir, name));
}

/** Everything the execution side wrote for this run, joined: the record plus every report format. */
function recordText(runId: string): string {
  return recordFiles(runId)
    .map((file) => {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return '';
      }
    })
    .join('\n');
}

function runRecord(runId: string): { config?: { baseUrl?: string | null }; notes?: Array<{ text?: string }>; stderrTail?: string | null } {
  return JSON.parse(readFileSync(join(HISTORY, runId, 'run.json'), 'utf8')) as ReturnType<typeof runRecord>;
}

beforeAll(async () => {
  stub = createHttpServer((_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'stub refusal', type: 'invalid_request_error' } }));
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', () => resolve()));
  stubPort = (stub.address() as AddressInfo).port;

  gui = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GUI_REPORT_ROOT: HISTORY },
  });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('gui-run never printed GUI_PORT')), 90_000);
    gui.stdout?.on('data', (chunk: Buffer) => {
      const match = /GUI_PORT=(\d+)/.exec(String(chunk));
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    gui.on('exit', (code) => reject(new Error(`gui-run exited early: ${String(code)}`)));
  });
  base = `http://127.0.0.1:${port}`;
}, 120_000);

afterAll(() => {
  gui?.kill();
  stub?.close();
  rmSync(HISTORY, { recursive: true, force: true });
});

describe('the run record carries the masked address, not the raw one', { timeout: 180_000 }, () => {
  it('masks the record and the lifecycle log with the CLI’s own token', async () => {
    const runId = await startRealRun(PUBLIC_URL);
    const masked = expectedMask(PUBLIC_URL, PUBLIC_HOST);

    const text = recordText(runId);
    expect(text).not.toBe('');
    // The whole point: nothing the record or a report publishes names the endpoint.
    expect(text).not.toContain(PUBLIC_HOST);
    expect(text).not.toContain('10.0.0.1');
    // …and what it does publish is the same string the CLI report uses for that address.
    expect(text).toContain(readableHost(PUBLIC_HOST));
    expect(runRecord(runId).config?.baseUrl).toBe(masked);

    // The lifecycle log is the argv line's home, and D02 renders it: it must not carry the address.
    const notes = runRecord(runId).notes ?? [];
    expect(notes.length).toBeGreaterThan(0);
    for (const entry of notes) expect(String(entry.text ?? '')).not.toContain('10.0.0.1');
    expect(notes.map((entry) => String(entry.text ?? '')).join('\n')).toContain(readableHost(PUBLIC_HOST));

    // The key never reached the record either.
    expect(text).not.toContain(TYPED_KEY);
  });

  it('gives the same endpoint the same token on every run', async () => {
    const first = await startRealRun(PUBLIC_URL);
    const second = await startRealRun(PUBLIC_URL);

    const tokenOf = (runId: string): string => TOKEN_RE.exec(String(runRecord(runId).config?.baseUrl ?? ''))?.[0] ?? '';
    expect(tokenOf(first)).not.toBe('');
    expect(tokenOf(second)).toBe(tokenOf(first));
  });

  it('leaves a loopback endpoint readable, as the CLI does', async () => {
    const runId = await startRealRun(`http://127.0.0.1:${stubPort}/v1`);
    const record = runRecord(runId);

    // A loopback address names nobody, so masking it would only cost the reader the one address
    // they can actually act on (T7 in tests/pipeline.test.ts says the same for the CLI report).
    expect(String(record.config?.baseUrl ?? '')).toContain(`127.0.0.1:${stubPort}`);
    expect(recordText(runId)).toContain(`127.0.0.1:${stubPort}`);
  });

  it('does not hand out a Codex snippet built from a masked address', () => {
    const sample = readFileSync(new URL('../gui/d03/samples/real-callbox.report.json', import.meta.url), 'utf8');
    const view = buildD03View(sample);

    const redacted = renderD03Page(view, { codexConfig: null, codexConfigReason: 'redacted' });
    expect(redacted).toContain('脱敏');
    expect(redacted).not.toContain('无法解析成 base_url');

    const unparsable = renderD03Page(view, { codexConfig: null, codexConfigReason: 'unparsable' });
    expect(unparsable).toContain('无法解析成 base_url');
  });
});
