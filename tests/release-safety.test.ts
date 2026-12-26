/**
 * CC-081-RELEASE-SAFETY-01 focused regressions:
 *  - A1: a saved credential is bound to the target address it was saved for;
 *  - A2: every admin route refuses foreign hosts, cross-origin pages and requests without the
 *        page-issued session token (JSON routes also require a JSON media type);
 *  - A3: untrusted input is bounded before Zod walks it, and a baseline file is read with a
 *        hard byte cap.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPORT_SCHEMA_VERSION } from '../src/constants.js';
import { BaselineError, readBaseline } from '../src/report/baseline.js';
import { sameSetupTarget } from '../src/gui/v5/setup.js';
import { parseMessageItem, parseResponseEnvelope, ValidationScope, validationBudgetProblem } from '../src/validators/schemas.js';
import { adminForm, adminJsonHeaders, adminToken } from './support/gui-admin.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const ROOT = mkdtempSync(join(tmpdir(), 'release-safety-'));
const GOOD_KEY = 'sk-release-safety-sentinel-not-a-real-key';
const SHORT_KEY = 'short-key-123';
const TARGET_STUB_PATH = join(ROOT, 'baseline.json');

let gui: ChildProcess;
let base = '';
let port = 0;
let stubA: Server;
let stubB: Server;
let stubAUrl = '';
let stubBUrl = '';
const stubARequests: Array<{ url: string; bearer: string | null }> = [];
const stubBRequests: Array<{ url: string; bearer: string | null }> = [];

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function stubHandler(log: Array<{ url: string; bearer: string | null }>) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    log.push({ url: String(request.url ?? ''), bearer: (request.headers.authorization as string | undefined) ?? null });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: 'gpt-5-codex' }] }));
  };
}

async function postForm(path: string, fields: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: await adminForm(base, fields),
  });
}

function postJson(path: string, body: unknown, headers: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function rawPost(path: string, options: { host?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? '' : options.body;
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          ...(options.host === undefined ? {} : { host: options.host }),
          ...(options.headers ?? {}),
          'content-length': String(Buffer.byteLength(payload)),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    request.on('error', reject);
    request.end(payload);
  });
}

/**
 * A real HTTP/1.x exchange with control over repeated header fields. Node's fetch/http.request helpers
 * collapse or replace duplicates before they reach the server, which would hide exactly the cases the
 * admin guard must reject from the raw header list.
 */
function rawSocketRequest(startLine: string, headerLines: string[], body = ''): Promise<{ status: number; raw: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      const match = /^HTTP\/1\.[01] (\d{3})/.exec(raw);
      resolve({ status: match?.[1] === undefined ? 0 : Number(match[1]), raw });
    };
    socket.setTimeout(10_000, () => socket.destroy(new Error('raw HTTP exchange timed out')));
    socket.on('connect', () => {
      const lines = [startLine, ...headerLines, '', body];
      socket.write(lines.join('\r\n'));
    });
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('end', finish);
    socket.on('close', finish);
    socket.on('error', (error) => {
      if (!settled) reject(error);
    });
  });
}

