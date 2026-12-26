/**
 * The execution side end to end, on a real HTTP port: a precheck becomes a run,
 * the run reaches a terminal state, the report it wrote is served back, and a
 * stop request is honoured without ever claiming that in-flight work was
 * cancelled. It also holds the promise that the previewed argv is the argv that
 * actually ran.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

/**
 * A6: this suite used to write into the workspace's own run history, so a clean checkout
 * ended up holding `s2t03`/`s2t04` as if someone had run them. The server now takes its
 * history root from `GUI_REPORT_ROOT`, so the suite points it at a temporary directory and
 * checks afterwards that the real `gui-reports/` gained nothing.
 */
const HISTORY = mkdtempSync(join(tmpdir(), 'gui-run-history-'));
const WORKSPACE_HISTORY = join(REPO, 'gui-reports');

function historyEntries(): string[] {
  if (!existsSync(WORKSPACE_HISTORY)) return [];
  return readdirSync(WORKSPACE_HISTORY).sort();
}

const ENTRIES_BEFORE = historyEntries();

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
  // B3: this server is a child process, so the variable has to be in its environment before it
  // starts. The A7 transport-failure case needs a usable credential (scope-1 refuses a run without
  // one), and the suite must not depend on a variable that happens to be unset on this machine.
  process.env.CODEX_COMPAT_TRANSPORT_KEY = 'sentinel-not-a-real-key';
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

