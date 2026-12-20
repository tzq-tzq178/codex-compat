/**
 * DB-002 (0.2): the "no credential" sentence and the behaviour behind it are one contract.
 *
 * The README said a key-less run stops immediately and sends nothing; the code warned and sent the
 * whole scenario set to a loopback target anyway, so the same document was right about a remote
 * gateway and wrong about the one a reader is most likely to try first. This suite pins the
 * behaviour where a reader can check it: exit 2, no request on the wire, no judgement, one
 * actionable sentence — for a loopback target, a remote target and an explicitly named variable
 * that does not exist. `--mock` and `doctor` are the two documented exceptions and are pinned as
 * exceptions, so a later edit that "simplifies" the guard by removing the mock branch fails here.
 */
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const servers: Server[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

interface CountingStub {
  port: number;
  requests: () => number;
}

/** A gateway that counts what reaches it; the cases below assert it stays at zero. */
function countingStub(): Promise<CountingStub> {
  return new Promise((resolve) => {
    let seen = 0;
    const server = createServer((request, response) => {
      seen += 1;
      request.on('data', () => {});
      request.on('end', () => {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('{"error":{"message":"counting stub","type":"invalid_request_error"}}');
      });
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, requests: () => seen }));
  });
}

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<CliResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  // The suite starts from "this machine has no credential", whatever the developer's shell has.
  delete env.CODEX_COMPAT_API_KEY;
  delete env.OPENAI_API_KEY;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../src/cli.ts', import.meta.url)), ...args], {
      cwd: REPO,
      env,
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

const NOTHING_SENT = 'Nothing was sent: a run without a credential would only measure the gateway';
/** The doctor suite's sentinel: the fixture's env_key has to be set for the config to read clean. */
const SENTINEL_KEY = 'sk-doctor-sentinel-value-must-not-appear';

describe('DB-002: without a credential the run stops before the network', () => {
  it('sends nothing to a loopback gateway and exits 2', async () => {
    const stub = await countingStub();
    const run = await runCli(['check', '--base-url', `http://127.0.0.1:${stub.port}/v1`, '--model', 'zen', '--allow-private', '--quiet']);
    expect(run.code).toBe(2);
    expect(stub.requests()).toBe(0);
    expect(run.stderr).toContain('no API key was found');
    expect(run.stderr).toContain(NOTHING_SENT);
    // No judgement travels with a run that measured nothing.
    expect(run.stdout).not.toContain('codex-compat:');
  });

  it('sends nothing to a remote gateway and exits 2', async () => {
    const run = await runCli(['check', '--base-url', 'https://gateway.invalid/v1', '--model', 'zen', '--allow-remote', '--quiet']);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('no API key was found');
    expect(run.stdout).not.toContain('codex-compat:');
  });

  it('names the variable when --api-key-env points at an empty one', async () => {
    const stub = await countingStub();
    const run = await runCli([
      'check',
      '--base-url',
      `http://127.0.0.1:${stub.port}/v1`,
      '--model',
      'zen',
      '--allow-private',
      '--api-key-env',
      'CODEX_COMPAT_MISSING_KEY',
      '--quiet',
    ]);
    expect(run.code).toBe(2);
    expect(stub.requests()).toBe(0);
    // The remedy has to name the thing the operator typed, not a generic "set a key".
    expect(run.stderr).toContain('CODEX_COMPAT_MISSING_KEY');
    expect(run.stderr).toContain('is set but that variable is empty or missing');
  });
});

describe('DB-002: the two documented exceptions stay exceptions', () => {
  it('lets an offline mock run pass without a credential', async () => {
    const run = await runCli(['check', '--mock', 'pass', '--quiet']);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('codex-compat:');
  });

  it('lets doctor run without a credential, because it never calls a gateway', async () => {
    // doctor takes no --quiet flag: it is silent about values and prints its findings by design.
    // Both host dependencies are pinned instead of left to the machine running the suite: the
    // config path (without --config, doctor's exit code reports whether *this machine* had a
    // config to read — 0 clean, 1 problems, 2 unreadable) and the fixture's env_key variable
    // (unset, a clean config reads as a problem). CI on a runner with neither caught exactly that.
    const run = await runCli(['doctor', '--config', 'tests/fixtures/doctor/ok.toml'], { CODEX_DOCTOR_OK_KEY: SENTINEL_KEY });
    expect(run.code).toBe(0);
    // The refusal sentence is what the guard prints; doctor must never be routed through it.
    expect(run.stderr).not.toContain('no API key was found');
    expect(run.stdout).not.toContain(NOTHING_SENT);
    // doctor reports whether the variable is set; it never prints the value it read.
    expect(run.stdout).not.toContain(SENTINEL_KEY);
    expect(run.stderr).not.toContain(SENTINEL_KEY);
  });
});