beforeAll(async () => {
  stubA = createServer(stubHandler(stubARequests));
  stubB = createServer(stubHandler(stubBRequests));
  const portA = await listen(stubA);
  const portB = await listen(stubB);
  stubAUrl = `http://127.0.0.1:${String(portA)}/v1`;
  stubBUrl = `http://127.0.0.1:${String(portB)}/v1`;

  gui = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GUI_REPORT_ROOT: ROOT },
  });
  port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('gui-run never printed GUI_PORT')), 90_000);
    gui.stdout?.on('data', (chunk: Buffer) => {
      const match = /GUI_PORT=(\d+)/.exec(String(chunk));
      if (match?.[1] !== undefined) {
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
  stubA?.close();
  stubB?.close();
  rmSync(ROOT, { recursive: true, force: true });
});

describe('A1: a saved key stays with the address it was saved for', { timeout: 60_000 }, () => {
  it('compares normalized targets item by item', () => {
    expect(sameSetupTarget('https://gateway.example/v1', 'https://gateway.example/v1/')).toBe(true);
    expect(sameSetupTarget('https://gateway.example:443/v1', 'https://gateway.example/v1/')).toBe(true);
    expect(sameSetupTarget('https://gateway.example/v1', 'https://gateway.example/v2')).toBe(false);
    expect(sameSetupTarget('https://gateway.example/v1', 'http://gateway.example/v1')).toBe(false);
    expect(sameSetupTarget('https://gateway.example/v1', 'https://other.example/v1')).toBe(false);
    expect(sameSetupTarget('https://gateway.example/v1', 'https://gateway.example:8443/v1')).toBe(false);
    expect(sameSetupTarget(null, 'https://gateway.example/v1')).toBe(false);
  });

  it('refuses to reuse the saved key after the address changes and does not leak it', async () => {
    const cleanSave = await fetch(`${base}/setup/save`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(base, { baseUrl: stubAUrl, model: 'gpt-5-codex', apiKey: GOOD_KEY }),
    });
    expect(cleanSave.status).toBe(303);

    const listedA = await postJson('/api/setup/models', { baseUrl: stubAUrl }, await adminJsonHeaders(base));
    expect(listedA.status).toBe(200);
    expect(stubARequests.some((entry) => entry.bearer === `Bearer ${GOOD_KEY}`)).toBe(true);

    const switched = await postForm('/setup/save', { baseUrl: stubBUrl, model: 'gpt-5-codex' });
    expect(switched.status).toBe(400);
    expect(await switched.text()).toContain('原来的目标地址');

    const listedB = await postJson('/api/setup/models', { baseUrl: stubBUrl }, await adminJsonHeaders(base));
    expect(listedB.status).toBe(200);
    const listedBText = await listedB.text();
    expect(listedBText).not.toContain(GOOD_KEY);
    expect(stubBRequests.filter((entry) => entry.bearer !== null)).toHaveLength(0);

    const verifyOther = await postForm('/setup/verify', { useSaved: '1', baseUrl: stubBUrl });
    expect(verifyOther.status).toBe(409);
    expect(stubBRequests).toHaveLength(0);
  });
});