describe('the local execution side', { timeout: 120_000 }, () => {
  it('serves the D01 form and reports a mock configuration as ready', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('你的 API，三种协议都能跑吗？');
    expect(html).toContain('尚未选择检测方式');
    // The first flow owes a visitor three fields and one button; the rest is folded away.
    expect(html).toContain('name="baseUrl"');
    expect(html).toContain('name="apiKey"');
    expect(html).toContain('name="model"');
    expect(html).toContain('<details class="panel advanced"');
    // The start button carries the run id, or a browser click reaches POST /run with nothing
    // to look up and gets the 409 that only the tests used to see.
    expect(html).toMatch(/name="runId" value="[^"]+"/);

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
    expect(check.args.join(' ')).toContain('s2t03');
    expect(check.args).toContain(join(HISTORY, 's2t03'));

    const started = await post('/run', { runId: 's2t03' });
    expect(started.status).toBe(303);
    expect(started.headers.get('location')).toBe('/run/s2t03');

    const page = await fetch(`${base}/run/s2t03`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('正在检测');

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
    const reportHtml = await report.text();
    expect(reportHtml).toContain('协议检测通过');
    // A1: the dynamic report used to be the bare D03 fragment, so it arrived unstyled and
    // without a document around it. It is a full document now, shell and CSS included.
    expect(reportHtml.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(reportHtml).toContain('<style>');
    expect(reportHtml).toContain('<meta charset="utf-8">');
    expect(reportHtml).toContain('检测结果');
    expect(reportHtml).toContain('协议检测通过');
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

  it('keeps the real cause of a failed run instead of the last stderr line', async () => {
    // A7: the CLI refuses an output directory that is an existing file, exits 2 and prints
    // `error: …`. Before the split the runner kept the last stderr line (`note: wrote …`) and
    // lost that cause, so a failed run reported a note as its error.
    writeFileSync(join(HISTORY, 'afail'), 'not a directory');
    const check = await precheck({ mode: 'mock', mockScenario: 'pass', runId: 'afail' });
    expect(check.ready).toBe(true);
    const started = await post('/run', { runId: 'afail' });
    expect(started.status).toBe(303);

    const finished = await waitForTerminal('afail');
    expect(finished.state).toBe('failed');
    const error = String(finished.lastError);
    expect(error.length).toBeGreaterThan(0);
    expect(error).not.toMatch(/^note:/);
    expect(String(finished.stderrTail).length).toBeGreaterThan(0);
  });

  it('leaves lastError empty on a run that exited 0, keeping the note in stderrTail', async () => {
    const finished = await snapshot('s2t03');
    expect(finished.lastError).toBeNull();
    expect(String(finished.stderrTail)).toMatch(/note:/);
  });

  it('writes no test record into the workspace history', () => {
    expect(historyEntries()).toEqual(ENTRIES_BEFORE);
  });

  it('labels R02/R03 as a static boundary, and refuses a confirm the UI has disabled', async () => {
    // A2: these pages run on a demonstration seed, not on rec2sop's real chain, and the API
    // used to confirm anyway when asked directly — behind the disabled button's back.
    const page = await fetch(`${base}/r02`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('静态边界');

    const refused = await post('/api/r02/op', { op: 'confirm' });
    expect(refused.status).toBe(409);
    const reason = await refused.text();
    expect(reason).toContain('确认被拒绝');
    expect(reason).toContain('隐私缺陷未关闭');

    const after = await fetch(`${base}/r02`);
    const html = await after.text();
    expect(html).toContain('预览完成，等待确认');
    expect(html).not.toContain('已确认，等待开始处理');
  });

  it('adds, edits and rebinds a step from the page entries, and lists frames both ways', async () => {
    // A3: the page exposed only move/delete/undo/redo, while edit and rebind lived in the model
    // and the API with no entry. Both entries now sit in every step card, and the frame index
    // lists which steps cite which frame.
    const before = await fetch(`${base}/r04`);
    const beforeHtml = await before.text();
    expect(beforeHtml).toContain('画面索引（画面 ↔ 步骤）');
    expect(beforeHtml).toContain('name="op" value="add"');
    expect(beforeHtml).toContain('name="op" value="edit"');
    expect(beforeHtml).toContain('name="op" value="rebind"');
    const beforeTotal = Number(/总步数 (\d+)/.exec(beforeHtml)?.[1]);
    expect(Number.isFinite(beforeTotal)).toBe(true);

    const added = await post('/api/r04/op', { op: 'add', title: '审计新增步骤', detail: '由 A3 回归用例新增', frame: '24' });
    expect(added.status).toBe(303);
    const afterAdd = await (await fetch(`${base}/r04`)).text();
    expect(Number(/总步数 (\d+)/.exec(afterAdd)?.[1])).toBe(beforeTotal + 1);
    expect(afterAdd).toContain('审计新增步骤');

    // An empty rebind means "no evidence": it must not silently point the record at a nearby frame.
    const unbound = await post('/api/r04/op', { op: 'rebind', at: '1', frame: '', frame_id: '' });
    expect(unbound.status).toBe(303);
    const afterUnbind = await (await fetch(`${base}/r04`)).text();
    expect(afterUnbind).toContain('该步没有证据');

    const edited = await post('/api/r04/op', { op: 'edit', at: '1', title: '审计改写标题', detail: '说明也改过' });
    expect(edited.status).toBe(303);
    expect(await (await fetch(`${base}/r04`)).text()).toContain('审计改写标题');

    // A3 (second round): the sort form must post the op the server answers to. It used to post
    // `move-up` while the server handled `move`, so every sort from the page was a 400.
    const beforeSort = await (await fetch(`${base}/r04`)).text();
    expect(beforeSort).toContain('<input type="hidden" name="op" value="move">');
    const sorted = await post('/api/r04/op', { op: 'move', from: '3', to: '1' });
    expect(sorted.status).toBe(303);
    const afterSort = await (await fetch(`${base}/r04`)).text();
    expect(afterSort).not.toContain('未知的编辑操作');
    expect(afterSort).not.toBe(beforeSort);

    // A3 (second round): a frame number outside the document's range is refused, never shown
    // as if it were a real reference.
    const outOfRange = await post('/api/r04/op', { op: 'rebind', at: '2', frame: '999', frame_id: 'frame_nope' });
    expect(outOfRange.status).toBe(303);
    const afterBadRebind = await (await fetch(`${base}/r04`)).text();
    expect(afterBadRebind).toContain('不在本文档的有效画面范围');
    expect(afterBadRebind).not.toContain('画面 999');
  });

  it('keeps the cause a transport failure left in the report, which stderr never carried', async () => {
    // A7 (second round): with a dead endpoint the CLI exits 1 and records the cause in the report.
    // Before that round `lastError` stayed null, so D02 showed no reason for five failed scenarios.
    // B3: the key variable is set for this server in `beforeAll` — scope-1 refuses a run without a
    // usable credential, and this suite must not depend on a variable that happens to be unset.
    const check = await precheck({
      mode: 'real',
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKeyEnv: 'CODEX_COMPAT_TRANSPORT_KEY',
      allowPrivate: 'on',
      // P0-1: a real run needs the form's own confirmation box as well.
      consent: 'on',
      runId: 'arealfail',
    });
    expect(check.ready).toBe(true);
    const started = await post('/run', { runId: 'arealfail' });
    expect(started.status).toBe(303);

    const finished = await waitForTerminal('arealfail');
    expect(finished.cliExitCode).toBe(1);
    const error = String(finished.lastError);
    expect(error.length).toBeGreaterThan(0);
    expect(error).toContain('执行未通过');
    expect(error).not.toMatch(/^note:/);
    expect(String(finished.stderrTail)).toMatch(/note:/);

    const page = await (await fetch(`${base}/run/arealfail`)).text();
    expect(page).toContain('失败原因');
    expect(page).toContain('执行未通过（退出码 1）');
  });
});

describe('the export confirmation endpoint (A4)', () => {
  it('shows the three confirmation lines and refuses to export without the flag or a runner', async () => {
    const page = await (await fetch(`${base}/r06`)).text();
    expect(page).toContain('导出确认（三行，缺一不可）');
    expect(page).toContain('<strong>导出对象</strong>');
    expect(page).toContain('<strong>格式与范围</strong>');
    expect(page).toContain('<strong>导出后的处理</strong>');
    // No REC2SOP_* environment here: no button to press, no form to post.
    expect(page).not.toContain('action="/api/r06/export"');

    const unconfirmed = await post('/api/r06/export', { format: 'md' });
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.text()).toContain('没有勾选确认');

    const unconfigured = await post('/api/r06/export', { confirm: 'on', format: 'md' });
    expect(unconfigured.status).toBe(409);
    expect(await unconfigured.text()).toContain('未配置导出执行端');
  });
});
