/**
 * 0.7 work order: the compatibility detection UI lands on the product.
 *
 * Three protocols are named on the first screen: OpenAI Responses (the existing full
 * detector), OpenAI Chat Completions and Anthropic Messages (one minimal live text
 * probe each). This file pins the probe contract, the result model's protocol rows
 * and the way the three pages present them. The probe talks to a loopback stub only;
 * no real external request is made here.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeProtocol, probeProtocols, protocolEndpoint } from '../src/gui/v5/protocol-probe.js';
import type { V5ProtocolProbe } from '../src/gui/v5/protocol-probe.js';
import { buildV5Result } from '../src/gui/v5/result.js';
import { renderV5DetectPage, renderV5ResultPage, renderV5RunPage, type V5DetectOptions } from '../src/gui/v5/render.js';
import { V5_STRINGS } from '../src/gui/v5/strings.js';

const CSS = readFileSync('src/gui/shared/v5.css', 'utf8');
const PASS_REPORT = JSON.parse(readFileSync('examples/verdicts/pass/report.json', 'utf8')) as Record<string, unknown>;
const FAIL_REPORT = JSON.parse(readFileSync('examples/verdicts/fail-no-tools/report.json', 'utf8')) as Record<string, unknown>;

/** The same example report, marked as a live-endpoint run so it passes the "not a demo" gate. */
function liveReport(report: Record<string, unknown>): Record<string, unknown> {
  const verdict = { ...((report.verdict as Record<string, unknown>) ?? {}) };
  verdict.source = 'live';
  verdict.level = 'RESPONSES-COMPATIBLE';
  verdict.incomplete = false;
  return { ...report, verdict };
}

function mockReport(report: Record<string, unknown>): Record<string, unknown> {
  const verdict = { ...((report.verdict as Record<string, unknown>) ?? {}) };
  verdict.source = 'mock';
  return { ...report, verdict };
}

function detectOptions(): V5DetectOptions {
  return {
    css: CSS,
    runId: 'probe',
    runAction: '/run',
    modelsAction: '/api/models',
    values: {
      mode: '',
      baseUrl: '',
      apiKeyEnv: '',
      model: '',
      modelManual: '',
      mockScenario: 'pass',
      maxRequests: '8',
      timeoutMs: '20000',
      idleTimeoutMs: '20000',
      maxResponseBytes: '',
      minLevel: 'NOT-READY',
      scenarios: [],
      consent: false,
    },
    choices: [
      { id: 'real', label: V5_STRINGS['detect.mode.real'] ?? '', selected: false },
      { id: 'mock', label: V5_STRINGS['detect.mode.mock'] ?? '', selected: false },
    ],
    modelOptions: [],
    modelLookupState: 'not-run',
    modelLookupCount: 0,
    modelLookupReason: '',
    errors: {},
    blockers: [],
    ready: false,
    inFlight: false,
  };
}

