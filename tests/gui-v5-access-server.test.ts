/**
 * 0.7.1 DEF-1 / DEF-2 on a real HTTP port.
 *
 * DEF-1: a probe row that says 检测中 must mean a probe is actually still running. A record read
 * from disk has no process behind it, so a row left "running" is closed as failed, the page stops
 * waiting, and the conclusion names an outcome. A live probe still in flight keeps the page
 * polling (the renderer half is covered in gui-v5-access.test.ts).
 *
 * DEF-2: a run on a manually typed model hands back its Codex config snippet — the same model the
 * run and the probes used, not the empty select value.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const ROOT = mkdtempSync(join(tmpdir(), 'gui-v5-access-server-'));
const PASS_REPORT = JSON.parse(readFileSync(join(REPO, 'examples/verdicts/pass/report.json'), 'utf8')) as Record<string, unknown>;
const FAIL_REPORT = JSON.parse(readFileSync(join(REPO, 'examples/verdicts/fail-no-tools/report.json'), 'utf8')) as Record<string, unknown>;

let gui: ChildProcess;
let base = '';

function liveReport(report: Record<string, unknown>): Record<string, unknown> {
  const verdict = { ...((report.verdict as Record<string, unknown>) ?? {}) };
  verdict.source = 'live';
  verdict.level = 'RESPONSES-COMPATIBLE';
  verdict.incomplete = false;
  return { ...report, verdict };
}

function probe(status: string): Record<string, unknown> {
  return {
    status,
    httpStatus: status === 'running' ? null : 200,
    detail: status === 'running' ? '正在发出最小文本请求…' : 'HTTP 200，收到文本回复。',
    responseModel: status === 'running' ? null : 'gpt-test',
    durationMs: status === 'running' ? null : 12,
  };
}

function seed(
  runId: string,
  record: Record<string, unknown>,
  report: Record<string, unknown>,
): void {
  const dir = join(ROOT, runId);
  mkdirSync(dir, { recursive: true });
  const reportPath = join(dir, 'codex-compat-report.json');
  writeFileSync(reportPath, JSON.stringify(report), 'utf8');
  const full = {
    runId,
    state: 'completed',
    mode: 'real',
    startedAt: '2026-12-24T00:00:00.000Z',
    endedAt: '2026-12-24T00:00:05.000Z',
    selection: { passed: 0, failed: 0, skipped: 0 },
    scenarioStatus: {},
    counts: { pass: 0, fail: 0, warn: 0, skip: 0 },
    notes: [],
    reportPath,
    stopRequestedAt: null,
    resumedFrom: null,
    cliExitCode: 0,
    lastError: null,
    stderrTail: null,
    ...record,
  };
  writeFileSync(join(dir, 'run.json'), JSON.stringify(full, null, 2), 'utf8');
}

beforeAll(async () => {
  gui = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GUI_REPORT_ROOT: ROOT },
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
  rmSync(ROOT, { recursive: true, force: true });
});

describe('0.7.1 DEF-1: a stale probe row does not stay 检测中', { timeout: 120_000 }, () => {
  it('closes a disk record\'s running probes as failed and stops the page waiting', async () => {
    seed(
      'stale1',
      {
        protocols: { chat: probe('running'), messages: probe('running') },
      },
      liveReport(FAIL_REPORT),
    );
    const response = await fetch(`${base}/report/stale1`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).not.toContain('id="resultPoll"');
    expect(html).not.toContain('正在发出最小文本请求');
    expect(html).toContain('失败或无法确认');
    expect(html).toContain('协议探测没有在运行结束前完成。');

    const api = await fetch(`${base}/api/run/stale1`);
    const body = (await api.json()) as { protocols: Record<string, { status?: string } | undefined> };
    expect(body.protocols.chat?.status).toBe('failed');
    expect(body.protocols.messages?.status).toBe('failed');
  });

  it('a record read from disk never carries a poll path', async () => {
    const response = await fetch(`${base}/report/stale1`);
    const html = await response.text();
    expect(html).not.toContain('/api/run/stale1');
  });

  it('keeps a live probe row when the run can still finish it (seeded as passed, unchanged)', async () => {
    seed(
      'conv1',
      {
        protocols: { chat: probe('passed'), messages: probe('failed') },
      },
      liveReport(FAIL_REPORT),
    );
    const html = await (await fetch(`${base}/report/conv1`)).text();
    expect(html).toContain('兼容层接入成功');
    expect(html).toContain('本次使用了兜底');
    expect(html).not.toContain('id="resultPoll"');
  });
});

describe('0.7.1 DEF-2: a manually typed model still hands back a config snippet', { timeout: 120_000 }, () => {
  it('uses modelManual when the select value is empty', async () => {
    seed(
      'manual1',
      {
        config: {
          mode: 'real',
          baseUrl: 'http://127.0.0.1:4517/v1',
          model: null,
          modelManual: 'manual-gpt-x',
          apiKeyEnv: 'MY_KEY',
          keySource: 'name',
          keyProvided: false,
        },
        protocols: { chat: probe('passed'), messages: probe('passed') },
      },
      liveReport(PASS_REPORT),
    );
    const html = await (await fetch(`${base}/report/manual1`)).text();
    expect(html).toContain('id="codex-config-text"');
    expect(html).toContain('manual-gpt-x');
    expect(html).toContain('原生兼容');
  });

  it('prefers the manually typed model over the pick, the way the run itself does', async () => {
    seed(
      'pick1',
      {
        config: {
          mode: 'real',
          baseUrl: 'http://127.0.0.1:4517/v1',
          model: 'picked-model',
          modelManual: 'typed-model',
          apiKeyEnv: 'MY_KEY',
          keySource: 'name',
          keyProvided: false,
        },
        protocols: { chat: probe('passed'), messages: probe('passed') },
      },
      liveReport(PASS_REPORT),
    );
    const html = await (await fetch(`${base}/report/pick1`)).text();
    expect(html).toContain('id="codex-config-text"');
    expect(html).toContain('typed-model');
    expect(html).not.toContain('picked-model');
  });
});
