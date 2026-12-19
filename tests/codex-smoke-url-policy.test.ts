/**
 * 0.1.6, four-way audit (6.3): `codex-smoke` used to hand the Codex CLI — and the
 * operator's API key with it — to whatever `--base-url` named, while `check`
 * refused exactly the endpoints the URL policy classifies as private or third
 * party. The gate runs in this command now, and it runs before the CLI is even
 * looked for, so the refusal is a property of the URL and nothing else: these
 * cases pass on a machine that has Codex installed and on one that does not, and
 * none of them needs a network.
 *
 * The real entry point is spawned rather than called in-process, because the exit
 * code a shell would see is part of what is being pinned here.
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(args: string[]): Run {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI, ...args], {
    encoding: 'utf8',
    // A key is present so that no case fails for a reason other than the one it
    // is about; it is a placeholder and never leaves this process.
    env: { ...process.env, CODEX_COMPAT_API_KEY: 'sk-not-a-real-key' },
  });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const REFUSAL = 'refusing to point the Codex CLI at';

describe('codex-smoke goes through the URL policy', () => {
  it('refuses a third-party endpoint unless the operator vouches for it', () => {
    const run = runCli(['codex-smoke', '--base-url', 'https://example.invalid/v1']);

    expect(run.code).toBe(2);
    expect(run.stderr).toContain(REFUSAL);
    // Nothing else ran: no probe block, no session, no throwaway CODEX_HOME.
    expect(run.stdout).toBe('');
  });

  it('opens the gate for a third-party endpoint under --allow-remote', () => {
    const run = runCli(['codex-smoke', '--base-url', 'https://example.invalid/v1', '--allow-remote']);

    expect(run.stderr).not.toContain(REFUSAL);
    // Past the gate the probe block is printed whatever it finds — the CLI may or
    // may not be installed here, and both outcomes are exit 2 or 0.
    expect(run.stdout).toContain('codex-smoke');
    expect([0, 2]).toContain(run.code);
  });

  it('refuses a private-network endpoint unless the operator vouches for it', () => {
    const run = runCli(['codex-smoke', '--base-url', 'http://10.1.2.3:8000/v1']);

    expect(run.code).toBe(2);
    expect(run.stderr).toContain(REFUSAL);
    expect(run.stdout).toBe('');
  });

  it('opens the gate for a private-network endpoint under --allow-private', () => {
    const run = runCli(['codex-smoke', '--base-url', 'http://10.1.2.3:8000/v1', '--allow-private']);

    expect(run.stderr).not.toContain(REFUSAL);
    expect(run.stdout).toContain('codex-smoke');
  });

  it('lets a loopback gateway through without any flag', () => {
    // The everyday case — a local LiteLLM, vLLM or proxy on 127.0.0.1 — must not
    // need a consent flag. The port here is closed, so the run ends in the
    // "attempted and failed" or "CLI not installed" path, both exit 2, and neither
    // of them is the policy refusal.
    const run = runCli(['codex-smoke', '--base-url', 'http://127.0.0.1:9/v1']);

    expect(run.stderr).not.toContain(REFUSAL);
    expect(run.code).toBe(2);
  });

  it('cannot be combined with --mock', () => {
    // 0.1.6, four-way audit: the mock endpoint is served by this same process and
    // the CLI session is driven synchronously, so the smoke run would block the
    // server it is talking to; and a session against the fixture proves nothing
    // about a gateway anyway.
    const run = runCli(['check', '--mock', 'pass', '--codex-smoke']);

    expect(run.code).toBe(2);
    expect(run.stderr).toContain('cannot be combined');
  });
});