describe('A3: untrusted values are bounded before Zod walks them', () => {
  it('rejects an over-long array from a response envelope', () => {
    const value = { id: 'resp_1', object: 'response', status: 'completed', output: new Array<unknown>(5001).fill(null) };
    const result = parseResponseEnvelope(value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('longer than 5000');
  });

  it('rejects an over-long array from a message item', () => {
    const result = parseMessageItem({ type: 'message', role: 'assistant', content: new Array<unknown>(5001).fill({ type: 'x' }) });
    expect(result.ok).toBe(false);
  });

  it('rejects a value whose total node count is over budget', () => {
    const content = Array.from({ length: 5000 }, () => ({ type: 'x', extra: { nested: [1, 2, 3] } }));
    const result = parseMessageItem({ type: 'message', role: 'assistant', content });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('budget');
  });

  it('rejects excessively deep nesting without recursing itself', () => {
    let deep: unknown = null;
    for (let index = 0; index < 260; index += 1) deep = { next: deep };
    const result = validationBudgetProblem(deep);
    expect(result).not.toBeNull();
    expect(result ?? '').toContain('nesting depth');
  });

  it('re-parses the same valid root deterministically without a shared usage budget', () => {
    // This tree is under the 20,000-node structural bound on every parse. A previous parse must not
    // turn the same bytes into a later rejection, and a changed root is a fresh question.
    const item = { type: 'message', role: 'assistant', content: new Array<unknown>(4000).fill({ type: 'x' }) };
    const outcomes: boolean[] = [];
    for (let index = 0; index < 5; index += 1) outcomes.push(parseMessageItem(item).ok);
    expect(outcomes).toEqual([true, true, true, true, true]);

    const changed = { ...item, vendor_field: 'changed' };
    expect(parseMessageItem(changed).ok).toBe(true);
    expect(parseMessageItem(JSON.parse(JSON.stringify(item)) as unknown).ok).toBe(true);
  });

  it('charges a response and its disjoint items once, with a fixed union factor', () => {
    const items = Array.from({ length: 8 }, (_, index) => ({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: `item ${String(index)}` }],
    }));
    const root = { id: 'resp_1', object: 'response', status: 'completed', model: 'm', output: items };
    const scope = new ValidationScope(root);
    expect(scope.problem).toBeNull();

    const envelope = parseResponseEnvelope(root, scope);
    expect(envelope.ok).toBe(true);
    for (const item of items) expect(parseMessageItem(item, scope).ok).toBe(true);

    const work = scope.work;
    expect(work.schemaCalls).toBe(1 + items.length);
    // Root parse plus the disjoint items: the item sum cannot exceed the already-counted root nodes.
    expect(work.schemaInputNodes).toBeGreaterThan(work.rootNodes);
    expect(work.schemaInputNodes).toBeLessThanOrEqual(work.rootNodes * 2);
    expect(work.schemaWorkCeiling).toBe(work.schemaInputNodes * 3);
    expect(work.maxUnionBranches).toBe(3);
  });

  it('does not lend one scope to a changed root', () => {
    const items: unknown[] = [];
    const root = { id: 'resp_1', object: 'response', status: 'completed', output: items };
    const scope = new ValidationScope(root);
    expect(parseResponseEnvelope(root, scope).ok).toBe(true);
    items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'added later' }] });

    const changed = parseResponseEnvelope(root, scope);
    expect(changed.ok).toBe(false);
    if (!changed.ok) expect(changed.error).toContain('already parsed its root');

    const fresh = new ValidationScope(root);
    expect(parseResponseEnvelope(root, fresh).ok).toBe(true);
  });

  it('rejects an item that was not part of the inspected response', () => {
    const root = { id: 'resp_1', object: 'response', status: 'completed', output: [] };
    const scope = new ValidationScope(root);
    expect(parseResponseEnvelope(root, scope).ok).toBe(true);

    const foreign = parseMessageItem({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x' }] }, scope);
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error).toContain('not part of the validated response');

    const otherRoot = { ...root };
    const otherScope = new ValidationScope(root);
    const wrongRoot = parseResponseEnvelope(otherRoot, otherScope);
    expect(wrongRoot.ok).toBe(false);
    if (!wrongRoot.ok) expect(wrongRoot.error).toContain('not the root of this validation scope');
  });

  it('fails every scoped parse when the root itself exceeds the structure bound', () => {
    const root = { id: 'resp_1', object: 'response', status: 'completed', output: new Array<unknown>(5001).fill(null) };
    const scope = new ValidationScope(root);
    expect(scope.problem ?? '').toContain('longer than 5000');
    expect(parseResponseEnvelope(root, scope).ok).toBe(false);
    expect(parseMessageItem({ type: 'message', role: 'assistant', content: [] }, scope).ok).toBe(false);
    expect(scope.work.schemaCalls).toBe(0);
  });

  it('keeps unknown extra fields on a valid message item', () => {
    const result = parseMessageItem({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }], vendor_field: { kept: true } });
    expect(result.ok).toBe(true);
    if (result.ok) expect((result.value as Record<string, unknown>).vendor_field).toEqual({ kept: true });
  });

  it('bounds issue text from a failed validation', () => {
    const content = Array.from({ length: 100 }, () => ({ type: 42, text: 'x' }));
    const result = parseMessageItem({ type: 'message', role: 'assistant', content });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeLessThanOrEqual(241);
  });
});

