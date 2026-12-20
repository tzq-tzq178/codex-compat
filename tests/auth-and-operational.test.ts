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

function runCli(args: string[]): Promise<CliResult> {
  /*
   * `spawnSync` would block this process, and the stub servers live in it: the CLI would sit
   * waiting for an answer that the blocked event loop can never give. The child runs
   * asynchronously so the stubs keep serving while it works.
   */
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'cli.ts'), ...args], {
      cwd: REPO,
      // The credential has to exist for a live run (scope-1), so the suite brings its own variable.
      env: { ...process.env, CODEX_COMPAT_AUTH_KEY: 'sentinel-not-a-real-key' },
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
});
