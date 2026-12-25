/**
 * WKBD 0.1.5 black-box findings, pinned as regressions.
 *
 * The exit code is an API: 1 means "the endpoint was judged and is below the
 * floor", 2 means "no judgment was reached". A typo in an option must never
 * read as a compatibility finding in CI. The other cases here all share one
 * theme — refuse early, before requests are spent or a report is rendered.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { EXIT_BELOW_FLOOR, EXIT_OK, EXIT_UNUSABLE, main } from '../src/cli.js';
import { ConfigError } from '../src/config.js';

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-arguments-'));
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

async function run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const realOut = process.stdout.write;
  const realErr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  process.exitCode = undefined;
  try {
    const code = await main(argv);
    return { code, stdout, stderr };
  } catch (cause) {
    // The process entry point turns a ConfigError into a printed `error:` line
    // and exit 2; mirror that here so the test observes the same contract.
    if (cause instanceof ConfigError) {
      return { code: EXIT_UNUSABLE, stdout, stderr: `${stderr}error: ${cause.message}\n` };
    }
    throw cause;
  } finally {
    process.stdout.write = realOut;
    process.stderr.write = realErr;
  }
}

describe('argument parse errors are infrastructure failures, not verdicts', () => {
  it('exits 2 for an unknown option without printing a report', async () => {
    const { code, stdout, stderr } = await run(['check', '--mock', 'pass', '--bogus']);
    expect(code).toBe(EXIT_UNUSABLE);
    expect(stdout).toBe('');
    expect(stderr).toContain("unknown option '--bogus'");
  });

  it('exits 2 for a missing option value', async () => {
    const { code, stdout, stderr } = await run(['check', '--mock']);
    expect(code).toBe(EXIT_UNUSABLE);
    expect(stdout).toBe('');
    expect(stderr).toContain("option '--mock <scenario>' argument missing");
  });

  it('keeps --help and --version at exit 0', async () => {
    const version = await run(['--version']);
    expect(version.code).toBe(EXIT_OK);
    expect(version.stdout).toContain('0.8.0');

    const help = await run(['check', '--help']);
    expect(help.code).toBe(EXIT_OK);
    expect(help.stdout).toContain('--min-level');

    // The gui subcommand is how a published package starts the local page, so it has to be
    // discoverable from the bare help output — a reader with only the tarball has no other
    // place to learn the command exists.
    const rootHelp = await run(['--help']);
    expect(rootHelp.code).toBe(EXIT_OK);
    expect(rootHelp.stdout).toContain('gui');
    expect(rootHelp.stdout).toContain('start the local page');
  });
});

describe('bad values are refused before a run', () => {
  it('rejects an invalid --min-level without rendering a verdict', async () => {
    const { code, stdout, stderr } = await run(['check', '--mock', 'pass', '--min-level', 'BOGUS']);
    expect(code).toBe(EXIT_UNUSABLE);
    expect(stdout).not.toContain('VERDICT');
    expect(stderr).toContain('unknown --min-level "BOGUS"');
  });

  it('still honours a valid --min-level as an exit-1 floor', async () => {
    const { code } = await run(['check', '--mock', 'pass', '--min-level', 'CODEX-READY']);
    expect(code).toBe(EXIT_BELOW_FLOOR);
  });

  it('rejects an over-long --out-base before writing anything', async () => {
    const out = join(workDir, 'never-written');
    const { code, stdout, stderr } = await run([
      'check', '--mock', 'pass', '--out', out, '--out-base', 'b'.repeat(300), '--format', 'md',
    ]);
    expect(code).toBe(EXIT_UNUSABLE);
    expect(stdout).toBe('');
    expect(stderr).toContain('--out-base must be at most 100 characters');
    expect(() => readdirSync(out)).toThrow();
  });

  it('rejects path separators in --out-base', async () => {
    const { code, stderr } = await run(['check', '--mock', 'pass', '--out-base', '../escape']);
    expect(code).toBe(EXIT_UNUSABLE);
    expect(stderr).toContain('invalid --out-base');
  });
});

describe('warnings make ignored inputs explicit', () => {
  it('says that --model does not change what the mock replays', async () => {
    const { code, stdout, stderr } = await run([
      'check', '--mock', 'pass', '--model', 'custom-vision-model', '--format', 'json',
    ]);
    expect(code).toBe(EXIT_OK);
    const envelope = JSON.parse(stdout) as { model: string; endpoint: { notes: string[] } };
    // The value is still recorded; what was silent was the fact that the fake
    // endpoint replays fixed fixture responses regardless of it.
    expect(envelope.model).toBe('custom-vision-model');
    expect(stderr).toContain('--model has no effect on --mock runs');
    expect(envelope.endpoint.notes.join('\n')).toContain('--model has no effect on --mock runs');
  });

  it('says which scheme was assumed for a bare host', async () => {
    // Scope-1: a live run needs a usable credential before anything else is read, so this test
    // names a set variable — it is about the URL warning, not about credential handling.
    process.env.CODEX_COMPAT_ARGUMENTS_KEY = 'sentinel-not-a-real-key';
    const { code, stderr } = await run([
      'check', '--base-url', 'not-a-url', '--api-key-env', 'CODEX_COMPAT_ARGUMENTS_KEY',
    ]);
    expect(code).toBe(EXIT_UNUSABLE);
    expect(stderr).toContain('no scheme in --base-url; assumed https://not-a-url');
    expect(stderr).toContain('public endpoint');
  });

  it('does not echo a query secret in the URL refusal', async () => {
    const secret = 'sk-wkbd-query-canary-9876543210';
    process.env.CODEX_COMPAT_ARGUMENTS_KEY = 'sentinel-not-a-real-key';
    const { code, stderr } = await run([
      'check', '--base-url', `127.0.0.1:9/v1?api_key=${secret}`, '--api-key-env', 'CODEX_COMPAT_ARGUMENTS_KEY',
    ]);
    expect(code).toBe(EXIT_UNUSABLE);
    expect(stderr).not.toContain(secret);
    expect(stderr).toContain('must not carry a query string or fragment');
  });
});
