/**
 * The main area of every page state, against the word list the work order forbids there:
 * page codes (`D01`…`D04`, `R01`…`R06`), `verdict.level`, assertion ids and bare
 * `PASS`/`FAIL`/`SKIP`. Those names belong to the acceptance record and the technical half of
 * a page, and the frozen matrix keeps them out of the half a person reads first.
 *
 * Exclusion method (the only one used here): before the check, everything inside a
 * `<details>…</details>` fold is dropped — that is where each page puts its technical half —
 * together with `<script>`/`<style>` bodies. Tags are then stripped, so the check reads the
 * words a visitor actually sees, not class names, ids or hrefs.
 *
 * The states are taken from the real server (not from a renderer call), because that is the
 * HTML a reviewer opens: first screen, precheck/confirm, running, result, and the error and
 * empty pages. DEMO shares the first screen — the page carries its own demo form — so it is
 * covered by the first-screen scan and asserted here by the presence of that form.
 *
 * Scope note: the archived-sample page (`/d03`) is a reference page, not one of these six states.
 * Its body is archived report payload, which quotes assertion ids and English claim text of its
 * own; censoring that would change stored evidence, so the rule is applied to page chrome — which
 * is what this file checks, and why the archived page is not fetched here.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const HISTORY = mkdtempSync(join(tmpdir(), 'gui-words-history-'));

/** Test parameters, not a real key: the page must never print it either way. */
const FAKE_KEY = 'sk-sentinel-not-a-real-key';

const FORBIDDEN: { name: string; pattern: RegExp }[] = [
  { name: 'page code D01-D04', pattern: /\bD0[1-4]\b/ },
  { name: 'page code R01-R06', pattern: /\bR0[1-6]\b/ },
  { name: 'report field verdict.level', pattern: /verdict\.level/ },
  { name: 'assertion id', pattern: /\b[A-E]-[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/ },
  { name: 'bare PASS/FAIL/SKIP', pattern: /\b(?:PASS|FAIL|SKIP)\b/ },
  { name: 'acceptance item code (P0-n)', pattern: /\bP0-\d/ },
  { name: 'scenario id (x-y-z)', pattern: /\b(?:fail|pass)-(?:no-)?[a-z]+(?:-[a-z]+)+\b/ },
];

function visibleText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    // A fold is the technical half of the page: allowed to name these things.
    .replace(/<details\b[\s\S]*?<\/details>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The scan itself: returns the offenders instead of throwing, so one report lists them all. */
function scan(label: string, html: string): string[] {
  const text = visibleText(html);
  const hits: string[] = [];
  for (const entry of FORBIDDEN) {
    const found = entry.pattern.exec(text);
    if (found !== null) {
      const at = Math.max(0, found.index - 40);
      hits.push(`${label}: ${entry.name} — “${text.slice(at, found.index + found[0].length + 40)}”`);
    }
  }
  return hits;
}

let server: ChildProcess;
let base = '';

async function post(path: string, form: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
    redirect: 'manual',
  });
}

async function get(path: string): Promise<{ status: number; html: string }> {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, html: await response.text() };
}

async function snapshot(runId: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}/api/run/${runId}`);
  return (await response.json()) as Record<string, unknown>;
}

async function waitForState(runId: string, states: string[], timeoutMs = 90_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    last = await snapshot(runId);
    if (states.includes(String(last.state))) return last;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`run ${runId} never reached ${states.join('/')}: ${JSON.stringify(last)}`);
}

beforeAll(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GUI_REPORT_ROOT: HISTORY },
  });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('gui-run never printed GUI_PORT')), 90_000);
    server.stdout?.on('data', (chunk: Buffer) => {
      const match = /GUI_PORT=(\d+)/.exec(String(chunk));
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    server.on('exit', (code) => reject(new Error(`gui-run exited early: ${String(code)}`)));
  });
  base = `http://127.0.0.1:${port}`;
}, 120_000);

afterAll(() => {
  server?.kill();
  rmSync(HISTORY, { recursive: true, force: true });
});

describe('the main area of every page state', { timeout: 180_000 }, () => {
  it('keeps page codes and raw verdict fields out of the first screen, the confirm state and the result page', async () => {
    const hits: string[] = [];

    /* 1. first screen, untouched */
    const first = await get('/');
    expect(first.status).toBe(200);
    hits.push(...scan('first screen', first.html));
    // DEMO lives on this same page as its own clearly marked form.
    expect(first.html).toContain('演示');
    expect(first.html).toMatch(/name="demoRun"|name="mode" value="mock"/);

    /* 2. precheck / confirm state (loopback needs no endpoint consent, so the form is runnable) */
    const prechecked = await post('/', {
      action: 'precheck',
      runId: 'words-precheck',
      mode: 'real',
      baseUrl: 'http://127.0.0.1:4517/v1',
      apiKey: FAKE_KEY,
      model: 'gpt-5-codex',
      consent: '1',
    });
    expect(prechecked.status).toBe(200);
    const precheckedHtml = await prechecked.text();
    hits.push(...scan('precheck/confirm', precheckedHtml));

    /* 3. running state */
    const started = await post('/run', {
      action: 'run',
      runId: 'words-running',
      mode: 'mock',
      mockScenario: 'pass',
      demoRun: '1',
    });
    expect(started.status).toBe(303);
    const runningId = String(started.headers.get('location') ?? '').replace('/run/', '');
    const running = await get(`/run/${runningId}`);
    expect(running.status).toBe(200);
    hits.push(...scan('running', running.html));

    /* 4. result page (the same mock run once it finishes) */
    await waitForState(runningId, ['completed', 'failed', 'stopped']);
    const report = await get(`/report/${runningId}`);
    expect(report.status).toBe(200);
    expect(report.html).toContain('检测结果');
    hits.push(...scan('result', report.html));

    /* 5. error page: a form that cannot start, and an unknown run */
    const blocked = await post('/run', {
      action: 'run',
      runId: 'words-blocked',
      mode: 'real',
      baseUrl: 'not-a-url',
      wantHtml: '1',
    });
    expect(blocked.status).toBe(400);
    hits.push(...scan('error (unusable config)', await blocked.text()));

    const unknown = await get('/run/words-does-not-exist');
    expect([200, 404]).toContain(unknown.status);
    hits.push(...scan('error/empty (unknown run)', unknown.html));

    /* 6. empty page: the history page with nothing in it yet */
    const empty = await get('/d04');
    if (empty.status === 200) hits.push(...scan('empty (history)', empty.html));

    expect(hits.join('\n')).toBe('');
  });
});
