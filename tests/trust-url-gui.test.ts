/**
 * CC-081-TRUST-CLOSE-01 package A16: the real GUI server (scripts/gui-run.mjs) refuses a base URL
 * that carries a secret in every route that accepts one — save, verify and the model lookup — with
 * no request to the upstream, no file containing the secret and no page echoing it; a clean address
 * still saves, verifies and exports without the secret.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm, adminJsonHeaders } from './support/gui-admin.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const ROOT = mkdtempSync(join(tmpdir(), 'trust-url-gui-'));
const SECRET = 'sk-secret-query-7d2f9a';
const KEY = 'sk-verify-key-0001';

let gui: ChildProcess;
let base = '';
let upstream: Server;
let upstreamUrl = '';
const requests: string[] = [];

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

async function waitForPassed(): Promise<{ word: string; checks: Array<{ id: string; status: string }> }> {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    const state = ((await (await fetch(`${base}/api/setup`)).json()) as { state: { word: string; checks: Array<{ id: string; status: string }> } }).state;
    if (state.word !== 'running' && state.checks.length === 4 && state.checks.every((check) => check.status !== 'unknown' && check.status !== 'pending')) return state;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('setup verification did not settle');
}

beforeAll(async () => {
  upstream = createServer((request, response) => {
    requests.push(`${request.method ?? ''} ${request.url ?? ''}`);
    request.on('data', () => {
      // The body is drained so the handler can answer; nothing in it is needed here.
    });
    request.on('end', () => {
      if ((request.url ?? '').includes('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: [{ id: 'gpt-5-codex' }] }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 'resp_1',
          object: 'response',
          status: 'completed',
          output: [
            {
              id: 'msg_1',
              type: 'message',
              status: 'completed',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'pong', annotations: [] }],
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (address === null || typeof address === 'string') throw new Error('no upstream port');
  upstreamUrl = `http://127.0.0.1:${String(address.port)}/v1`;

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
  base = `http://127.0.0.1:${String(port)}`;
}, 120_000);

afterAll(() => {
  gui?.kill();
  upstream?.close();
  rmSync(ROOT, { recursive: true, force: true });
});

describe('A16 the GUI routes refuse a secret in the address and keep it out of files and pages', () => {
  it('save, verify and model lookup all refuse it with zero upstream requests', async () => {
    const dirty = `${upstreamUrl}?api_key=${SECRET}`;
    const save = await fetch(`${base}/setup/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(base, { baseUrl: dirty, model: 'gpt-5-codex', apiKey: KEY }),
    });
    expect(save.status).toBe(400);
    const saveText = await save.text();
    expect(saveText).toContain('查询串');
    expect(saveText).not.toContain(SECRET);

    const verify = await fetch(`${base}/setup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(base, { baseUrl: dirty, model: 'gpt-5-codex', apiKey: KEY }),
    });
    expect(verify.status).toBe(400);
    expect(await verify.text()).not.toContain(SECRET);

    const models = await fetch(`${base}/api/setup/models`, {
      method: 'POST',
      headers: await adminJsonHeaders(base),
      body: JSON.stringify({ baseUrl: dirty, apiKey: KEY }),
    });
    expect(models.status).toBe(200);
    const modelsJson = await models.text();
    expect(modelsJson).not.toContain(SECRET);
    expect((JSON.parse(modelsJson) as { reasonClass: string }).reasonClass).toBe('url');
    expect(requests).toHaveLength(0);
    for (const file of walk(ROOT)) expect(readFileSync(file, 'utf8')).not.toContain(SECRET);
  });

  it('a clean address still saves, verifies and exports without any secret in the address', async () => {
    const saved = await fetch(`${base}/setup/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(base, { baseUrl: upstreamUrl, model: 'gpt-5-codex', apiKey: KEY }),
      redirect: 'manual',
    });
    expect(saved.status).toBe(303);

    const verify = await fetch(`${base}/setup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(base, { useSaved: '1' }),
      redirect: 'manual',
    });
    expect(verify.status).toBe(303);
    const state = await waitForPassed();
    expect(state.word).toBe('passed');
    expect(requests.some((line) => line.endsWith('/v1/responses'))).toBe(true);
    expect(requests.every((line) => !line.includes('?') && !line.includes(SECRET))).toBe(true);

    for (const extension of ['json', 'md']) {
      const exported = await fetch(`${base}/setup/export.${extension}`);
      expect(exported.status).toBe(200);
      const text = await exported.text();
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(KEY);
    }
  });
});
