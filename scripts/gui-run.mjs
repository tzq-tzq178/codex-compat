#!/usr/bin/env node
/**
 * The local execution side behind the D01 and D02 pages.
 *
 * It binds 127.0.0.1 only, and it is deliberately the only thing that ever runs
 * `codex-compat`: the pages post a form, this process parses it, previews it and
 * spawns the CLI with exactly the argv it previewed. The API key is never a form
 * value — the form carries a variable name, the child process reads the value
 * from its own environment.
 *
 *   npx tsx scripts/gui-run.mjs [--port 0] [--repo <dir>] [--cli <path>]
 *
 * Prints `GUI_PORT=<n>` once listening so a caller (or a test) can find it.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildD01View } from '../src/gui/d01-view.js';
import { renderD01Page } from '../src/gui/d01/render.js';
import { buildD02View } from '../src/gui/d02-view.js';
import { renderD02Page } from '../src/gui/d02/render.js';
import { buildD03ViewFromReport } from '../src/gui/d03-view.js';
import { renderD03Page } from '../src/gui/d03/render.js';
import { buildR01View } from '../src/gui/r01-view.js';
import { renderR01Page } from '../src/gui/r01/render.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '..');

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 || index + 1 >= process.argv.length ? fallback : process.argv[index + 1];
}

const PORT = Number(argValue('--port', '0'));
const REPORT_ROOT = join(REPO, 'gui-reports');

/** Everything the page needs, read once at startup. */
const CSS = [
  join(REPO, 'src/gui/shared/tokens.css'),
  join(REPO, 'src/gui/shared/components.css'),
  join(REPO, 'src/gui/shared/forms.css'),
  join(REPO, 'src/gui/shared/r01.css'),
]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');

/** The CLI entry point to run: the built one when it exists, the source otherwise. */
const CLI = argValue('--cli', existsSync(join(REPO, 'dist/cli.js')) ? join(REPO, 'dist/cli.js') : null);

function cliInvocation(args) {
  return CLI === null
    ? { command: process.execPath, args: ['--import', 'tsx', join(REPO, 'src/cli.ts'), ...args] }
    : { command: process.execPath, args: [CLI, ...args] };
}

const runs = new Map();
/** Parsed forms awaiting a start button press, keyed by the run id in the hidden field. */
const prechecks = new Map();

function now() {
  return new Date().toISOString();
}