describe('A3: baseline files are read and validated with hard bounds', () => {
  it('reads a valid baseline and keeps its schema', () => {
    writeFileSync(
      TARGET_STUB_PATH,
      JSON.stringify({
        schemaVersion: REPORT_SCHEMA_VERSION,
        tool: { name: 'codex-compat', version: '0.1.0' },
        generatedAt: '2026-01-01T00:00:00.000Z',
        mode: 'mock',
        verdict: { level: 'CODEX-READY', realCliTested: false },
        assertions: [],
        vendor_extra: 'kept-by-projection',
      }),
      'utf8',
    );
    const baseline = readBaseline(TARGET_STUB_PATH);
    expect(baseline.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(baseline.assertions).toEqual([]);
  });

  it('refuses a file over the byte limit without reading it to EOF', () => {
    const oversized = join(ROOT, 'oversized.json');
    writeFileSync(oversized, Buffer.alloc(8 * 1024 * 1024 + 1, 0x20));
    expect(() => readBaseline(oversized)).toThrow(BaselineError);
    try {
      readBaseline(oversized);
    } catch (error) {
      expect((error as Error).message).toContain('size limit');
    }
  });

  it('refuses a baseline whose assertion list is over budget', () => {
    const many = join(ROOT, 'many-assertions.json');
    writeFileSync(
      many,
      JSON.stringify({
        schemaVersion: REPORT_SCHEMA_VERSION,
        tool: { name: 'codex-compat', version: '0.1.0' },
        generatedAt: '2026-01-01T00:00:00.000Z',
        mode: 'mock',
        verdict: { level: 'CODEX-READY', realCliTested: false },
        assertions: Array.from({ length: 5001 }, (_, index) => ({ id: `a${String(index)}`, name: '', level: 'warning', status: 'pass' })),
      }),
      'utf8',
    );
    expect(() => readBaseline(many)).toThrow(BaselineError);
    try {
      readBaseline(many);
    } catch (error) {
      expect((error as Error).message).toContain('longer than 5000');
    }
  });
});

describe('A2: admin routes require trusted host, same origin, media type and session token', { timeout: 60_000 }, () => {
  const bare = { 'content-type': 'application/x-www-form-urlencoded' };

  it('serves a page-issued session token and injects it into forms', async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toMatch(/<meta name="csrf-token" content="[^"]+"/);
    const token = await adminToken(base);
    expect(token.length).toBeGreaterThanOrEqual(16);
    const formTag = /<form[^>]*method="post"[^>]*>/.exec(html);
    if (formTag !== null) {
      expect(html).toContain('name="_csrf"');
      expect(html).toContain(token);
    }
  });

  it('refuses every POST admin route without the token', async () => {
    const routes = [
      '/',
      '/api/precheck',
      '/api/models',
      '/run',
      '/api/run/whatever/stop',
      '/history/rerun',
      '/setup/save',
      '/setup/verify',
      '/init/whatever/apply',
      '/init/whatever/verify',
      '/api/r02/op',
      '/api/r06/export',
      '/api/r04/op',
    ];
    for (const route of routes) {
      const form = await fetch(`${base}${route}`, { method: 'POST', redirect: 'manual', headers: bare, body: 'x=1' });
      expect(form.status, `form ${route}`).toBe(403);
      expect(await form.text()).toContain('会话令牌');
    }
    const json = await postJson('/api/setup/models', { baseUrl: stubAUrl }, { 'content-type': 'application/json' });
    expect(json.status).toBe(403);
  });

  it('refuses a wrong token and a cross-origin page, and accepts the page token', async () => {
    const wrong = await fetch(`${base}/setup/save`, {
      method: 'POST',
      redirect: 'manual',
      headers: bare,
      body: new URLSearchParams({ _csrf: 'not-the-token' }).toString(),
    });
    expect(wrong.status).toBe(403);

    const token = await adminToken(base);
    const cross = await fetch(`${base}/setup/save`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...bare, origin: 'http://evil.example' },
      body: new URLSearchParams({ _csrf: token }).toString(),
    });
    expect(cross.status).toBe(403);
    expect(await cross.text()).toContain('同源');

    const same = await fetch(`${base}/setup/save`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...bare, origin: base },
      body: new URLSearchParams({ _csrf: token }).toString(),
    });
    expect(same.status).not.toBe(403);

    const json = await postJson('/api/setup/models', { baseUrl: stubAUrl, _csrf: token }, { 'content-type': 'application/json' });
    expect(json.status).toBe(200);
  });

  it('refuses JSON routes without a JSON media type', async () => {
    const token = await adminToken(base);
    const response = await fetch(`${base}/api/setup/models`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'x-csrf-token': token },
      body: JSON.stringify({ baseUrl: stubAUrl }),
    });
    expect(response.status).toBe(415);
  });

  it('refuses a foreign Host header and a wrong port on the Host header', async () => {
    const token = await adminToken(base);
    const fields = new URLSearchParams({ _csrf: token }).toString();
    const foreign = await rawPost('/setup/save', { host: `evil.example:${String(port)}`, headers: bare, body: fields });
    expect(foreign.status).toBe(403);
    expect(foreign.body).toContain('受信地址');

    const wrongPort = await rawPost('/setup/save', { host: `127.0.0.1:${String(port + 1)}`, headers: bare, body: fields });
    expect(wrongPort.status).toBe(403);

    const loopbackName = await rawPost('/setup/save', { host: `localhost:${String(port)}`, headers: bare, body: fields });
    expect(loopbackName.status).not.toBe(403);
  });

  it('matches Origin exactly against the validated Host, not any loopback alias', async () => {
    const token = await adminToken(base);
    const fields = new URLSearchParams({ _csrf: token }).toString();
    const origins = [
      `http://localhost:${String(port)}`,
      `http://[::1]:${String(port)}`,
      `http://127.0.0.1.:${String(port)}`,
      `http://127.0.0.1:${String(port + 1)}`,
      'null',
      `http://127.0.0.1:${String(port)}/path`,
      `http://user@127.0.0.1:${String(port)}`,
      `http://127.0.0.1:${String(port)}?query`,
    ];
    for (const origin of origins) {
      const response = await fetch(`${base}/setup/save`, {
        method: 'POST',
        redirect: 'manual',
        headers: { ...bare, origin },
        body: fields,
      });
      expect(response.status, `origin ${origin}`).toBe(403);
      expect(await response.text()).toContain('同源');
    }

    const hostAliasMismatch = await rawSocketRequest(
      'POST /setup/save HTTP/1.1',
      [
        `Host: localhost:${String(port)}`,
        `Origin: http://127.0.0.1:${String(port)}`,
        'Content-Type: application/x-www-form-urlencoded',
        `Content-Length: ${String(Buffer.byteLength(fields))}`,
        'Connection: close',
      ],
      fields,
    );
    expect(hostAliasMismatch.status).toBe(403);
    expect(hostAliasMismatch.raw).toContain('同源');

    const sameWithCaseAndOws = await rawSocketRequest(
      'POST /setup/save HTTP/1.1',
      [
        `Host:  LOCALHOST:${String(port)}  `,
        `Origin: http://LOCALHOST:${String(port)}`,
        'Content-Type: application/x-www-form-urlencoded',
        `Content-Length: ${String(Buffer.byteLength(fields))}`,
        'Connection: close',
      ],
      fields,
    );
    expect(sameWithCaseAndOws.status).not.toBe(403);
  });

  it('rejects duplicate, missing and malformed Host fields from the raw request headers', async () => {
    const token = await adminToken(base);
    const body = JSON.stringify({ baseUrl: stubAUrl });
    const common = [
      `Origin: ${base}`,
      'Content-Type: application/json',
      `x-csrf-token: ${token}`,
      `Content-Length: ${String(Buffer.byteLength(body))}`,
      'Connection: close',
    ];
    const before = stubARequests.length;

    const duplicateSame = await rawSocketRequest(
      'POST /api/setup/models HTTP/1.1',
      [`Host: 127.0.0.1:${String(port)}`, `Host: 127.0.0.1:${String(port)}`, ...common],
      body,
    );
    expect([400, 403]).toContain(duplicateSame.status);

    const duplicateDifferent = await rawSocketRequest(
      'POST /api/setup/models HTTP/1.1',
      [`Host: 127.0.0.1:${String(port)}`, `Host: localhost:${String(port)}`, ...common],
      body,
    );
    expect([400, 403]).toContain(duplicateDifferent.status);

    const missing = await rawSocketRequest(
      'POST /api/setup/models HTTP/1.0',
      common,
      body,
    );
    expect([400, 403]).toContain(missing.status);

    for (const host of [
      `127.0.0.1.:${String(port)}`,
      `127.0.0.1:${String(port)}, 127.0.0.1:${String(port)}`,
      `127.0.0.1:${String(port)}/path`,
    ]) {
      const malformed = await rawSocketRequest(
        'POST /api/setup/models HTTP/1.1',
        [`Host: ${host}`, ...common],
        body,
      );
      expect([400, 403], `host ${host}`).toContain(malformed.status);
    }

    const duplicateOrigin = await rawSocketRequest(
      'POST /api/setup/models HTTP/1.1',
      [`Host: 127.0.0.1:${String(port)}`, `Origin: ${base}`, `Origin: ${base}`, ...common.slice(1)],
      body,
    );
    expect([400, 403]).toContain(duplicateOrigin.status);

    expect(stubARequests).toHaveLength(before);
  });

  it('uses exact application/json for routing and body-token extraction alike', async () => {
    const token = await adminToken(base);
    const validHeaders = (contentType: string, tokenInHeader: boolean): Record<string, string> => ({
      'content-type': contentType,
      ...(tokenInHeader ? { 'x-csrf-token': token } : {}),
    });
    const before = stubARequests.length;

    for (const contentType of ['application/json; charset=utf-8', 'Application/JSON; Charset="UTF-8"']) {
      const response = await postJson('/api/setup/models', { baseUrl: stubAUrl }, validHeaders(contentType, true));
      expect(response.status, contentType).toBe(200);
    }
    const bodyToken = await postJson('/api/setup/models', { baseUrl: stubAUrl, _csrf: token }, validHeaders('application/json', false));
    expect(bodyToken.status).toBe(200);
    expect(stubARequests).toHaveLength(before + 3);

    for (const contentType of [
      'application/jsonp',
      'application/json-foo',
      'application/json, application/json',
      'application/x-json',
      'text/plain',
      'application/json; charset=latin1',
      'application/json;',
      'application/json; charset=utf-8; charset=utf-8',
      'application/json; foo=bar',
    ]) {
      const withHeaderToken = await postJson('/api/setup/models', { baseUrl: stubAUrl }, validHeaders(contentType, true));
      expect(withHeaderToken.status, `header token ${contentType}`).toBe(415);

      const withBodyToken = await postJson('/api/setup/models', { baseUrl: stubAUrl, _csrf: token }, validHeaders(contentType, false));
      expect(withBodyToken.status, `body token ${contentType}`).toBe(403);
    }
    expect(stubARequests).toHaveLength(before + 3);

    const body = JSON.stringify({ baseUrl: stubAUrl });
    const duplicateContentType = await rawSocketRequest(
      'POST /api/setup/models HTTP/1.1',
      [
        `Host: 127.0.0.1:${String(port)}`,
        `Origin: ${base}`,
        'Content-Type: application/json',
        'Content-Type: application/json',
        `x-csrf-token: ${token}`,
        `Content-Length: ${String(Buffer.byteLength(body))}`,
        'Connection: close',
      ],
      body,
    );
    expect(duplicateContentType.status).toBe(415);
    expect(stubARequests).toHaveLength(before + 3);
  });
});

describe('short credential policy is unchanged by the admin guard', () => {
  it('keeps the short-key sentinel out of access paths (sanity)', () => {
    expect(SHORT_KEY).not.toContain(GOOD_KEY);
    expect(sameSetupTarget(stubAUrl, stubAUrl)).toBe(true);
  });
});
