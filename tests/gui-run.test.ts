/**
 * The execution side end to end, on a real HTTP port: a precheck becomes a run,
 * the run reaches a terminal state, the report it wrote is served back, and a
 * stop request is honoured without ever claiming that in-flight work was
 * cancelled. It also holds the promise that the previewed argv is the argv that
 * actually ran.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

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

async function precheck(form: Record<string, string>): Promise<{ runId: string; ready: boolean; args: string[] }> {
  const response = await post('/?format=json', form);
  return (await response.json()) as { runId: string; ready: boolean; args: string[] };
}

async function snapshot(runId: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}/api/run/${runId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

async function waitForTerminal(runId: string, timeoutMs = 90_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    last = await snapshot(runId);
    if (['completed', 'stopped', 'failed'].includes(String(last.state))) return last;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`run ${runId} did not finish: ${JSON.stringify(last)}`);
}

beforeAll(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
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
});

describe('the local execution side', { timeout: 120_000 }, () => {
  it('serves the D01 form and reports a mock configuration as ready', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('新建检测（D01）');
    expect(html).toContain('尚未选择模式');

    const check = await precheck({ mode: 'mock', mockScenario: 'pass', runId: 's2t01' });
    expect(check.ready).toBe(true);
    expect(check.args).toContain('--mock');
    expect(check.args).toContain('--out');
  });

  it('refuses to start a run the precheck rejected', async () => {
    const secret = await precheck({ mode: 'real', baseUrl: 'http://127.0.0.1:9/v1', apiKeyEnv: 'sk-literal-value', runId: 's2t02' });
    expect(secret.ready).toBe(false);
    const started = await post('/run', { runId: 's2t02' });
    expect(started.status).toBe(400);
    expect(await started.text()).toContain('尚不能启动');
  });

  it('runs a mock check to completion and serves the report it wrote', async () => {
    const check = await precheck({ mode: 'mock', mockScenario: 'pass', runId: 's2t03' });
    expect(check.ready).toBe(true);
    expect(check.args.join(' ')).toContain('gui-reports/s2t03');

    const started = await post('/run', { runId: 's2t03' });
    expect(started.status).toBe(303);
    expect(started.headers.get('location')).toBe('/run/s2t03');

    const page = await fetch(`${base}/run/s2t03`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('检测执行（D02）');

    const finished = await waitForTerminal('s2t03');
    expect(finished.state).toBe('completed');
    expect(finished.cliExitCode).toBe(0);
    const counts = finished.counts as Record<string, number | null>;
    expect(typeof counts.requests).toBe('number');
    const status = finished.scenarioStatus as Record<string, string>;
    expect(Object.values(status).every((value) => value === 'done')).toBe(true);
    const reportPath = String(finished.reportPath);
    expect(existsSync(reportPath)).toBe(true);

    const report = await fetch(`${base}/report/s2t03`);
    expect(report.status).toBe(200);
    expect(await report.text()).toContain('判定');
  });

  it('stops a run it started, without claiming the in-flight request was cancelled', async () => {
    const check = await precheck({ mode: 'mock', mockScenario: 'pass', runId: 's2t04' });
    expect(check.ready).toBe(true);
    const started = await post('/run', { runId: 's2t04' });
    expect(started.status).toBe(303);

    const stop = await post('/api/run/s2t04/stop', {});
    expect(stop.status).toBe(303);
    const stopping = await snapshot('s2t04');
    expect(['stopping', 'stopped', 'completed']).toContain(String(stopping.state));
    if (stopping.state === 'stopping') {
      expect(stopping.stopRequestedAt).not.toBeNull();
    }

    const finished = await waitForTerminal('s2t04');
    if (finished.state === 'stopped') {
      const notes = (finished.notes as Array<{ text: string }>).map((note) => note.text).join(' ');
      expect(notes).toMatch(/停止已生效|停止请求在启动之前生效/);
      expect(notes).toContain('不承诺在途请求');
    }
    const page = await fetch(`${base}/run/s2t04`);
    const html = await page.text();
    expect(html).toContain('不承诺在途请求');
  });

  it('answers 404 for a run that does not exist', async () => {
    const response = await fetch(`${base}/api/run/nope`);
    expect(response.status).toBe(404);
  });
});