function numberOr(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = Number(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function textOr(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/** One parse of a submitted form, used for both the preview and the run. */
function parseForm(body) {
  const params = new URLSearchParams(body);
  return {
    runId: textOr(params.get('runId')) ?? randomUUID().slice(0, 8),
    mode: textOr(params.get('mode')),
    baseUrl: textOr(params.get('baseUrl')),
    model: textOr(params.get('model')),
    apiKeyEnv: textOr(params.get('apiKeyEnv')),
    apiKeyPresent: null,
    scenarios: params.getAll('scenarios').filter((id) => id !== ''),
    mockScenario: textOr(params.get('mockScenario')) ?? 'pass',
    maxRequests: numberOr(params.get('maxRequests')),
    timeoutMs: numberOr(params.get('timeoutMs')),
    idleTimeoutMs: numberOr(params.get('idleTimeoutMs')),
    maxResponseBytes: numberOr(params.get('maxResponseBytes')),
    minLevel: textOr(params.get('minLevel')),
    allowPrivate: params.get('allowPrivate') === 'on' || params.get('allowPrivate') === '1',
    allowRemote: params.get('allowRemote') === 'on' || params.get('allowRemote') === '1',
  };
}

function runDirFor(runId) {
  return join(REPORT_ROOT, runId);
}

function inputFor(config) {
  return {
    ...config,
    // Forward slashes on purpose: the preview must read the same on every platform,
    // and the CLI accepts this form on Windows too.
    outDir: `gui-reports/${config.runId}`,
  };
}

function defaults() {
  return {
    runId: randomUUID().slice(0, 8),
    mode: null,
    baseUrl: null,
    model: null,
    apiKeyEnv: null,
    apiKeyPresent: null,
    scenarios: [],
    mockScenario: 'pass',
    maxRequests: null,
    timeoutMs: null,
    idleTimeoutMs: null,
    maxResponseBytes: null,
    minLevel: null,
    allowPrivate: false,
    allowRemote: false,
  };
}

function renderD01(config, options = {}) {
  const view = buildD01View(inputFor(config));
  const page = renderD01Page(view, {
    css: CSS,
    precheckAction: '/',
    runAction: '/run',
    runId: config.runId,
    serveNote: `本地执行侧 · ${REPO}`,
    values: {
      mode: config.mode ?? '',
      baseUrl: config.baseUrl ?? '',
      model: config.model ?? '',
      apiKeyEnv: config.apiKeyEnv ?? '',
      scenarios: config.scenarios,
      mockScenario: config.mockScenario ?? 'pass',
      maxRequests: config.maxRequests === null ? '' : String(config.maxRequests),
      timeout: config.timeoutMs === null ? '' : String(config.timeoutMs),
      idleTimeout: config.idleTimeoutMs === null ? '' : String(config.idleTimeoutMs),
      maxResponseBytes: config.maxResponseBytes === null ? '' : String(config.maxResponseBytes),
      minLevel: config.minLevel ?? '',
      allowPrivate: config.allowPrivate === true,
      allowRemote: config.allowRemote === true,
    },
    runInFlight: options.runInFlight === true,
  });
  return { view, page };
}

function snapshotOf(run) {
  return {
    runId: run.id,
    state: run.state,
    mode: run.mode === 'real' ? 'real' : 'mock',
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    selection: run.selection,
    scenarioStatus: run.scenarioStatus,
    counts: run.counts,
    notes: run.notes.slice(-40),
    reportPath: run.reportPath,
    stopRequestedAt: run.stopRequestedAt,
    resumedFrom: null,
    cliExitCode: run.cliExitCode,
    lastError: run.lastError,
  };
}

function note(run, text) {
  run.notes.push({ at: now(), text });
}

/** Reads the report the run wrote, if any, and folds it into the run record. */
function absorbReport(run) {
  const file = join(runDirFor(run.id), 'codex-compat-report.json');
  if (!existsSync(file)) return;
  run.reportPath = file;
  try {
    const report = JSON.parse(readFileSync(file, 'utf8'));
    const counters = report.counters ?? {};
    run.counts = {
      requests: typeof counters.requests === 'number' ? counters.requests : null,
      maxRequests: typeof counters.maxRequests === 'number' ? counters.maxRequests : null,
      timeouts: typeof counters.timeouts === 'number' ? counters.timeouts : null,
      skipped: typeof counters.skippedScenarios === 'number' ? counters.skippedScenarios : null,
    };
    const rows = Array.isArray(report.assertions) ? report.assertions : [];
    for (const id of run.selection) {
      const forScenario = rows.filter((row) => row.scenario === id);
      run.scenarioStatus[id] = forScenario.length === 0 ? 'done' : forScenario.some((row) => row.status === 'fail') ? 'failed' : 'done';
    }
  } catch (error) {
    note(run, `报告存在但无法解析：${error instanceof Error ? error.message : String(error)}`);
  }
}

function spawnRun(run) {
  // A stop that arrived while the run was still queued must win: the process then
  // never starts, and the page says so instead of pretending a run took place.
  if (run.stopRequestedAt !== null) {
    run.state = 'stopped';
    run.endedAt = now();
    note(run, '停止请求在启动之前生效：这次运行没有开始，也没有发出任何请求。');
    return;
  }
  const parsed = JSON.parse(run.argsJson);
  const invocation = cliInvocation(parsed.args);
  run.state = 'running';
  run.startedAt = now();
  note(run, `开始执行：codex-compat ${parsed.args.join(' ')}`);
  note(run, `报告目录：gui-reports/${run.id}/`);
  for (const id of run.selection) run.scenarioStatus[id] = 'running';

  const child = spawn(invocation.command, invocation.args, {
    cwd: REPO,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  run.pid = child.pid ?? null;
  run.child = child;

  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => {
    // Keep the last line only: the page shows the failure, not the transcript.
    const line = String(chunk)
      // Strip ANSI colour codes: the page shows the failure line, not terminal escape noise.
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split('\n')
      .filter((part) => part.trim() !== '')
      .pop();
    if (line) run.lastError = line.trim();
  });

  child.on('error', (error) => {
    run.state = 'failed';
    run.endedAt = now();
    run.lastError = error instanceof Error ? error.message : String(error);
    note(run, `执行侧无法启动：${run.lastError}`);
  });

  child.on('exit', (code) => {
    run.child = null;
    run.cliExitCode = typeof code === 'number' ? code : null;
    run.endedAt = now();
    absorbReport(run);
    for (const id of run.selection) {
      if (!run.scenarioStatus[id] || run.scenarioStatus[id] === 'running') run.scenarioStatus[id] = 'done';
    }
    if (run.stopRequestedAt !== null) {
      run.state = 'stopped';
      note(run, `进程已退出（退出码 ${run.cliExitCode}）：停止已生效，已有结果保留。`);
    } else if (run.cliExitCode === null || run.cliExitCode > 1) {
      run.state = 'failed';
      note(run, `进程异常退出（退出码 ${run.cliExitCode}）：${run.lastError ?? '无错误输出'}`);
    } else {
      run.state = 'completed';
      note(run, `进程正常退出（退出码 ${run.cliExitCode}）：执行结束，是否通过看结果页判定。`);
    }
  });
}

function stopRun(run) {
  if (run.state !== 'running' && run.state !== 'pending') return false;
  run.state = 'stopping';
  run.stopRequestedAt = now();
  note(run, '已发出停止请求：不承诺在途请求已经取消。');
  if (run.child && run.pid !== null) {
    run.child.kill('SIGTERM');
    // Windows does not always deliver SIGTERM to the whole tree.
    setTimeout(() => {
      if (run.child && process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(run.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }, 3000).unref();
  }
  return true;
}

function readBody(request) {
  return new Promise((resolvePromise, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) reject(new Error('form too large'));
    });
    request.on('end', () => resolvePromise(body));
    request.on('error', reject);
  });
}

/**
 * The R01 page reads a snapshot the snapshot script wrote; it never collects on demand.
 * A snapshot that exists but cannot be parsed is reported as such — the page must not
 * fall back to an older file, and an empty list must not look like a deliberate result.
 */
function readProjectsSnapshot() {
  const file = join(REPORT_ROOT, 'projects.json');
  if (!existsSync(file)) {
    return {
      projects: [],
      snapshotNote: `尚未采集项目快照：${relative(REPO, file)} 不存在。先运行 npm run snapshot:projects；本页不显示占位项目。`,
    };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return {
      generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : null,
      snapshotNote: typeof parsed.snapshotNote === 'string' ? parsed.snapshotNote : null,
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
    };
  } catch (error) {
    return {
      projects: [],
      snapshotNote: `快照文件无法解析（${error instanceof Error ? error.message : String(error)}）：本页不推测内容，也不回退到旧快照。`,
    };
  }
}

function send(response, status, type, body) {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  response.end(body);
}

function redirect(response, location) {
  response.writeHead(303, { location, 'cache-control': 'no-store' });
  response.end('');
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;

  try {
    if (request.method === 'GET' && path === '/') {
      // A prefill in the query string is parsed exactly like a submitted form, so the
      // page is addressable: a reviewer can open the same prechecked state in a browser,
      // and the run that follows uses the config this page displayed.
      const query = url.searchParams;
      const prefilled = ['mode', 'baseUrl', 'model', 'apiKeyEnv', 'mockScenario', 'minLevel', 'maxRequests', 'timeout', 'idleTimeout', 'maxResponseBytes', 'scenarios', 'allowPrivate', 'allowRemote', 'runId'].some((key) => query.has(key));
      const config = prefilled ? parseForm(query.toString()) : defaults();
      const { page } = renderD01(config);
      prechecks.set(config.runId, config);
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    if (request.method === 'POST' && path === '/') {
      const config = parseForm(await readBody(request));
      const { view, page } = renderD01(config);
      prechecks.set(config.runId, config);
      if (url.searchParams.get('format') === 'json') {
        return send(
          response,
          200,
          'application/json; charset=utf-8',
          JSON.stringify({ runId: config.runId, ready: view.ready, blockers: view.blockers, args: view.args }, null, 2),
        );
      }
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    if (request.method === 'POST' && path === '/api/precheck') {
      const config = parseForm(await readBody(request));
      const { view } = renderD01(config);
      prechecks.set(config.runId, config);
      return send(
        response,
        200,
        'application/json; charset=utf-8',
        JSON.stringify({ runId: config.runId, ready: view.ready, blockers: view.blockers, args: view.args }, null, 2),
      );
    }

    if (request.method === 'POST' && path === '/run') {
      const body = new URLSearchParams(await readBody(request));
      const runId = textOr(body.get('runId'));
      const config = runId === null ? undefined : prechecks.get(runId);
      if (config === undefined) {
        return send(response, 409, 'text/plain; charset=utf-8', '没有对应的预检记录：请先回到 D01 重新预检。\n');
      }
      const { view } = renderD01(config);
      if (!view.ready) {
        return send(response, 400, 'text/plain; charset=utf-8', `尚不能启动：${view.blockers.join('；')}\n`);
      }
      const run = {
        id: config.runId,
        state: 'pending',
        mode: config.mode === 'real' ? 'real' : 'mock',
        selection: config.scenarios.length === 0 ? ['a', 'b', 'c', 'd', 'e'] : config.scenarios,
        scenarioStatus: {},
        counts: { requests: null, maxRequests: null, timeouts: null, skipped: null },
        notes: [],
        reportPath: null,
        stopRequestedAt: null,
        cliExitCode: null,
        lastError: null,
        startedAt: null,
        endedAt: null,
        argsJson: JSON.stringify({ args: view.args }),
        child: null,
        pid: null,
      };
      runs.set(run.id, run);
      note(run, '已加入执行队列。');
      setTimeout(() => spawnRun(run), 0).unref();
      return redirect(response, `/run/${run.id}`);
    }

    const runMatch = /^\/run\/([A-Za-z0-9_-]+)$/.exec(path);
    if (request.method === 'GET' && runMatch) {
      const run = runs.get(runMatch[1]);
      if (!run) return send(response, 404, 'text/plain; charset=utf-8', '没有这次运行。\n');
      const view = buildD02View(snapshotOf(run), { connected: true });
      const page = renderD02Page(view, {
        css: CSS,
        pollPath: `/api/run/${run.id}`,
        stopPath: `/api/run/${run.id}/stop`,
        reportHref: `/report/${run.id}`,
        newRunHref: '/',
      });
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    const apiRunMatch = /^\/api\/run\/([A-Za-z0-9_-]+)$/.exec(path);
    if (request.method === 'GET' && apiRunMatch) {
      const run = runs.get(apiRunMatch[1]);
      if (!run) return send(response, 404, 'application/json; charset=utf-8', '{"error":"unknown run"}');
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(snapshotOf(run), null, 2));
    }

    const stopMatch = /^\/api\/run\/([A-Za-z0-9_-]+)\/stop$/.exec(path);
    if (request.method === 'POST' && stopMatch) {
      const run = runs.get(stopMatch[1]);
      if (!run) return send(response, 404, 'text/plain; charset=utf-8', '没有这次运行。\n');
      stopRun(run);
      return redirect(response, `/run/${run.id}`);
    }

    const reportMatch = /^\/report\/([A-Za-z0-9_-]+)$/.exec(path);
    if (request.method === 'GET' && reportMatch) {
      const run = runs.get(reportMatch[1]);
      if (!run || run.reportPath === null || !existsSync(run.reportPath)) {
        return send(response, 404, 'text/plain; charset=utf-8', '这次运行还没有报告。\n');
      }
      const report = JSON.parse(readFileSync(run.reportPath, 'utf8'));
      const view = buildD03ViewFromReport(report);
      return send(response, 200, 'text/html; charset=utf-8', renderD03Page(view, {}));
    }

    if (request.method === 'GET' && (path === '/d03' || path === '/d03/')) {
      const file = join(REPO, 'gui/d03/index.html');
      return existsSync(file)
        ? send(response, 200, 'text/html; charset=utf-8', readFileSync(file, 'utf8'))
        : send(response, 404, 'text/plain; charset=utf-8', '阶段1 页面尚未构建：先跑 npm run build:gui。\n');
    }

    if (request.method === 'GET' && (path === '/projects' || path === '/projects/')) {
      const view = buildR01View({ ...readProjectsSnapshot(), now: new Date().toISOString() });
      return send(
        response,
        200,
        'text/html; charset=utf-8',
        renderR01Page(view, { css: CSS, homeHref: '/', live: true }),
      );
    }

    return send(response, 404, 'text/plain; charset=utf-8', '没有这个路径。\n');
  } catch (error) {
    return send(response, 500, 'text/plain; charset=utf-8', `${error instanceof Error ? error.message : String(error)}\n`);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : PORT;
  process.stdout.write(`GUI_PORT=${port}\n`);
  process.stdout.write(`GUI ready: http://127.0.0.1:${port}/  (reports in ${REPORT_ROOT})\n`);
});
