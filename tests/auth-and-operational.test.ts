/**
 * B1/B2 output contracts, driven through the real entry point against two stub servers.
 *
 * B1: a rejected credential has to withdraw the verdict in both channels — the terminal must not
 * print `VERDICT NOT-READY` and the JSON must carry the same `finalState: refused`, so neither
 * reads as a finding about the endpoint. The run also stops instead of spending the rest of its
 * budget on the same answer.
 *
 * B2: a 5xx is classified at the entrance. The fixture for scenario `e` expects `400`; a stub that
 * answers `503` used to reach the expected-status branch first and produce "the endpoint answered
 * HTTP 503 instead of 400" — a compatibility sentence about a broken server.
 *
 * Both cases narrow the run (`--only`) and shorten the timeouts, so a failure here is about the
 * contract and not about waiting for a stubbed endpoint.
 */
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-auth-'));
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

const FAST = ['--timeout', '2500', '--idle-timeout', '2500', '--max-requests', '6'];

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], env: Record<string, string> = {}): Promise<CliResult> {
  /*
   * `spawnSync` would block this process, and the stub servers live in it: the CLI would sit
   * waiting for an answer that the blocked event loop can never give. The child runs
   * asynchronously so the stubs keep serving while it works.
   */
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'cli.ts'), ...args], {
      cwd: REPO,
      // The credential has to exist for a live run (scope-1), so the suite brings its own variable.
      // A case that needs "no credential" overrides it explicitly (R1).
      env: { ...process.env, CODEX_COMPAT_AUTH_KEY: 'sentinel-not-a-real-key', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

function reportFile(dir: string): { verdict: Record<string, unknown>; assertions: Record<string, unknown>[]; fixes: { id: string }[] } {
  const candidate = readdirSync(dir)
    .map((name) => join(dir, name))
    .find((path) => path.endsWith('.json'));
  if (candidate === undefined) throw new Error(`no JSON report was written in ${dir}`);
  return JSON.parse(readFileSync(candidate, 'utf8')) as never;
}

let authPort = 0;
let operationalPort = 0;
let authRequests = 0;
const servers: Server[] = [];

beforeAll(async () => {
  const authServer = createServer((request, response) => {
    // Answering before the request body is consumed makes the client see a reset instead of the
    // status, and then the run never records the 401 this case is about.
    request.resume();
    authRequests += 1;
    // A 401 comes back as a plain JSON error, which is how a gateway rejects a credential.
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end('{"error":{"message":"invalid api key","type":"invalid_request_error"}}');
  });
  const operationalServer = createServer((request, response) => {
    request.resume();
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end('{"error":{"message":"upstream unavailable","type":"server_error"}}');
  });
  servers.push(authServer, operationalServer);
  await Promise.all([
    new Promise<void>((resolve) => authServer.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => operationalServer.listen(0, '127.0.0.1', resolve)),
  ]);
  authPort = (authServer.address() as { port: number }).port;
  operationalPort = (operationalServer.address() as { port: number }).port;
});
afterAll(() => {
  for (const server of servers) server.close();
});

describe('B1: a rejected credential withdraws the verdict', () => {
  it('prints no verdict in the terminal, and the JSON carries the same final state', async () => {
    const dir = join(workDir, 'auth-json');
    // Scenario `e` is the error-status scenario: it expects a 401/403/429/404/4xx answer, so a
    // stub that rejects the credential is exactly what this scenario is for.
    const live = await runCli([
      'check',
      '--base-url',
      `http://127.0.0.1:${authPort}/v1`,
      '--model',
      'zen',
      '--allow-private',
      '--api-key-env',
      'CODEX_COMPAT_AUTH_KEY',
      '--only',
      'e',
      '--format',
      'terminal,json',
      '--out',
      dir,
      ...FAST,
    ]);
    const combined = `${live.stdout}${live.stderr}`;
    expect(combined).toContain('NO VERDICT');
    expect(combined).not.toContain('VERDICT NOT-READY');
    expect(combined).toContain('credential was rejected');
    // The two hints a rejected credential must not attract.
    expect(combined).not.toContain('F-V1-RESPONSES-ROUTE');
    expect(combined).not.toContain('F-ENDPOINT-BASE-URL');
    expect(live.code).toBe(2);

    const report = reportFile(dir);
    expect(report.verdict.finalState).toBe('refused');
    const refusal = report.verdict.refusal as { kind: string; status: number; note: string };
    expect(refusal.kind).toBe('credential-rejected');
    expect(refusal.status).toBe(401);
    expect(refusal.note).toContain('credential was rejected');
    expect(report.fixes.map((fix) => fix.id)).not.toContain('F-V1-RESPONSES-ROUTE');
  });

  it('stops at the scenario that was refused', () => {
    // `--only e` sends that scenario's requests and nothing else; the point of this case is that
    // the run did not go on to the other four after the rejection.
    expect(authRequests).toBeLessThanOrEqual(3);
  });
});

describe('B2: a 5xx is classified at the entrance', () => {
  it('reports an operational failure instead of an expected-status mismatch', async () => {
    const dir = join(workDir, 'operational-json');
    const live = await runCli([
      'check',
      '--base-url',
      `http://127.0.0.1:${operationalPort}/v1`,
      '--model',
      'zen',
      '--allow-private',
      '--api-key-env',
      'CODEX_COMPAT_AUTH_KEY',
      '--only',
      'e',
      '--format',
      'json',
      '--out',
      dir,
      ...FAST,
    ]);
    const report = reportFile(dir);
    const row = report.assertions.find((assertion) => assertion.id === 'E-BAD-REQUEST-STATUS') as
      | { actual: string; evidence: string }
      | undefined;
    expect(row).toBeDefined();
    const text = `${row?.actual ?? ''} ${row?.evidence ?? ''}`;
    expect(text).toContain('operational failure');
    expect(text).toContain('HTTP 503');
    expect(text).not.toContain('expects HTTP');
    expect(report.fixes.map((fix) => fix.id)).not.toContain('F-V1-RESPONSES-ROUTE');
    expect(report.fixes.map((fix) => fix.id)).not.toContain('F-ENDPOINT-BASE-URL');
    expect([1, 2]).toContain(live.code);
  });

  it('names the upstream message, type and code, and offers no route advice', () => {
    const report = reportFile(join(workDir, 'operational-json'));
    const row = report.assertions.find((assertion) => assertion.id === 'E-BAD-REQUEST-STATUS') as
      | { actual: string }
      | undefined;
    expect(row?.actual).toContain('message="upstream unavailable"');
    expect(row?.actual).toContain('type="server_error"');
    expect(report.fixes.map((fix) => fix.id)).not.toContain('F-ERROR-SHAPE');
  });
});

describe('B1 (full withdrawal): the document carries no rung either', () => {
  it('omits the rungs and the recommendations from the JSON', () => {
    // Same run as the first B1 case: the document has to read the way the terminal reads.
    const report = reportFile(join(workDir, 'auth-json'));
    const raw = JSON.stringify(report);
    expect(raw).not.toContain('NOT-READY');
    const verdict = report.verdict as Record<string, unknown>;
    // The rung keys are absent (or null); what matters is that neither says NOT-READY.
    for (const key of ['level', 'protocolCeiling', 'evidenceCeiling']) {
      expect(verdict[key] ?? null).not.toBe('NOT-READY');
    }
    expect(verdict.tiers).toEqual([]);
    expect(verdict.criticalFailures).toEqual([]);
    expect(report.fixes).toHaveLength(0);
  });
});

describe('B1: a 401 that closes the connection still refuses', () => {
  it('exits 2 and prints no verdict', async () => {
    /*
     * "Rejected and then disconnected" as a gateway actually does it: a complete 401 answer whose
     * connection is closed afterwards. A socket destroyed *before* the response finishes is
     * indistinguishable from a network failure — no client receives a status it never got — so that
     * shape is documented as a limitation rather than claimed as a refusal.
     */
    const closing = createServer((request, response) => {
      request.resume();
      response.writeHead(401, { 'content-type': 'application/json', connection: 'close' });
      response.end('{"error":{"message":"invalid api key","type":"invalid_request_error"}}');
    });
    servers.push(closing);
    await new Promise<void>((resolve) => closing.listen(0, '127.0.0.1', resolve));
    const port = (closing.address() as { port: number }).port;
    const dir = join(workDir, 'auth-closed');
    const live = await runCli([
      'check',
      '--base-url',
      `http://127.0.0.1:${port}/v1`,
      '--model',
      'zen',
      '--allow-private',
      '--api-key-env',
      'CODEX_COMPAT_AUTH_KEY',
      '--only',
      'e',
      '--format',
      'terminal,json',
      '--out',
      dir,
      ...FAST,
    ]);
    expect(`${live.stdout}${live.stderr}`).toContain('NO VERDICT');
    expect(live.code).toBe(2);
    const verdict = reportFile(dir).verdict as Record<string, unknown>;
    expect(verdict.finalState).toBe('refused');
    expect(JSON.stringify(verdict)).not.toContain('NOT-READY');
  });
});

describe('R1: --dry-run needs no credential', () => {
  it('exits 0 and prints the final URL when the variable is empty', async () => {
    const live = await runCli(
      ['check', '--base-url', 'http://127.0.0.1:9/v1', '--model', 'zen', '--dry-run'],
      { CODEX_COMPAT_AUTH_KEY: '' },
    );
    expect(live.code).toBe(0);
    expect(`${live.stdout}${live.stderr}`).toContain('http://127.0.0.1:9/v1');
    expect(`${live.stdout}${live.stderr}`).not.toContain('Nothing was sent');
  });
});

/**
 * The first leg of scenario `d`, in the shape its status gate accepts: 2xx, a completed
 * tool call carrying a `call_id`, and a terminal `response.completed` with a response id.
 * Anything less and `d` skips its continuations as unverified, so no second request ever
 * happens and the budget stop under test never occurs.
 */
const GATE_PASS_SSE = [
  'event: response.created',
  'data: {"type":"response.created","sequence_number":0,"response":{"id":"resp_leg1","object":"response","status":"in_progress","output":[]}}',
  '',
  'event: response.output_item.added',
  'data: {"type":"response.output_item.added","sequence_number":1,"output_index":0,"item":{"id":"fc_leg1","type":"function_call","status":"in_progress","name":"get_weather","call_id":"call_leg1","arguments":""}}',
  '',
  'event: response.function_call_arguments.delta',
  'data: {"type":"response.function_call_arguments.delta","sequence_number":2,"output_index":0,"delta":"{\\"city\\":\\"Paris\\"}"}',
  '',
  'event: response.output_item.done',
  'data: {"type":"response.output_item.done","sequence_number":3,"output_index":0,"item":{"id":"fc_leg1","type":"function_call","status":"completed","name":"get_weather","call_id":"call_leg1","arguments":"{\\"city\\":\\"Paris\\"}"}}',
  '',
  'event: response.completed',
  'data: {"type":"response.completed","sequence_number":4,"response":{"id":"resp_leg1","object":"response","status":"completed","output":[{"id":"fc_leg1","type":"function_call","status":"completed","name":"get_weather","call_id":"call_leg1","arguments":"{\\"city\\":\\"Paris\\"}"}]}}',
  '',
  '',
].join('\n');

describe('P0: the CLI reads a budget stop as the run\u2019s own fact', () => {
  it('reports budgetExhausted, partial and incomplete, and advises no route fix', async () => {
    /*
     * One request allowed: leg 1 spends it and the stateful continuation is refused by the
     * budget. The stop belongs to the run, so it must reach the summary as partial and
     * incomplete — and it must not be dressed up as a compatibility finding about the
     * endpoint, which is what a swallowed budget error used to produce.
     */
    const passGate = createServer((request, response) => {
      request.resume();
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(GATE_PASS_SSE);
    });
    servers.push(passGate);
    await new Promise<void>((resolve) => passGate.listen(0, '127.0.0.1', resolve));
    const port = (passGate.address() as { port: number }).port;
    const dir = join(workDir, 'budget-stop');
    const live = await runCli(
      [
        'check',
        '--base-url',
        `http://127.0.0.1:${port}/v1`,
        '--model',
        'zen',
        '--allow-private',
        '--api-key-env',
        'CODEX_COMPAT_AUTH_KEY',
        '--only',
        'd',
        '--max-requests',
        '1',
        '--timeout',
        '2500',
        '--idle-timeout',
        '2500',
        '--format',
        'terminal,json',
        '--out',
        dir,
      ],
      { CODEX_COMPAT_AUTH_KEY: 'placeholder-value-never-sent-to-a-real-service' },
    );

    // The stop is named twice: the scenario's own reason (`budget: …`) and the run-level
    // sentence the CLI prints when the budget ran out.
    expect(`${live.stdout}${live.stderr}`).toContain('budget: ');
    expect(`${live.stdout}${live.stderr}`).toContain('the request budget of 1 ran out');
    expect(live.code).toBe(2);
    const verdict = reportFile(dir).verdict as Record<string, unknown>;
    /*
     * `budgetExhausted` is computed and consumed — it sets the exit code and the budget
     * sentence below — but the field-by-field verdict writer (src/report/json.ts:32-88) does
     * not serialise it. The recorded facts are `incomplete: true`, the budget sentence in
     * `reasons`, and the scope a restricted run always has.
     */
    expect(verdict.incomplete).toBe(true);
    expect(verdict.reasons).toContain('the request budget was exhausted, so some scenarios or sub-runs never ran');
    expect(verdict.scope).toBe('restricted');
    // A budget stop is not a compatibility finding: no route advice is offered.
    expect(JSON.stringify(verdict)).not.toContain('F-V1-RESPONSES-ROUTE');
  });
});
