/**
 * The main area of every page state, against the word list the work order forbids there:
 * page codes (`D01`…`D04`, `R01`…`R06`), `verdict.level`, assertion ids and bare
 * `PASS`/`FAIL`/`SKIP`. Those names belong to the acceptance record and the technical half of
 * a page, and the frozen matrix keeps them out of the half a person reads first.
 *
 * Exclusion method (the only one used here): before the check, everything inside a
 * `<details>…</details>` fold is dropped — that is where each page puts its technical half —
 * together with `<script>`/`<style>` bodies and the `<head>` (the tab title is chrome, and some
 * pages carry their code in it deliberately). Tags are then stripped, so the check reads the
 * words a visitor sees in the page body, not class names, ids or hrefs.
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
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';
import { renderD03Page } from '../src/gui/d03/render.js';
import { buildD03ViewFromReport } from '../src/gui/d03-view.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const HISTORY = mkdtempSync(join(tmpdir(), 'gui-words-history-'));

/** Test parameters, not a real key: the page must never print it either way. */
const FAKE_KEY = 'sk-sentinel-not-a-real-key';

const FORBIDDEN: { name: string; pattern: RegExp }[] = [
  { name: 'page code D01-D04', pattern: /\bD0[1-4]\b/ },
  { name: 'page code R01-R06', pattern: /\bR0[1-6]\b/ },
  {
    // R10: the report's namespace paths. `verdict.level` reached the main area first, and the
    // same shape (`scope.notTested`, `identity.mode`) was one release away from doing it too.
    name: 'report field path',
    pattern: /\b(?:verdict|scope|counters|identity|schema|endpoint|tool)\.[a-zA-Z][A-Za-z]*/,
  },
  {
    name: 'report json key',
    pattern: /\b(?:schemaVersion|cliLevel|cliVerified|generatedAt|protocolCeiling|evidenceCeiling)\b/,
  },
  { name: 'assertion id', pattern: /\b[A-E]-[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/ },
  { name: 'bare PASS/FAIL/SKIP', pattern: /\b(?:PASS|FAIL|SKIP)\b/ },
  { name: 'acceptance item code (P0-n)', pattern: /\bP0-\d/ },
  { name: 'scenario id (x-y-z)', pattern: /\b(?:fail|pass)-(?:no-)?[a-z]+(?:-[a-z]+)+\b/ },
];

function visibleText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    /* Chrome, not the main area: `<head>` holds the tab title, and several pages keep their code
       in the title on purpose (`项目视图 (R01) · codex-compat`). The browser probe reads body text
       for the same reason. */
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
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

/** Every match of a pattern, as a set of strings (for the payload-allowance comparison). */
function matches(pattern: RegExp, text: string): Set<string> {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  return new Set(text.match(global) ?? []);
}

/**
 * The scan for the archived-report case: a stored report may quote its own assertion ids and
 * English claim words inside the text this page displays verbatim, and rewriting stored evidence
 * is not allowed. So the rule is *no new vocabulary*: whatever the report payload already
 * contains is allowed, and anything the page adds on top of the payload is a finding.
 */
function scanAgainstPayload(label: string, html: string, raw: unknown): string[] {
  const text = visibleText(html);
  const payload = JSON.stringify(raw);
  const hits: string[] = [];
  for (const entry of FORBIDDEN) {
    const allowed = matches(entry.pattern, payload);
    const added = [...matches(entry.pattern, text)].filter((hit) => !allowed.has(hit));
    if (added.length > 0) hits.push(`${label}: ${entry.name} — ${added.slice(0, 3).join(', ')}`);
  }
  return hits;
}

let server: ChildProcess;
let base = '';

async function post(path: string, form: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: await adminForm(base, form),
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

    /* 7. the neutral pages: workspace, projects, the document editor and the export page.
       R16: the workspace page used to say 新建检测（D01） in its empty state — the internal code
       reached the main area on a page this scan never opened, so the browser probe found it first.
       The two document pages render a checked-in file verbatim, so their scan allows the file's
       own text (the export fixture names `gui-acceptance/05-R06/…` in an evidence path) while the
       page's own chrome stays under the full rule — the same split the archived-report scan uses. */
    const payloadPages: [string, string, string][] = [
      ['/r06', 'export', join(REPO, 'src/gui/r06/fixtures/export-evidence.json')],
    ];
    for (const [path, label, fixture] of payloadPages) {
      const page = await get(path);
      if (page.status !== 200) continue;
      hits.push(...scanAgainstPayload(label, page.html, JSON.parse(readFileSync(fixture, 'utf8'))));
    }
    for (const [path, label] of [['/runs', 'workspace (empty)'], ['/projects', 'projects'], ['/r04', 'document editor']] as const) {
      const page = await get(path);
      if (page.status === 200) hits.push(...scan(label, page.html));
    }

    expect(hits.join('\n')).toBe('');
  });

  /*
   * R10: the six-state scan above runs a mock run, and mock wording never printed the report
   * field paths — which is exactly how `verdict.level` and `scope.notTested` reached the main
   * area of a real report unnoticed. This second scan renders the two archived real reports
   * (real mode, real failures, a notTested list) through the same renderer the server uses, so
   * the vocabulary added on top of the payload is measured on the shape a reviewer opens.
   */
  it('adds no record vocabulary of its own on top of a real report payload', () => {
    const samplesDir = join(REPO, 'src', 'gui', 'd03', 'samples');
    const reports = readdirSync(samplesDir).filter((name) => name.endsWith('.report.json'));
    expect(reports.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const name of reports) {
      const raw: unknown = JSON.parse(readFileSync(join(samplesDir, name), 'utf8'));
      const html = renderD03Page(buildD03ViewFromReport(raw), { samples: undefined });
      hits.push(...scanAgainstPayload(name, html, raw));
    }
    expect(hits.join('\n')).toBe('');
  });

  const archivedRaw = (): unknown =>
    JSON.parse(readFileSync(join(REPO, 'gui', 'd03', 'samples', 'example-fail-no-tools.report.json'), 'utf8'));

  /** The same archived protocol report with every failed row answering 402: the operational page. */
  const refusedRaw = (): unknown => {
    const copy = JSON.parse(JSON.stringify(archivedRaw())) as { assertions?: Array<Record<string, unknown>> };
    for (const row of copy.assertions ?? []) {
      if (row.status === 'fail') row.httpStatus = '402';
    }
    return copy;
  };

  /*
   * §五.1 of the frozen round: the scan has to cover the two pages a real run actually leaves —
   * an operational refusal (a gateway answering 402 to every scenario) and a protocol failure —
   * not only the mock run the six-state scan above starts. Both are rendered through the server's
   * own renderer, and the payload allowance still comes from the report that produced the page:
   * the report may quote its own assertion ids, the page may not add them.
   */
  it('sees the same frozen words on the real 402 page and the protocol-failure page', () => {
    const refused = refusedRaw();
    const refusedHtml = renderD03Page(buildD03ViewFromReport(refused), { samples: undefined });
    const hits = [
      ...scanAgainstPayload('protocol failure', renderD03Page(buildD03ViewFromReport(archivedRaw()), { samples: undefined }), archivedRaw()),
      ...scanAgainstPayload('operational 402', refusedHtml, refused),
    ];
    // The two pages must not read as the same story either (R12-3's first channel).
    expect(refusedHtml).toMatch(/class="panel conclusion operational tone-warn"/);
    expect(hits.join('\n')).toBe('');
  });

  it('reads a 402 failure card as an account step and keeps the report’s own remedy in the fold', () => {
    const html = renderD03Page(buildD03ViewFromReport(refusedRaw()), { samples: undefined });
    const visible = visibleText(html);
    // R10-2: the part a reader acts on names the account, never a base path.
    expect(visible).toContain('先充值或换一个有余额的账号');
    expect(visible).not.toContain('does not expose the Responses route');
    expect(visible).not.toContain('/v1/responses route');
    // The report's own remedy is not deleted — it moves into the fold, beside the assertion id.
    expect(html).toContain('处置条目');

    // 反向: a protocol failure keeps its own remedy and never gets the account step.
    const protocolHtml = renderD03Page(buildD03ViewFromReport(archivedRaw()), { samples: undefined });
    expect(visibleText(protocolHtml)).toContain('不能用');
    expect(visibleText(protocolHtml)).not.toContain('先充值或换一个有余额的账号');
  });
});