interface SeenRequest {
  url: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const seen: SeenRequest[] = [];
let server: Server;
let base = '';
let nextStatus = 200;
let chatBody: unknown = null;
let messagesBody: unknown = null;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

beforeAll(async () => {
  server = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request);
      seen.push({ url: request.url ?? '', method: request.method ?? '', headers: request.headers, body });
      const status = nextStatus;
      if (request.url === '/v1/chat/completions') {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(chatBody));
      } else if (request.url === '/v1/messages') {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(messagesBody));
      } else {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('{}');
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${String(address.port)}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function resetStub(): void {
  seen.length = 0;
  nextStatus = 200;
  chatBody = null;
  messagesBody = null;
}

function probe(overrides: Partial<V5ProtocolProbe> = {}): V5ProtocolProbe {
  return { status: 'passed', httpStatus: 200, detail: 'HTTP 200，收到文本回复。', responseModel: 'gpt-test', durationMs: 12, ...overrides };
}

describe('protocol endpoints: the same shapes the detector accepts', () => {
  it('appends /v1/<path> to a bare base and to a /v1 base', () => {
    expect(protocolEndpoint('https://gw.example', 'chat')).toBe('https://gw.example/v1/chat/completions');
    expect(protocolEndpoint('https://gw.example/v1', 'chat')).toBe('https://gw.example/v1/chat/completions');
    expect(protocolEndpoint('https://gw.example/v1/', 'messages')).toBe('https://gw.example/v1/messages');
  });

  it('swaps the API path instead of appending a second one, and drops query/fragment', () => {
    expect(protocolEndpoint('https://gw.example/v1/responses', 'chat')).toBe('https://gw.example/v1/chat/completions');
    expect(protocolEndpoint('https://gw.example/v1/chat/completions?x=1#frag', 'messages')).toBe('https://gw.example/v1/messages');
    expect(protocolEndpoint('https://gw.example/v1/messages', 'chat')).toBe('https://gw.example/v1/chat/completions');
  });
});

describe('minimal probes: one real text request per protocol', () => {
  it('chat: Bearer auth, non-streaming body, reply text makes it passed', async () => {
    resetStub();
    chatBody = { model: 'gpt-probe', choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }] };
    const result = await probeProtocol('chat', { baseUrl: `${base}/v1`, apiKey: 'sk-probe-key', model: 'gpt-probe' });
    expect(result.status).toBe('passed');
    expect(result.httpStatus).toBe(200);
    expect(result.responseModel).toBe('gpt-probe');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('/v1/chat/completions');
    expect(seen[0]?.headers.authorization).toBe('Bearer sk-probe-key');
    const body = JSON.parse(seen[0]?.body ?? '{}') as { model?: string; stream?: boolean; messages?: unknown[] };
    expect(body.model).toBe('gpt-probe');
    expect(body.stream).toBe(false);
    expect(Array.isArray(body.messages)).toBe(true);
  });

  it('messages: x-api-key + anthropic-version, text block makes it passed', async () => {
    resetStub();
    messagesBody = { model: 'claude-probe', content: [{ type: 'text', text: 'pong' }] };
    const result = await probeProtocol('messages', { baseUrl: `${base}/v1`, apiKey: 'sk-ant-probe', model: 'claude-probe' });
    expect(result.status).toBe('passed');
    expect(result.responseModel).toBe('claude-probe');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('/v1/messages');
    expect(seen[0]?.headers['x-api-key']).toBe('sk-ant-probe');
    expect(seen[0]?.headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(seen[0]?.body ?? '{}') as { max_tokens?: number; stream?: unknown };
    expect(body.max_tokens).toBe(16);
    expect(body.stream).toBeUndefined();
  });

  it('non-2xx is failed, names the HTTP status and never leaks the key', async () => {
    resetStub();
    nextStatus = 401;
    chatBody = { error: { message: 'bad key sk-probe-key in header', type: 'auth_error' } };
    const result = await probeProtocol('chat', { baseUrl: `${base}/v1`, apiKey: 'sk-probe-key', model: 'gpt-probe' });
    expect(result.status).toBe('failed');
    expect(result.httpStatus).toBe(401);
    expect(result.detail).toContain('HTTP 401');
    expect(result.detail).not.toContain('sk-probe-key');
  });

  it('a 2xx without reply text is no-result, not a success', async () => {
    resetStub();
    chatBody = { model: 'gpt-probe', choices: [{ message: { content: '' } }] };
    const result = await probeProtocol('chat', { baseUrl: `${base}/v1`, apiKey: 'k', model: 'gpt-probe' });
    expect(result.status).toBe('no-result');
    expect(result.httpStatus).toBe(200);
    messagesBody = { model: 'claude-probe', content: [] };
    const empty = await probeProtocol('messages', { baseUrl: `${base}/v1`, apiKey: 'k', model: 'claude-probe' });
    expect(empty.status).toBe('no-result');
  });

  it('a missing model sends nothing and reports not-run', async () => {
    resetStub();
    const result = await probeProtocol('chat', { baseUrl: `${base}/v1`, apiKey: 'k', model: '   ' });
    expect(result.status).toBe('not-run');
    expect(seen).toHaveLength(0);
  });

  it('probes both protocols concurrently: exactly two requests', async () => {
    resetStub();
    chatBody = { choices: [{ message: { content: 'pong' } }] };
    messagesBody = { content: [{ type: 'text', text: 'pong' }] };
    const results = await probeProtocols({ baseUrl: `${base}/v1`, apiKey: 'k', model: 'm' });
    expect(results.chat.status).toBe('passed');
    expect(results.messages.status).toBe('passed');
    expect(seen.map((r) => r.url).sort()).toEqual(['/v1/chat/completions', '/v1/messages']);
  });
});

