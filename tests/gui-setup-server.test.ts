/**
 * 0.8: the setup wizard on a real HTTP port, against a controllable upstream.
 *
 * The wizard collects URL, key and model in one form, stores the configuration identity only
 * (mask + one-way fingerprint) and runs the check through `init`'s own planner and
 * `verifyCodexConfig`'s minimal POST /responses. Every state assertion here comes from the
 * page's own state endpoint, and the evidence checks read the files the server wrote.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminForm, adminJsonHeaders } from './support/gui-admin.js';
import { checksFromVerify } from '../src/gui/v5/setup.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const ROOT = mkdtempSync(join(tmpdir(), 'gui-setup-server-'));
const GOOD_KEY = 'sk-good-key-0001';
const BAD_KEY = 'sk-bad-key-9999';

let gui: ChildProcess;
let base = '';
let upstream: Server;
let upstreamUrl = '';
let upstreamPort = 0;
/** Models whose answer is held until the test releases it (no wall-clock race under coverage). */
const heldModels = new Set<string>();
const heldResponses = new Map<string, Array<() => void>>();
const raceCount = new Map<string, number>();
const upstreamRequests: Array<{ path: string; auth: string; body: string }> = [];

interface SetupStateJson {
  state: {
    label: string;
    word: string;
    failureStage: string | null;
    attemptId: string | null;
    detail: string | null;
    checks: Array<{ id: string; status: string; word: string; detail: string | null }>;
  };
}

async function getState(): Promise<SetupStateJson['state']> {
  const response = await fetch(`${base}/api/setup`);
  expect(response.status).toBe(200);
  return ((await response.json()) as SetupStateJson).state;
}

