/**
 * Probing for the Codex CLI, and driving one session with it.
 *
 * `codex-smoke --detect` has to answer one question — is a usable CLI installed? —
 * without sending anything, without needing an endpoint, and without touching the
 * operator's configuration. The session path has to answer a second one: did the CLI
 * really run against *our* endpoint, in a directory that is ours, with a config that
 * says `wire_api = "responses"` — and is that directory gone afterwards?
 *
 * Both are pinned against a stub `codex.cmd` on a controlled PATH, so they do not depend
 * on whether the real CLI happens to be installed on the machine running them.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { EXIT_OK, EXIT_UNUSABLE, main } from '../src/cli.js';

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-probe-'));
const startedPath = process.env.PATH ?? '';
const startedHome = process.env.CODEX_HOME;
const SMOKE_HOME_PREFIX = 'codex-compat-smoke-';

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
 * A fake CLI that records every invocation, answers the probe's three questions, and
 * plays along with one text-only session. Anything else exits 9, so a probe that asks
 * for something it should not gets a loud failure instead of a quiet success.
 */
function writeStub(dir: string, log: string): void {
  writeFileSync(
    join(dir, 'codex.cmd'),
    [
      '@echo off',
      `echo probe: %*>>"${log}"`,
      'if "%~1"=="--version" (echo codex-cli 0.0.0-stub& exit /b 0)',
      'if "%~1"=="--help" (echo Usage: codex [options] [command]& echo   exec   run a single task& exit /b 0)',
      'if "%~1"=="exec" if "%~2"=="--help" (echo Options:& echo   -m, --model ^<name^>& echo   --skip-git-repo-check& exit /b 0)',
      'if "%~1"=="exec" goto session',
      'echo stub was asked to do something it does not understand 1>&2',
      'exit /b 9',
      ':session',
      `echo session-argv: %*>>"${log}"`,
      `echo session-codex-home-name: %CODEX_HOME%>>"${log}"`,
      `if exist "%CODEX_HOME%\\config.toml" (type "%CODEX_HOME%\\config.toml">>"${log}") else (echo CONFIG-MISSING>>"${log}")`,
      `if defined OPENAI_API_KEY (echo session-key-var: set>>"${log}") else (echo session-key-var: unset>>"${log}")`,
      'echo pong',
      'exit /b 0',
      '',
    ].join('\r\n'),
    'utf8',
  );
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
      const log = join(bin, 'probe.log');
      writeFileSync(log, '', 'utf8');
      writeStub(bin, log);
      process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
      const home = join(workDir, 'home-that-must-not-be-created');
      process.env.CODEX_HOME = home;

      const { code, stdout } = await runCli(['codex-smoke', '--detect']);

      expect(code).toBe(EXIT_OK);
      expect(stdout).toContain('found:     yes');
      expect(stdout).toContain('drivable:  yes');
      // Exactly three read-only calls: a version, a help, and the exec help.
      expect(
        readFileSync(log, 'utf8')
          .trim()
          .split(/\r?\n/)
          .map((line) => line.replace(/^probe: /, '')),
      ).toEqual(['--version', '--help', 'exec --help']);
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

describe('codex-smoke session', () => {
  it.skipIf(process.platform !== 'win32')(
    'drives one session in a throwaway home, with a complete config, and deletes it again',
    async () => {
      const bin = join(workDir, 'session-bin');
      mkdirSync(bin, { recursive: true });
      const log = join(bin, 'session.log');
      writeFileSync(log, '', 'utf8');
      writeStub(bin, log);
      process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
      const operatorHome = join(workDir, 'operator-home');
      process.env.CODEX_HOME = operatorHome;
      const out = join(workDir, 'session-out.json');

      const { code, stdout } = await runCli([
        'codex-smoke',
        '--base-url',
        'http://127.0.0.1:9/v1',
        '--model',
        'gpt-5-codex',
        '--out',
        out,
      ]);

      expect(code).toBe(EXIT_OK);
      expect(stdout).toContain('success:   yes');
      expect(stdout).toContain(`config dir: ${SMOKE_HOME_PREFIX}`);
      expect(stdout).toContain('(deleted after the run)');

      const recorded = readFileSync(log, 'utf8');
      // Arguments: the model, the git-repo escape hatch the CLI advertised, the fixed prompt.
      expect(recorded).toContain(
        'session-argv: exec --model gpt-5-codex --skip-git-repo-check "Reply with exactly one word and nothing else: pong"',
      );
      // Isolation: the child's CODEX_HOME is a fresh directory, never the operator's.
      expect(recorded).toMatch(/session-codex-home-name: .*codex-compat-smoke-/);
      expect(recorded).not.toContain(`session-codex-home-name: ${operatorHome}`);
      // A complete config.toml, pointing at our endpoint and naming the env var the key rides in.
      expect(recorded).toContain('model = "gpt-5-codex"');
      expect(recorded).toContain('model_provider = "codex-compat"');
      expect(recorded).toContain('[model_providers.codex-compat]');
      // The endpoint the run gets is the base URL — no trailing /responses. The CLI appends that path itself
      // for a `wire_api = "responses"` provider; handing it the normalized URL made the session POST to
      // /v1/responses/responses, which the gateway answered 405 before the first token. That is a real defect
      // the first live smoke run found, and this expectation was corrected with it (see CHANGELOG 0.1.2).
      expect(recorded).toContain('base_url = "http://127.0.0.1:9/v1"');
      expect(recorded).toContain('env_key = "OPENAI_API_KEY"');
      expect(recorded).toContain('wire_api = "responses"');
      expect(recorded).not.toContain('CONFIG-MISSING');
      // No key was configured in this test, so none was handed over.
      expect(recorded).toContain('session-key-var: unset');
      // Cleanup by default: the home this session created is gone, and the operator's own home
      // was untouched throughout. The directory is named by the run's own report rather than
      // inferred from a before/after listing of the shared temp directory: a parallel worker
      // driving the same smoke leaves its own home there, which made that comparison flaky.
      const session = JSON.parse(readFileSync(out, 'utf8')) as { configDir: string; configDirKept: boolean };
      expect(session.configDirKept).toBe(false);
      expect(existsSync(join(tmpdir(), session.configDir))).toBe(false);
      expect(existsSync(operatorHome)).toBe(false);
    },
  );

  it.skipIf(process.platform !== 'win32')(
    'keeps the throwaway home only when asked, and reports its basename rather than a path',
    async () => {
      const bin = join(workDir, 'keep-bin');
      mkdirSync(bin, { recursive: true });
      const log = join(bin, 'keep.log');
      writeFileSync(log, '', 'utf8');
      writeStub(bin, log);
      process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
      const out = join(workDir, 'smoke-out.json');

      const { code, stdout } = await runCli([
        'codex-smoke',
        '--base-url',
        'http://127.0.0.1:9/v1',
        '--keep-logs',
        '--out',
        out,
      ]);

      expect(code).toBe(EXIT_OK);
      expect(stdout).toContain('(kept)');

      // The report names the throwaway home it kept; that name — not a before/after listing of
      // the shared temp directory — is what the assertions below work from.
      const written = JSON.parse(readFileSync(out, 'utf8')) as { configDir: string; configDirKept: boolean };
      expect(written.configDirKept).toBe(true);
      expect(existsSync(join(tmpdir(), written.configDir, 'config.toml'))).toBe(true);
      // The kept directory's absolute path is nowhere in the output: only its basename is.
      expect(stdout).not.toContain(join(tmpdir(), written.configDir));

      rmSync(join(tmpdir(), written.configDir), { recursive: true, force: true });
    },
  );
});