describe('result model: three protocol rows', () => {
  it('maps Responses from the report and the two probes from their own states', () => {
    const pass = buildV5Result({
      report: liveReport(PASS_REPORT),
      protocols: { chat: probe(), messages: probe({ status: 'failed', detail: 'HTTP 404：not found', httpStatus: 404 }) },
    });
    expect(pass.protocols.map((row) => row.id)).toEqual(['responses', 'chat', 'messages']);
    expect(pass.protocols[0]?.name).toBe('OpenAI Responses');
    expect(pass.protocols[0]?.status).toBe('passed');
    expect(pass.protocols[1]?.name).toBe('OpenAI Chat Completions');
    expect(pass.protocols[1]?.status).toBe('passed');
    expect(pass.protocols[2]?.name).toBe('Anthropic Messages');
    expect(pass.protocols[2]?.status).toBe('failed');
    expect(pass.protocols[2]?.httpStatus).toBe(404);

    const fail = buildV5Result({ report: liveReport(FAIL_REPORT), protocols: null });
    expect(fail.protocols[0]?.status).toBe('failed');
    expect(fail.protocols[1]?.status).toBe('not-run');
    expect(fail.protocols[2]?.status).toBe('not-run');
  });

  it('a demo run records Responses as not-run and never fakes a probe', () => {
    const demo = buildV5Result({ report: mockReport(PASS_REPORT) });
    expect(demo.demo).toBe(true);
    expect(demo.protocols[0]?.status).toBe('not-run');
    expect(demo.protocols[1]?.status).toBe('not-run');
    expect(demo.protocols[2]?.status).toBe('not-run');
  });

  it('running with no report yet shows the two probes at their own states', () => {
    const running = buildV5Result({ report: null, runState: 'running', protocols: { chat: probe({ status: 'running', detail: '正在发出最小文本请求…' }), messages: probe({ status: 'running', detail: '正在发出最小文本请求…' }) } });
    expect(running.protocols[1]?.status).toBe('running');
    expect(running.protocols[2]?.status).toBe('running');
  });
});

describe('render: the three protocols are on the surface, not hidden in evidence', () => {
  it('detect first screen names all three protocols with their capability wording', () => {
    const page = renderV5DetectPage(detectOptions());
    const band = page.slice(page.indexOf('class="protocol-band"'), page.indexOf('class="protocol-note"'));
    expect(band).toContain('OpenAI Responses');
    expect(band).toContain('OpenAI Chat Completions');
    expect(band).toContain('Anthropic Messages');
    expect(band).toContain('完整检测');
    expect(page).toContain('最小探测');
    expect(page).toContain('三种协议');
  });

  it('result page lists three protocol rows with status chips outside the evidence fold', () => {
    const model = buildV5Result({
      report: PASS_REPORT,
      protocols: { chat: probe(), messages: probe({ status: 'failed', detail: 'HTTP 500：server error', httpStatus: 500, responseModel: null }) },
    });
    const page = renderV5ResultPage(model, { css: CSS });
    expect(page).toContain('id="protocols"');
    expect(page).toContain('data-protocol="responses"');
    expect(page).toContain('data-protocol="chat"');
    expect(page).toContain('data-protocol="messages"');
    expect(page).toContain('data-status="failed"');
    expect(page).toContain('HTTP 500');
    // The rows sit before the evidence fold, so a reader sees them without expanding it.
    expect(page.indexOf('id="protocols"')).toBeLessThan(page.indexOf('id="evidence"'));
  });

  it('run page shows the probe rows while a run is in flight and refreshes them from the API', () => {
    const page = renderV5RunPage({
      css: CSS,
      runId: 'r1',
      state: 'running',
      steps: [{ id: 'stream', label: '流式输出', status: 'running', note: '' }],
      protocols: [
        { id: 'chat', name: 'OpenAI Chat Completions', status: 'running', httpStatus: null, detail: '正在发出最小文本请求…', responseModel: null, durationMs: null },
        { id: 'messages', name: 'Anthropic Messages', status: 'not-run', httpStatus: null, detail: '本次运行没有这项协议探测的记录。', responseModel: null, durationMs: null },
      ],
      pollPath: '/api/run/r1',
      stopPath: '/api/run/r1/stop',
      reportHref: '/report/r1',
    });
    expect(page).toContain('id="runProtocols"');
    expect(page).toContain('data-protocol="chat"');
    expect(page).toContain('data-status="running"');
    expect(page).toContain('markProtocols(data.protocols)');
  });

  it('CSS: protocol band/chips/rows exist and all motion uses the one spring curve', () => {
    expect(CSS).toContain('.protocol-band');
    expect(CSS).toContain('.protocol-chip');
    expect(CSS).toContain('.protocol-row');
    expect(CSS).toContain('--v5-spring: cubic-bezier(0.34, 1.56, 0.64, 1)');
    expect(CSS).toContain('var(--v5-step) var(--v5-spring)');
    expect(CSS).not.toMatch(/\bease-out\b/);
    expect(CSS).not.toMatch(/var\(--v5-(step|press|page|error|fold|result)\) ease/);
  });
});
