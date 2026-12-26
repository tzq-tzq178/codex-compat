#!/usr/bin/env node
/*
 * Clean-directory packaging check (work order §六).
 *
 * WHY a script and not a manual run: the claim is "`npx` in a clean directory can start the
 * GUI", and the honest way to check it is to actually do it — pack the tarball, install it
 * with production dependencies only, start the printed command, walk a DEMO run to its
 * result page, and then prove the port came back. Every step here produces a line of
 * evidence; nothing is asserted from the sources instead of the artefact.
 *
 * What it does NOT prove, and says so: on Windows a process cannot be signalled the way
 * Ctrl+C signals it, so the stop check is "the process tree ends and the port is free"
 * — terminal Ctrl+C itself is recorded separately in the release evidence.
 *
 * Usage: node scripts/verify-pack-clean.mjs [--root <dir>] [--port 4517] [--keep]
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const value = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 || at + 1 >= args.length ? fallback : args[at + 1];
};
const ROOT = resolve(value('--root', fileURLToPath(new URL('..', import.meta.url))));
const PORT = value('--port', '4517');
const KEEP = args.includes('--keep');

const lines = [];
const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

/** A fetch that gives up after `ms` without needing AbortSignal (not an eslint global here). */
async function fetchWithDeadline(url, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const check = (ok, what, detail) => {
  lines.push(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail === undefined ? '' : ` — ${detail}`}`);
  if (!ok) failures += 1;
};
let failures = 0;

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 300_000,
    ...options,
  });
  if (result.error) throw result.error;
  return result;
}

async function fetchText(url, init) {
  const response = await fetch(url, init);
  return { status: response.status, body: await response.text(), location: response.headers.get('location') };
}

async function main() {
  const workspace = mkdtempSync(join(tmpdir(), 'codex-compat-clean-'));
  lines.push(`workspace ${workspace}`);
  let tarball = null;

  try {
    /* 1. pack, the way npm would upload it */
    const packed = run('npm', ['pack', '--json'], { cwd: ROOT });
    if (packed.status !== 0) throw new Error(`npm pack exited ${packed.status}: ${packed.stderr.trim()}`);
    const record = JSON.parse(packed.stdout);
    tarball = join(ROOT, (Array.isArray(record) ? record[0] : record).filename);
    const size = readFileSync(tarball).length;
    lines.push(`tarball ${tarball} (${size} bytes)`);

    /* 2. install with production dependencies only — exactly what npx would resolve */
    writeFileSync(
      join(workspace, 'package.json'),
      `${JSON.stringify({ name: 'clean-install-check', private: true, version: '1.0.0' }, null, 2)}\n`,
      'utf8',
    );
    const installed = run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts', tarball], {
      cwd: workspace,
    });
    if (installed.status !== 0) {
      lines.push(installed.stderr.trim());
      throw new Error(`npm install exited ${installed.status}`);
    }
    const modules = join(workspace, 'node_modules');
    const top = readdirSync(modules)
      .filter((name) => !name.startsWith('.'))
      .sort();
    lines.push(`installed top-level: ${top.join(', ')}`);
    check(!existsSync(join(modules, 'tsx')), 'no devDependency tsx in the clean install');
    check(!existsSync(join(modules, 'vitest')), 'no devDependency vitest in the clean install');
    check(top.includes('codex-compat-cli'), 'the package itself is installed');
    check(existsSync(join(modules, 'codex-compat-cli', 'dist', 'gui', 'server.js')), 'dist/gui/server.js shipped');
    check(
      existsSync(join(modules, 'codex-compat-cli', 'dist', 'gui', 'assets', 'css', 'tokens.css')),
      'GUI stylesheets shipped',
    );
    check(!existsSync(join(modules, 'codex-compat-cli', 'src')), 'no src/ in the installed package');

    const bin = join(modules, '.bin', process.platform === 'win32' ? 'codex-compat.cmd' : 'codex-compat');
    check(existsSync(bin), 'the bin link exists');

    /* 3. the advertised commands still work from the installed package alone */
    const version = run(bin, ['--version'], { cwd: workspace });
    check(version.status === 0 && version.stdout.trim() !== '', 'codex-compat --version exits 0', version.stdout.trim());

    const help = run(bin, ['--help'], { cwd: workspace });
    check(help.status === 0 && /gui/.test(help.stdout), 'codex-compat --help lists gui');

    /* 4. start the GUI and walk a DEMO run through the real HTTP surface */
    // The bin is a `.cmd` shim on Windows, and Node refuses to spawn a `.cmd` without a
    // shell — which is exactly how `npx codex-compat gui` reaches it there.
    const gui = spawn(bin, ['gui', '--port', PORT], {
      cwd: workspace,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    });
    let stdout = '';
    gui.stdout.setEncoding('utf8');
    gui.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    let stderr = '';
    gui.stderr.setEncoding('utf8');
    gui.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    const url = await new Promise((settle, reject) => {
      const deadline = Date.now() + 60_000;
      const poll = () => {
        const match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(stdout);
        if (match !== null) {
          settle(match[0]);
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error(`gui never printed a URL; stdout=${stdout} stderr=${stderr}`));
          return;
        }
        setTimeout(poll, 200);
      };
      gui.on('exit', (code) => reject(new Error(`gui exited early with ${String(code)}`)));
      poll();
    });
    lines.push(`gui printed ${url}`);
    check(url.startsWith(`http://127.0.0.1:${PORT}/`), `the GUI bound the requested port ${PORT}`);

    const first = await fetchText(url);
    check(first.status === 200, 'the first page answers 200');
    check(/name="baseUrl"/.test(first.body) && /name="apiKey"/.test(first.body), 'the first page carries 地址 + Key');
    check(/name="model"/.test(first.body), 'the first page carries the model field');
    check(!/D0[0-9]（|（D0[0-9]）|verdict\.level/.test(first.body), 'no internal page code in the first screen');

    const demoId = `clean-demo-${Date.now()}`;
    // The admin session token is printed into the page; a browser form carries it as _csrf.
    const csrfMatch = /<meta name="csrf-token" content="([^"]+)">/.exec(first.body);
    const csrfToken = csrfMatch === null ? '' : csrfMatch[1];
    check(csrfToken !== '', 'the first page carries the admin session token');
    const posted = await fetchText(`${url}run`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-csrf-token': csrfToken },
      body: new URLSearchParams({ runId: demoId, mode: 'mock', mockScenario: 'pass', demoRun: '1' }).toString(),
    });
    check(posted.status === 303 || posted.status === 302, 'the DEMO form starts a run', `${posted.status} -> ${posted.location ?? ''}`);

    const pollUrl = `${url}api/run/${demoId}`;
    const terminal = await new Promise((settle, reject) => {
      const deadline = Date.now() + 120_000;
      const poll = async () => {
        try {
          const state = await fetchText(pollUrl);
          if (/"state"\s*:\s*"(completed|failed|cancelled|stopped)"/.test(state.body)) {
            settle(state.body);
            return;
          }
          if (Date.now() > deadline) {
            reject(new Error(`run ${demoId} never reached a terminal state`));
            return;
          }
          setTimeout(() => void poll(), 500);
        } catch (error) {
          reject(error);
        }
      };
      void poll();
    });
    check(/"state"\s*:\s*"completed"/.test(terminal), 'the DEMO run reached a terminal state', demoId);

    const report = await fetchText(`${url}report/${demoId}`);
    check(report.status === 200, 'the report page answers 200');
    check(/检测结果/.test(report.body), 'the report page is the result page');
    check(/能用|不能用|没测出来/.test(report.body), 'the result page states the judgement in words');
    check(/class="panel conclusion/.test(report.body), 'the result page keeps the conclusion panel');

    /* 5. stop: the tree ends and the port is released */
    if (process.platform === 'win32') {
      run('taskkill', ['/PID', String(gui.pid), '/T', '/F']);
    } else {
      gui.kill('SIGINT');
    }
    await new Promise((settle) => {
      const timer = setTimeout(settle, 5000);
      gui.on('exit', () => {
        clearTimeout(timer);
        settle();
      });
    });
    await sleep(500);

    let released = false;
    try {
      const probe = await fetchWithDeadline(url, 1500);
      released = probe.status >= 500;
    } catch {
      released = true;
    }
    check(released, 'the port is free after the process tree ends');
    if (process.platform !== 'win32') {
      check(gui.exitCode === 0, 'the GUI exits 0 on SIGINT', String(gui.exitCode));
    } else {
      lines.push('NOTE  on Windows the stop check is "tree ends + port free"; Ctrl+C in a terminal is recorded separately');
    }
  } catch (error) {
    failures += 1;
    lines.push(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (tarball !== null && !KEEP) rmSync(tarball, { force: true });
    if (!KEEP) rmSync(workspace, { recursive: true, force: true });
    else lines.push(`kept ${workspace}`);
  }

  process.stdout.write(`${lines.join('\n')}\n`);
  process.stdout.write(failures === 0 ? '\nclean-directory check: all checks passed\n' : `\nclean-directory check: ${failures} failure(s)\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