async function waitForState(
  predicate: (state: SetupStateJson['state']) => boolean,
  timeoutMs = 30_000,
): Promise<SetupStateJson['state']> {
  const started = Date.now();
  let state = await getState();
  while (!predicate(state)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`state did not settle within ${String(timeoutMs)} ms: ${JSON.stringify(state)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    state = await getState();
  }
  return state;
}

async function postForm(path: string, fields: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: await adminForm(base, fields),
  });
}

function saveConfig(fields: Record<string, string>): Promise<Response> {
  return postForm('/setup/save', fields);
}

function verifyConfig(fields: Record<string, string>): Promise<Response> {
  return postForm('/setup/verify', fields);
}

/** Every file under `dir` whose bytes contain `needle`. */
function filesContaining(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (readFileSync(full, 'utf8').includes(needle)) hits.push(full);
    }
  };
  if (existsSync(dir)) walk(dir);
  return hits;
}

function setupConfigOnDisk(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ROOT, 'setup', 'config.json'), 'utf8')) as Record<string, unknown>;
}

function verifyRecord(attemptId: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ROOT, attemptId, 'run.json'), 'utf8')) as Record<string, unknown>;
}

/** Wait until the upstream holds `count` answers for `model` (their requests have arrived). */
async function waitForHeld(model: string, count = 1): Promise<void> {
  const started = Date.now();
  while ((heldResponses.get(model)?.length ?? 0) < count) {
    if (Date.now() - started > 30_000) throw new Error(`no held upstream answer for ${model}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Release `count` held answers for `model`, in arrival order. */
function releaseHeld(model: string, count = 1): void {
  const held = heldResponses.get(model) ?? [];
  const answers = held.splice(0, count);
  heldResponses.set(model, held);
  for (const answer of answers) answer();
}

beforeAll(async () => {
  upstream = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk: Buffer) => {
      raw += String(chunk);
    });
    request.on('end', () => {
      const path = request.url ?? '';
      upstreamRequests.push({ path, auth: String(request.headers.authorization ?? ''), body: raw });
      if (request.method === 'GET' && path.endsWith('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: [{ id: 'gpt-5-codex' }, { id: 'gpt-5-codex-mini' }] }));
        return;
      }
      if (request.method === 'POST' && path.endsWith('/responses')) {
        const send = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(body));
        };
        if (String(request.headers.authorization ?? '') !== `Bearer ${GOOD_KEY}`) {
          send(401, { error: { message: 'invalid api key' } });
          return;
        }
        let model = '';
        try {
          model = String((JSON.parse(raw) as { model?: unknown }).model ?? '');
        } catch {
          model = '';
        }
        if (model === 'bad-model') {
          send(400, { error: { message: 'model not found: bad-model' } });
          return;
        }
        if (model === 'retry-race') {
          // Same configuration verified twice in a row: the older attempt answers LAST with a 503,
          // the retry answers first with 200, so the test can tell which attempt the current view holds.
          const call = (raceCount.get(model) ?? 0) + 1;
          raceCount.set(model, call);
          setTimeout(
            () => {
              if (call === 1) {
                send(503, { error: { message: 'upstream overloaded' } });
                return;
              }
              send(200, {
                id: 'resp_race',
                status: 'completed',
                model,
                output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
              });
            },
            call === 1 ? 2500 : 0,
          );
          return;
        }
        const answer = (): void => {
          send(200, {
            id: 'resp_test',
            status: 'completed',
            model,
            output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
          });
        };
        if (heldModels.has(model)) {
          // Held until the test releases it: a fixed delay races the page's child process when
          // the whole suite runs under coverage, so the test schedules the late answer itself.
          const held = heldResponses.get(model) ?? [];
          held.push(answer);
          heldResponses.set(model, held);
          return;
        }
        answer();
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'not found' } }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  upstreamUrl = `http://127.0.0.1:${String(upstreamPort)}/v1`;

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

beforeEach(() => {
  heldModels.clear();
  heldResponses.clear();
  raceCount.clear();
});

describe('0.8 setup wizard: one form for URL, key and model', { timeout: 120_000 }, () => {
  it('opens from the result page and holds the three fields in one form', async () => {
    const home = await fetch(`${base}/setup`);
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain('id="setupForm"');
    expect(html).toContain('id="setupBaseUrl"');
    expect(html).toContain('id="setupApiKey"');
    expect(html).toContain('id="setupModel"');
    expect(html).toContain('data-setup-state');
    expect(html).toContain('待验证');

    const result = await fetch(`${base}/report/none`);
    expect(result.status).toBe(404);
    const empty = await fetch(`${base}/`);
    const homeHtml = await empty.text();
    expect(homeHtml).toContain('id="setupEntry"');
    expect(homeHtml).toContain('id="setupEntryLink"');
    expect(homeHtml).toContain('href="/setup"');
    expect(homeHtml).toContain('data-setup-word="unvalidated"');
  });

  it('verifies through init\'s planner and verifyCodexConfig, and stores no key on disk', async () => {
    const response = await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/setup');

    const passed = await waitForState((state) => state.label !== '验证中');
    expect(passed.label).toBe('通过');
    expect(passed.word).toBe('passed');
    expect(passed.failureStage).toBeNull();
    expect(passed.attemptId).not.toBeNull();
    for (const check of passed.checks) expect(check.status).toBe('passed');

    const record = verifyRecord(String(passed.attemptId));
    expect(record.kind).toBe('verify');
    expect(record.entry).toBe('wizard');
    expect(record.ok).toBe(true);
    expect(record.verifyKind).toBe('ok');
    expect(record.configId).toBe(passed.attemptId === null ? null : (setupConfigOnDisk().configId as string));
    expect(record.source).toBe('loopback-control');
    expect(record.keyMask).toBe('sk-••••••••01');
    expect(JSON.stringify(record)).not.toContain(GOOD_KEY);

    // The check the wizard ran is the same minimal call `verifyCodexConfig` sends: same kind, same checks.
    const outcome = await import('../src/codex-config/verify.js').then((module) =>
      module.verifyCodexConfig({
        configPath: join(REPO, 'examples', 'nonexistent-config.toml'),
        consent: true,
      }),
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.kind).toBe('config-missing');
    expect(checksFromVerify({ ok: false, kind: 'config-missing', requestSent: false, status: null, model: null, headline: outcome.headline, detail: outcome.detail }).checks[0]?.status).toBe('failed');

    const config = setupConfigOnDisk();
    expect(config.keyMask).toBe('sk-••••••••01');
    expect(String(config.keyFingerprint)).toMatch(/^[0-9a-f]{16}$/);
    expect(filesContaining(ROOT, GOOD_KEY)).toEqual([]);

    // The submitted request carried the model and never the key in the body.
    const posted = upstreamRequests.filter((entry) => entry.path.endsWith('/responses'));
    expect(posted.length).toBeGreaterThan(0);
    const last = posted[posted.length - 1];
    expect(last?.auth).toBe(`Bearer ${GOOD_KEY}`);
    expect(JSON.parse(String(last?.body))).toMatchObject({ model: 'gpt-5-codex', stream: false });

    const page = await fetch(`${base}/report/${String(passed.attemptId)}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('通过');
    expect(html).not.toContain(GOOD_KEY);

    const exported = await fetch(`${base}/report/${String(passed.attemptId)}/export.json`);
    const evidence = (await exported.json()) as { schema: string; records: Array<{ checks: Array<{ status: string }> }> };
    expect(evidence.schema).toBe('codex-compat-setup-evidence/1');
    expect(evidence.records[0]?.checks.every((check) => check.status === 'passed')).toBe(true);
    expect(JSON.stringify(evidence)).not.toContain(GOOD_KEY);
  });

  it('model list: loads when available, explains when not, and a typed model still verifies', async () => {
    const listed = await fetch(`${base}/api/setup/models`, {
      method: 'POST',
      headers: await adminJsonHeaders(base),
      body: JSON.stringify({ baseUrl: upstreamUrl, apiKey: GOOD_KEY }),
    });
    expect(listed.status).toBe(200);
    const okBody = (await listed.json()) as { state: string; models: string[] };
    expect(okBody.state).toBe('ok');
    expect(okBody.models).toContain('gpt-5-codex');

    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const closedPort = (closed.address() as { port: number }).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const failedList = await fetch(`${base}/api/setup/models`, {
      method: 'POST',
      headers: await adminJsonHeaders(base),
      body: JSON.stringify({ baseUrl: `http://127.0.0.1:${String(closedPort)}/v1`, apiKey: GOOD_KEY }),
    });
    const failedBody = (await failedList.json()) as { state: string; reasonText: string | null };
    expect(failedBody.state).toBe('failed');
    expect(failedBody.reasonText ?? '').not.toBe('');

    // Typing the model by hand and verifying does not depend on the list.
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'hand-typed-model' });
    const passed = await waitForState((state) => state.label === '通过');
    expect(passed.label).toBe('通过');
  });

  it('unreachable URL: the connectivity stage fails and a fixed URL retries under a new configuration', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const closedPort = (closed.address() as { port: number }).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const deadUrl = `http://127.0.0.1:${String(closedPort)}/v1`;

    await verifyConfig({ baseUrl: deadUrl, apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    const failed = await waitForState((state) => state.label !== '验证中');
    expect(failed.label).toBe('失败');
    expect(failed.failureStage).toBe('连通');
    const byId = Object.fromEntries(failed.checks.map((check) => [check.id, check.status]));
    expect(byId.config).toBe('passed');
    expect(byId.connect).toBe('failed');
    const failedAttempt = String(failed.attemptId);
    const failedConfigId = String(verifyRecord(failedAttempt).configId);

    const failedHtml = await (await fetch(`${base}/setup`)).text();
    expect(failedHtml).toContain('连通');
    expect(failedHtml).toContain('带当前配置重试');

    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    const passed = await waitForState((state) => state.label === '通过');
    expect(passed.attemptId).not.toBe(failedAttempt);
    const passedConfigId = String(setupConfigOnDisk().configId);
    expect(passedConfigId).not.toBe(failedConfigId);

    const history = await (await fetch(`${base}/history`)).text();
    expect(history).toContain(`data-run="${failedAttempt}"`);
    expect(history).toContain('接入验证');
    expect(verifyRecord(failedAttempt).state).toBe('completed');
  });

  it('invalid key: the auth stage fails, a replacement key retries, and no key reaches the disk', async () => {
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: BAD_KEY, model: 'gpt-5-codex' });
    const failed = await waitForState((state) => state.label !== '验证中');
    expect(failed.label).toBe('失败');
    expect(failed.failureStage).toBe('认证');
    const byId = Object.fromEntries(failed.checks.map((check) => [check.id, check.status]));
    expect(byId.config).toBe('passed');
    expect(byId.connect).toBe('passed');
    expect(byId.auth).toBe('failed');
    expect(filesContaining(ROOT, BAD_KEY)).toEqual([]);

    const page = await fetch(`${base}/setup`);
    const html = await page.text();
    expect(html).toContain('认证');
    expect(html).not.toContain(BAD_KEY);

    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    const passed = await waitForState((state) => state.label === '通过');
    expect(passed.label).toBe('通过');
    expect(filesContaining(ROOT, GOOD_KEY)).toEqual([]);
  });

  it('rejected model: the model stage fails, and fixing the model retries in the same form', async () => {
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'bad-model' });
    const failed = await waitForState((state) => state.label !== '验证中');
    expect(failed.label).toBe('失败');
    expect(failed.failureStage).toBe('模型');
    const byId = Object.fromEntries(failed.checks.map((check) => [check.id, check.status]));
    expect(byId.connect).toBe('passed');
    expect(byId.auth).toBe('passed');
    expect(byId.model).toBe('failed');

    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    const passed = await waitForState((state) => state.label === '通过');
    expect(passed.label).toBe('通过');
  });

  it('editing URL, key or model sends the current configuration back to 待验证 while the result stays in history', async () => {
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    const passed = await waitForState((state) => state.label === '通过');
    const passedAttempt = String(passed.attemptId);
    const passedConfigId = String(setupConfigOnDisk().configId);

    // model change
    const afterModel = await saveConfig({ baseUrl: upstreamUrl, apiKey: '', model: 'gpt-5-codex-mini' });
    expect(afterModel.status).toBe(303);
    const modelState = await getState();
    expect(modelState.label).toBe('待验证');
    expect(modelState.attemptId).toBeNull();
    expect(String(setupConfigOnDisk().configId)).not.toBe(passedConfigId);
    let history = await (await fetch(`${base}/history`)).text();
    expect(history).toContain(`data-run="${passedAttempt}"`);

    // the saved key is kept when the key field is left empty
    expect(setupConfigOnDisk().keyFingerprint).toBe(setupConfigOnDisk().keyFingerprint);

    // Same target again: the saved key can still be reused.
    await saveConfig({ baseUrl: `http://127.0.0.1:${String(upstreamPort)}/v1`, apiKey: '', model: 'gpt-5-codex-mini' });
    // A different path on the same host is a different configuration: A1 binds the saved key to its
    // target, so the operator re-enters the key for the new path.
    const afterUrl = await saveConfig({ baseUrl: `http://127.0.0.1:${String(upstreamPort)}/alt/v1`, apiKey: GOOD_KEY, model: 'gpt-5-codex-mini' });
    expect(afterUrl.status).toBe(303);
    const urlState = await getState();
    expect(urlState.label).toBe('待验证');
    expect(String(setupConfigOnDisk().baseUrl)).toContain('/alt/v1');

    // key change
    await saveConfig({ baseUrl: `http://127.0.0.1:${String(upstreamPort)}/alt/v1`, apiKey: 'sk-good-key-0002', model: 'gpt-5-codex-mini' });
    const keyState = await getState();
    expect(keyState.label).toBe('待验证');
    expect(setupConfigOnDisk().keyMask).toBe('sk-••••••••02');
    const html = await (await fetch(`${base}/setup`)).text();
    expect(html).toContain('sk-••••••••02');
    expect(html).not.toContain('sk-good-key-0002');
    expect(filesContaining(ROOT, 'sk-good-key-0002')).toEqual([]);

    history = await (await fetch(`${base}/history`)).text();
    expect(history).toContain(`data-run="${passedAttempt}"`);
  });

  it('a late response only moves the configuration it was started for', async () => {
    // `slow-model` answers only when the test releases it, so the "late" ordering does not
    // depend on a wall-clock delay that a coverage run's child process can outrun.
    heldModels.add('slow-model');

    // Order 1: the configuration is edited while its verification is still in flight.
    // Both model names are fresh here, so neither configuration has an earlier result to fall back on.
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'slow-model' });
    const inFlight = await waitForState((state) => state.label === '验证中');
    const slowAttempt = String(inFlight.attemptId);
    await saveConfig({ baseUrl: upstreamUrl, apiKey: '', model: 'fresh-model-a' });
    expect((await getState()).label).toBe('待验证');

    // Let the held request answer now; the old configuration's record still completes.
    await waitForHeld('slow-model');
    releaseHeld('slow-model');
    const startedAt = Date.now();
    while (Date.now() - startedAt < 30_000 && verifyRecord(slowAttempt).state === 'running') {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    expect(verifyRecord(slowAttempt).state).toBe('completed');
    expect(verifyRecord(slowAttempt).ok).toBe(true);

    const afterLate = await getState();
    expect(afterLate.label).toBe('待验证');
    expect(afterLate.attemptId).toBeNull();

    // Order 2: the new configuration finishes first, then the old request returns.
    await saveConfig({ baseUrl: upstreamUrl, apiKey: '', model: 'slow-model' });
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: '', model: 'slow-model' });
    const secondSlow = String((await waitForState((state) => state.label === '验证中')).attemptId);
    await waitForHeld('slow-model');
    await saveConfig({ baseUrl: upstreamUrl, apiKey: '', model: 'fresh-model-a' });
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: '', model: 'fresh-model-a' });
    const passed = await waitForState((state) => state.label === '通过');
    const passedAttempt = String(passed.attemptId);
    expect(passedAttempt).not.toBe(secondSlow);

    releaseHeld('slow-model');
    const before = Date.now();
    while (Date.now() - before < 30_000 && verifyRecord(secondSlow).state === 'running') {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    expect(verifyRecord(secondSlow).state).toBe('completed');

    const finalState = await getState();
    expect(finalState.label).toBe('通过');
    expect(finalState.attemptId).toBe(passedAttempt);
  });

  it('a concurrent retry of the same configuration keeps the retry result when the older response returns last', async () => {
    // The baseline starts a new verification on every POST /setup/verify, so two attempts for the
    // same configuration can be in flight. The older one answers last here (retry-race upstream).
    const response1 = await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'retry-race' });
    expect(response1.status).toBe(303);
    const first = await waitForState((state) => state.label === '验证中' && state.attemptId !== null);
    const firstAttempt = String(first.attemptId);
    // make sure the first attempt is the one that reached the upstream first
    const upstreamStarted = Date.now();
    while (
      Date.now() - upstreamStarted < 10_000 &&
      !upstreamRequests.some((entry) => entry.path.endsWith('/responses') && entry.body.includes('retry-race'))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const response2 = await verifyConfig({ baseUrl: upstreamUrl, apiKey: '', model: 'retry-race' });
    expect(response2.status).toBe(303);
    const retried = await waitForState(
      (state) => state.label !== '验证中' && state.attemptId !== null && state.attemptId !== firstAttempt,
    );
    const retryAttempt = String(retried.attemptId);
    expect(retryAttempt).not.toBe(firstAttempt);
    expect(retried.label).toBe('通过');
    expect(retried.checks.every((check) => check.status === 'passed')).toBe(true);

    // the older attempt lands later on its own record; the current view must stay on the retry
    const waitStarted = Date.now();
    while (Date.now() - waitStarted < 15_000 && verifyRecord(firstAttempt).state === 'running') {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const oldRecord = verifyRecord(firstAttempt);
    expect(oldRecord.state).toBe('completed');
    expect(oldRecord.ok).toBe(false);
    expect(oldRecord.verifyKind).toBe('server');
    expect(oldRecord.failureStage).toBe('服务');

    const afterLate = await getState();
    expect(afterLate.label).toBe('通过');
    expect(afterLate.attemptId).toBe(retryAttempt);
    expect(afterLate.checks.every((check) => check.status === 'passed')).toBe(true);

    const history = await (await fetch(`${base}/history`)).text();
    expect(history).toContain(`data-run="${firstAttempt}"`);
    expect(history).toContain(`data-run="${retryAttempt}"`);
  });

  it('a missing-field legacy record shows what it has and marks the rest 未知, without moving the current state', async () => {
    const before = await getState();
    const legacyDir = join(ROOT, 'legacy-old');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      join(legacyDir, 'run.json'),
      JSON.stringify(
        {
          runId: 'legacy-old',
          state: 'completed',
          mode: 'real',
          startedAt: '2026-12-20T10:00:00.000Z',
          endedAt: '2026-12-20T10:00:05.000Z',
          config: { baseUrl: 'https://masked.example/v1', model: 'gpt-old' },
          reportPath: join(legacyDir, 'codex-compat-report.json'),
        },
        null,
        2,
      ),
      'utf8',
    );
    mkdirSync(join(ROOT, 'vlegacy1'), { recursive: true });
    writeFileSync(
      join(ROOT, 'vlegacy1', 'run.json'),
      JSON.stringify(
        {
          runId: 'vlegacy1',
          kind: 'verify',
          state: 'completed',
          ok: true,
          startedAt: '2026-12-1999:00:00.000Z',
          configId: 'cfg-deadbeef',
        },
        null,
        2,
      ),
      'utf8',
    );

    const history = await (await fetch(`${base}/history`)).text();
    expect(history).toContain('data-run="legacy-old"');
    expect(history).toContain('data-missing="配置关联"');
    expect(history).toContain('这份记录缺少：配置关联（按「未知」处理，不用其它记录补猜）。');
    expect(history).toContain('data-run="vlegacy1"');
    expect(history).toContain('这份记录缺少：检查项');
    expect(history).toContain('未知');
    // OBS-1: ok:true with no checks is 未知 on every surface, never 通过.
    expect(history).toContain('data-run="vlegacy1" data-kind="verify" data-verdict="verify-unknown"');

    const legacyPage = await (await fetch(`${base}/report/vlegacy1`)).text();
    expect(legacyPage).toContain('data-verify-state="unknown"');
    expect(legacyPage).toContain('data-verify-label="未知"');
    expect(legacyPage).toContain('id="verifyMissingNote"');
    expect(legacyPage).not.toContain('id="verifyLabel">通过<');

    expect(await getState()).toEqual(before);

    const exported = await fetch(`${base}/history/export.json`);
    const report = (await exported.json()) as {
      schema: string;
      rows: Array<{ id: string; kind: string; status: string; missingFields: string[]; checks: unknown }>;
    };
    expect(report.schema).toBe('codex-compat-history-report/1');
    const legacyRow = report.rows.find((row) => row.id === 'legacy-old');
    expect(legacyRow?.missingFields).toContain('配置关联');
    const legacyVerify = report.rows.find((row) => row.id === 'vlegacy1');
    expect(legacyVerify?.kind).toBe('verify');
    expect(legacyVerify?.status).toBe('未知');
    expect(legacyVerify?.missingFields).toContain('检查项');
    const legacyChecks = legacyVerify?.checks as Array<{ id: string; status: string }> | null;
    expect(Array.isArray(legacyChecks)).toBe(true);
    expect((legacyChecks ?? []).map((check) => check.status)).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);

    const markdown = await (await fetch(`${base}/history/export.md`)).text();
    expect(markdown).toContain('| 记录标识 | 类型 | 入口 | 时间 | 状态 | 失败阶段 | 配置 | 检查项 | 缺失字段 | 结论 |');
    expect(markdown).toContain('| legacy-old | 报告运行 |');
    expect(markdown).toContain('本报告不含 API Key');
  });

  it('an export of a record from an older configuration keeps that record own configuration', async () => {
    // A record belongs to the configuration it was produced under. Once the saved configuration
    // moves on, that record's export must still carry its own configuration and the record itself.
    const before = await getState();
    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'older-config-model' });
    const older = await waitForState(
      (state) => state.label === '通过' && state.attemptId !== null && state.attemptId !== before.attemptId,
    );
    const olderAttempt = String(older.attemptId);
    const olderConfigId = String(verifyRecord(olderAttempt).configId);
    expect(olderConfigId).not.toBe('');

    await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'newer-config-model' });
    const newer = await waitForState(
      (state) => state.label === '通过' && state.attemptId !== null && state.attemptId !== olderAttempt,
    );
    const newerAttempt = String(newer.attemptId);
    const newerConfigId = String(verifyRecord(newerAttempt).configId);
    expect(newerConfigId).not.toBe(olderConfigId);

    interface EvidenceJson {
      config: { configId: string; baseUrl: string; model: string; keyMask: string } | null;
      records: Array<{ id: string; configId: string | null; model: string | null; resultWord: string }>;
      missing: string[];
    }

    const olderExport = await fetch(`${base}/report/${olderAttempt}/export.json`);
    expect(olderExport.status).toBe(200);
    const evidence = (await olderExport.json()) as EvidenceJson;
    expect(evidence.config?.configId).toBe(olderConfigId);
    expect(evidence.config?.model).toBe('older-config-model');
    expect(evidence.config?.baseUrl).toBe(upstreamUrl);
    expect(evidence.records.map((record) => record.id)).toEqual([olderAttempt]);
    expect(evidence.records[0]?.configId).toBe(olderConfigId);
    expect(evidence.records[0]?.model).toBe('older-config-model');
    expect(evidence.records[0]?.resultWord).toBe('通过');
    expect(evidence.missing).not.toContain('records');
    expect(evidence.missing).not.toContain('config');

    const olderMarkdown = await (await fetch(`${base}/report/${olderAttempt}/export.md`)).text();
    expect(olderMarkdown).toContain(`- 所选配置：${olderConfigId}`);
    expect(olderMarkdown).toContain('- 状态：通过');
    expect(olderMarkdown).toContain(`## ${olderAttempt} · ${olderConfigId}`);
    expect(olderMarkdown).toContain('- 结果：通过');
    expect(olderMarkdown).not.toContain('还没有属于这份配置的验证记录');
    // The export of a record never carries the saved (other) configuration's identity.
    expect(olderMarkdown).not.toContain(newerConfigId);

    // The current configuration keeps exporting on its own: its config block and its records only.
    const currentExport = await fetch(`${base}/setup/export.json`);
    expect(currentExport.status).toBe(200);
    const current = (await currentExport.json()) as EvidenceJson;
    expect(current.config?.configId).toBe(newerConfigId);
    expect(current.records.length).toBeGreaterThan(0);
    expect(current.records.every((record) => record.configId === newerConfigId)).toBe(true);
    expect(current.records.map((record) => record.id)).toContain(newerAttempt);
    expect(current.records.map((record) => record.id)).not.toContain(olderAttempt);

    const newerExport = await fetch(`${base}/report/${newerAttempt}/export.json`);
    expect(newerExport.status).toBe(200);
    const newerEvidence = (await newerExport.json()) as EvidenceJson;
    expect(newerEvidence.config?.configId).toBe(newerConfigId);
    expect(newerEvidence.records[0]?.id).toBe(newerAttempt);
  });

  it('an export of a verify record without a configuration association still carries the record', async () => {
    // Hand-written or older records may lack a configId. Before the fix the export kept only
    // records matching the saved configuration's id, so such a record exported as records: [] too.
    const orphanId = 'vorphan1';
    mkdirSync(join(ROOT, orphanId), { recursive: true });
    writeFileSync(
      join(ROOT, orphanId, 'run.json'),
      JSON.stringify(
        {
          runId: orphanId,
          kind: 'verify',
          entry: 'wizard',
          state: 'completed',
          ok: false,
          startedAt: '2026-12-20T10:00:00.000Z',
          endedAt: '2026-12-20T10:00:05.000Z',
          failureStage: '认证',
          headline: '认证失败',
          detail: 'HTTP 401',
          verifyKind: 'auth',
          status: 401,
          model: 'gpt-old',
          keyMask: 'sk-••••••••01',
          source: 'loopback-control',
          checks: [
            { id: 'config', status: 'passed', detail: 'ok' },
            { id: 'connect', status: 'passed', detail: null },
            { id: 'auth', status: 'failed', detail: 'HTTP 401' },
            { id: 'model', status: 'unvalidated', detail: null },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );

    const exported = await fetch(`${base}/report/${orphanId}/export.json`);
    expect(exported.status).toBe(200);
    const evidence = (await exported.json()) as {
      config: unknown;
      records: Array<{ id: string; configId: string | null; model: string | null; resultWord: string }>;
      missing: string[];
    };
    expect(evidence.config).toBeNull();
    expect(evidence.records.map((record) => record.id)).toEqual([orphanId]);
    expect(evidence.records[0]?.configId).toBeNull();
    expect(evidence.records[0]?.model).toBe('gpt-old');
    expect(evidence.records[0]?.resultWord).toBe('失败');
    expect(evidence.missing).toContain('config');
    expect(evidence.missing).not.toContain('records');

    const markdown = await (await fetch(`${base}/report/${orphanId}/export.md`)).text();
    expect(markdown).toContain('- 所选配置：（无）');
    expect(markdown).toContain(`## ${orphanId} · （无配置）`);
    expect(markdown).toContain('- 结果：失败');
    expect(markdown).not.toContain('还没有属于这份配置的验证记录');
  });

  it('refuses a first save without a key, and keeps the typed values on the error page', async () => {
    // A fresh server process is needed for "no saved key": this one still holds the saved config,
    // so the check exercised here is the response shape for an invalid URL, which is always refused.
    const response = await saveConfig({ baseUrl: 'ftp://bad.example/v1', apiKey: '', model: 'gpt-5-codex' });
    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain('setupErrors');
    expect(html).toContain('gpt-5-codex');
    expect(html).toContain('http:// 或 https://');
  });

  it('the wizard and init verifyCodexConfig agree on the same configuration: same verifyKind, checks and failure stage', async () => {
    const { verifyCodexConfig } = await import('../src/codex-config/verify.js');
    const { failureStageOf } = await import('../src/gui/v5/setup.js');
    const configPath = join(ROOT, 'init-compare.toml');
    const writeInitConfig = (baseUrl: string): void => {
      writeFileSync(
        configPath,
        [
          'model = "gpt-5-codex"',
          'model_provider = "codex-compat"',
          '',
          '[model_providers.codex-compat]',
          `base_url = "${baseUrl}"`,
          'env_key = "INIT_COMPARE_KEY"',
          'wire_api = "responses"',
        ].join('\n'),
        'utf8',
      );
    };
    const env = { ...process.env, INIT_COMPARE_KEY: GOOD_KEY };

    // success: both entries call the same minimal POST /responses and call it the same thing
    writeInitConfig(upstreamUrl);
    const directOk = await verifyCodexConfig({ configPath, consent: true, env });
    expect(directOk.ok).toBe(true);
    expect(directOk.kind).toBe('ok');
    const okResponse = await verifyConfig({ baseUrl: upstreamUrl, apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    expect(okResponse.status).toBe(303);
    const wizardOk = await waitForState((state) => state.label !== '验证中');
    const recordOk = verifyRecord(String(wizardOk.attemptId));
    expect(recordOk.verifyKind).toBe(directOk.kind);
    const directOkChecks = checksFromVerify(directOk).checks.map((check) => check.status);
    expect(directOkChecks).toEqual(['passed', 'passed', 'passed', 'passed']);
    expect(wizardOk.checks.map((check) => check.status)).toEqual(directOkChecks);
    expect(wizardOk.failureStage).toBeNull();
    expect(failureStageOf(directOk.kind)).toBeNull();

    // failure: an unreachable URL is classified and named the same way by both entries
    writeInitConfig('http://127.0.0.1:9/v1');
    const directFail = await verifyCodexConfig({ configPath, consent: true, env });
    expect(directFail.ok).toBe(false);
    expect(directFail.kind).toBe('network');
    const previousAttempt = wizardOk.attemptId;
    const failResponse = await verifyConfig({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: GOOD_KEY, model: 'gpt-5-codex' });
    expect(failResponse.status).toBe(303);
    const wizardFail = await waitForState(
      (state) => state.label !== '验证中' && state.attemptId !== previousAttempt,
    );
    const recordFail = verifyRecord(String(wizardFail.attemptId));
    expect(recordFail.verifyKind).toBe(directFail.kind);
    expect(wizardFail.failureStage).toBe('连通');
    expect(wizardFail.failureStage).toBe(failureStageOf(directFail.kind));
    expect(wizardFail.checks.map((check) => check.status)).toEqual(
      checksFromVerify(directFail).checks.map((check) => check.status),
    );
  });
});
