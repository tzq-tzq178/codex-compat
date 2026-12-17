/**
 * Probing for the Codex CLI.
 *
 * `codex-smoke --detect` has to answer one question — is a usable CLI installed? —
 * without sending anything, without needing an endpoint, and without touching the
 * operator's configuration. These tests pin those properties against a stub
 * `codex.cmd` on a controlled PATH, so they do not depend on whether the real CLI
 * happens to be installed on the machine running them.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { EXIT_OK, EXIT_UNUSABLE, main } from '../src/cli.js';

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-probe-'));
const startedPath = process.env.PATH ?? '';
const startedHome = process.env.CODEX_HOME;

interface CliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run the CLI in-process, capturing what a user would have seen. */
async function runCli(argv: string[]): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  process.stdout.write = ((chunk: unknown): boolean => {
    out.push(typeof chunk === 'string' ? chunk : String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown): boolean => {
    err.push(typeof chunk === 'string' ? chunk : String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    return { code: await main(argv), stdout: out.join(''), stderr: err.join('') };
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
  }
}

/**
 * A fake CLI that records every invocation and answers the three questions the
 * probe asks. Anything else exits 9, so a probe that tries to *run* a session
 * fails loudly instead of quietly succeeding.
 */
function writeStub(dir: string): string {
  const log = join(dir, 'argv.log');
  writeFileSync(
    join(dir, 'codex.cmd'),
    [
      '@echo off',
      `echo %*>>"${log}"`,
      'if "%~1"=="--version" (echo codex-cli 0.0.0-stub& exit /b 0)',
      'if "%~1"=="--help" (echo Usage: codex [options] [command]& echo   exec   run a single task& exit /b 0)',
      'if "%~1"=="exec" (echo Options:& echo   --model ^<name^>& echo   --skip-git-repo-check& exit /b 0)',
      'echo stub was asked to do something a probe must not do 1>&2',
      'exit /b 9',
      '',
    ].join('\r\n'),
    'utf8',
  );
  writeFileSync(log, '', 'utf8');
  return log;
}

afterEach(() => {
  process.env.PATH = startedPath;
  if (startedHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = startedHome;
});

describe('codex-smoke --detect', () => {
  it('reports an absent CLI as absent, exits 2 and says how to install it', async () => {
    const empty = join(workDir, 'empty-bin');
    mkdirSync(empty, { recursive: true });
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    process.env.PATH =
      process.platform === 'win32' ? `${empty}${delimiter}${systemRoot}\\System32` : empty;

    const { code, stdout, stderr } = await runCli(['codex-smoke', '--detect']);

    expect(code).toBe(EXIT_UNUSABLE);
    expect(stdout).toContain('found:     no');
    expect(stderr).toContain('not installed or not on PATH');
    expect(stderr).toContain('@openai/codex');
  });

  it.skipIf(process.platform !== 'win32')(
    'finds a drivable CLI by probing only, and leaves the configuration alone',
    async () => {
      const bin = join(workDir, 'stub-bin');
      mkdirSync(bin, { recursive: true });
      const log = writeStub(bin);
      process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
      const home = join(workDir, 'home-that-must-not-be-created');
      process.env.CODEX_HOME = home;

      const { code, stdout } = await runCli(['codex-smoke', '--detect']);

      expect(code).toBe(EXIT_OK);
      expect(stdout).toContain('found:     yes');
      expect(stdout).toContain('drivable:  yes');
      // Exactly three read-only calls: a version, a help, and the exec help.
      expect(readFileSync(log, 'utf8').trim().split(/\r?\n/)).toEqual(['--version', '--help', 'exec --help']);
      // No session was driven, so no throwaway CODEX_HOME was created either.
      expect(existsSync(home)).toBe(false);
    },
  );

  it('never creates the configuration directory it was told to use', async () => {
    const home = join(workDir, 'another-home-that-must-not-exist');
    process.env.CODEX_HOME = home;
    await runCli(['codex-smoke', '--detect']);
    expect(existsSync(home)).toBe(false);
  });
});
