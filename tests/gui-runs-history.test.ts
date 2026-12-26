/**
 * The workspace list (R01) and the reconnect path.
 *
 * A run has to survive the page that started it, so these cases seed a run record on
 * disk — exactly what the execution side writes — and check what the server does with
 * it: a record past its window stays readable but offers no way back in, a record that
 * cannot be parsed is reported rather than hidden, and a record with no live process
 * cannot be polled or stopped.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';

const REPO = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
/*
 * A6, the other half: this suite seeds run records that the server lists, and it used to seed them
 * into the workspace's own `gui-reports/`. The server takes its history root from `GUI_REPORT_ROOT`
 * (`scripts/gui-run.mjs`), so the seeds go into a temporary directory of this suite's own and the
 * real `gui-reports/` is left alone — otherwise `gui-run.test.ts`, which asserts that the workspace
 * history gained nothing, sees these three ids appear while both files run in parallel.
 */
const REPORT_ROOT = mkdtempSync(join(tmpdir(), 'gui-history-'));
const PORT = 60711;
const FRESH = 'aa11freshrun';
const OLD = 'bb22oldrun';
const BROKEN = 'cc33brokenrun';
/*
 * The window the workspace list uses is measured from "now", so the seeds are measured from now
 * too. Both were pinned to calendar dates (`2026-12-20T03:00:00.000Z` / `2026-12-18T03:00:00.000Z`)
 * and the suite went red on 2026-12-22, the day the "fresh" seed aged past its 24 hours — a fixture
 * that expires is a fixture that lies, and it fails in the one way nobody is looking at.
 * Five minutes and thirty hours sit far enough inside each side of the boundary to be unambiguous.
 */
const FRESH_STARTED_AT = new Date(Date.now() - 5 * 60 * 1000).toISOString();
const OLD_STARTED_AT = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();

function seedRun(id: string, record: Record<string, unknown>, report: Record<string, unknown> | null = null): void {
  const dir = join(REPORT_ROOT, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  if (report !== null) {
    writeFileSync(join(dir, 'codex-compat-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
}

function record(id: string, startedAt: string, state = 'completed'): Record<string, unknown> {
  return {
    runId: id,
    state,
    mode: 'mock',
    startedAt,
    endedAt: startedAt,
    selection: ['pass'],
    scenarioStatus: { pass: 'done' },
    counts: { requests: 58, maxRequests: 300, timeouts: 0, skipped: 0 },
    notes: [{ at: startedAt, text: '已加入执行队列。' }],
    reportPath: join(REPORT_ROOT, id, 'codex-compat-report.json'),
    stopRequestedAt: null,
    resumedFrom: null,
    cliExitCode: 0,
    lastError: null,
  };
}

async function get(path: string, accept = 'text/html'): Promise<{ status: number; body: string }> {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, { headers: { accept } });
  return { status: response.status, body: await response.text() };
}

async function waitForServer(deadlineMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < deadlineMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/`);
      if (response.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 150));
  }
  return false;
}

let child: ReturnType<typeof spawn> | null = null;

beforeAll(async () => {
  rmSync(join(REPORT_ROOT, FRESH), { recursive: true, force: true });
  rmSync(join(REPORT_ROOT, OLD), { recursive: true, force: true });
  rmSync(join(REPORT_ROOT, BROKEN), { recursive: true, force: true });
  seedRun(FRESH, record(FRESH, FRESH_STARTED_AT), {
    verdict: { level: 'RESPONSES-COMPATIBLE' },
    counters: { requests: 58 },
  });
  seedRun(OLD, record(OLD, OLD_STARTED_AT));
  mkdirSync(join(REPORT_ROOT, BROKEN), { recursive: true });
  writeFileSync(join(REPORT_ROOT, BROKEN, 'run.json'), '{ not json', 'utf8');
  child = spawn(process.execPath, ['--import', 'tsx', 'scripts/gui-run.mjs', '--port', String(PORT)], {
    cwd: REPO,
    stdio: 'ignore',
    env: { ...process.env, GUI_REPORT_ROOT: REPORT_ROOT },
  });
  child.unref();
  const up = await waitForServer();
  if (!up) throw new Error('the local execution side did not start');
}, 40000);

afterAll(() => {
  if (child !== null) child.kill();
  for (const id of [FRESH, OLD, BROKEN]) {
    rmSync(join(REPORT_ROOT, id), { recursive: true, force: true });
  }
  rmSync(REPORT_ROOT, { recursive: true, force: true });
});

describe('the workspace list read from disk', () => {
  it('lists the records with their state, and links a fresh one', async () => {
    const { status, body } = await get('/runs');
    expect(status).toBe(200);
    expect(body).toContain(FRESH);
    expect(body).toContain('重连查看这次运行');
    expect(body).toContain('<h2>工作区</h2>');
    expect(body).toContain('本页不启动、不重跑任何检测');
  });

  it('marks a record past its window as expired and offers no way back in', async () => {
    const { body } = await get('/runs');
    expect(body).toContain('（已过期）');
    expect(body).toContain('只做留档显示，不提供重连');
    expect(body).not.toContain(`href="/run/${OLD}"`);
  });

  it('reports a record it cannot parse instead of hiding it', async () => {
    const { body } = await get('/runs');
    expect(body).toContain('1 份运行记录无法解析');
    expect(body).toContain('也不推测其状态');
  });

  it('serves the same list as JSON', async () => {
    const { status, body } = await get('/api/runs', 'application/json');
    expect(status).toBe(200);
    const parsed = JSON.parse(body);
    expect(parsed.unreadable).toBe(1);
    expect(parsed.runs.map((entry: { runId: string }) => entry.runId)).toContain(FRESH);
  });
});

describe('reconnecting to a record on disk', () => {
  it('renders the run page from the record and says it is history', async () => {
    const { status, body } = await get(`/run/${FRESH}`);
    expect(status).toBe(200);
    expect(body).toContain('磁盘上的运行记录');
    expect(body).toContain('不会再启动任何进程');
    expect(body).toContain('id="historyNote"');
  });

  it('tells the poller there is nothing live', async () => {
    const { status, body } = await get(`/api/run/${FRESH}`, 'application/json');
    expect(status).toBe(200);
    expect(JSON.parse(body).live).toBe(false);
  });

  it('still serves the report the record points at', async () => {
    const { status, body } = await get(`/report/${FRESH}`);
    expect(status).toBe(200);
    expect(body).toContain('RESPONSES-COMPATIBLE');
  });

  it('refuses to stop a run that is only a record', async () => {
    const response = await fetch(`http://127.0.0.1:${PORT}/api/run/${FRESH}/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(`http://127.0.0.1:${PORT}`, {}),
    });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('不能停止');
  });

  it('404s for a run nobody ever recorded', async () => {
    const { status } = await get('/run/dd44nosuchrun');
    expect(status).toBe(404);
  });
});

describe('the execution side writes what the list reads', () => {
  it('keeps the run record next to the report directory it uses', () => {
    const file = join(REPORT_ROOT, FRESH, 'run.json');
    expect(existsSync(file)).toBe(true);
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    expect(parsed.runId).toBe(FRESH);
  });
});
