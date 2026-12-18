/**
 * The smoke path must hand the Codex CLI a *base* URL, not this checker's normalized endpoint.
 *
 * Driving a real CLI is what caught this defect: the CLI appends `/responses` itself for a
 * provider that declares `wire_api = "responses"`, so a `base_url` ending in `/responses`
 * pointed every session at `/v1/responses/responses` and it failed before the first token.
 * The first real run of the smoke (Codex CLI 0.179.0 against a local LiteLLM gateway) exited
 * 1 with no stdout at all; the same CLI against the same gateway completed the turn as soon
 * as the path was corrected. These tests keep the URL shape pinned without needing a real
 * Codex installation: a stub CLI on PATH plays the part of the CLI and prints what it received.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runCodexSmoke } from '../src/codex-smoke/index.js';
import { Redactor } from '../src/security/redact.js';

/** Script body for the stub CLI: answers `--version`, `--help`, `exec --help` and `exec`. */
const STUB_POSIX = `#!/bin/sh
case "$1" in
  --version) echo "codex-cli 0.179.0-stub" ;;
  --help)
    echo "Usage: codex <command>"
    echo "  exec   Run a task non-interactively"
    ;;
  exec)
    if [ "$2" = "--help" ]; then
      echo "Usage: codex exec [OPTIONS] [PROMPT]"
      echo "  --model <MODEL>            Model to use"
      echo "  --skip-git-repo-check      Allow running outside a repository"
      exit 0
    fi
    echo "OPENAI_BASE_URL=\${OPENAI_BASE_URL}"
    echo "\${SMOKE_STUB_ANSWER:-pong}"
    ;;
  *) exit 1 ;;
esac
`;

const STUB_WINDOWS = `@echo off
if "%~1"=="--version" (echo codex-cli 0.179.0-stub & exit /b 0)
if "%~1"=="--help" (echo Usage: codex ^<command^> & echo   exec  Run a task non-interactively & exit /b 0)
if "%~1"=="exec" (
  if "%~2"=="--help" (
    echo Usage: codex exec [OPTIONS] [PROMPT]
    echo   --model ^<MODEL^>            Model to use
    echo   --skip-git-repo-check      Allow running outside a repository
    exit /b 0
  )
  echo OPENAI_BASE_URL=%OPENAI_BASE_URL%
  if "%SMOKE_STUB_ANSWER%"=="" echo pong
  if not "%SMOKE_STUB_ANSWER%"=="" echo %SMOKE_STUB_ANSWER%
  exit /b 0
)
exit /b 1
`;

let scratch: string;
let binDir: string;
let previousPath: string | undefined;

function installStubCli(): void {
  const name = process.platform === 'win32' ? 'codex.cmd' : 'codex';
  const file = join(binDir, name);
  writeFileSync(file, process.platform === 'win32' ? STUB_WINDOWS : STUB_POSIX, 'utf8');
  if (process.platform !== 'win32') chmodSync(file, 0o755);
}

/** The throwaway CODEX_HOME the run leaves behind, read back from its reported basename. */
function readSmokeConfig(configDirName: string): string {
  return readFileSync(join(tmpdir(), configDirName, 'config.toml'), 'utf8');
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'codex-smoke-test-'));
  binDir = join(scratch, 'bin');
  mkdirSync(binDir, { recursive: true });
  installStubCli();
  previousPath = process.env.PATH;
  process.env.PATH = process.env.PATH === undefined ? binDir : `${binDir}${delimiter}${process.env.PATH}`;
});

afterEach(() => {
  if (previousPath === undefined) delete process.env.PATH;
  else process.env.PATH = previousPath;
  rmSync(scratch, { recursive: true, force: true });
});

/** The stub prints what the child received, one fact per line. */
function stdoutLines(text: string | null): string[] {
  return (text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

describe('codex smoke: the URL handed to the CLI', () => {
  it('strips the /responses path the CLI appends itself', async () => {
    const result = await runCodexSmoke({
      model: 'codex-golden',
      baseUrl: 'http://127.0.0.1:4123/v1/responses',
      apiKey: 'smoke-test-key',
      redactor: new Redactor(),
      keepLogs: true,
    });

    expect(result.attempted).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.cliVersion).toBe('0.179.0-stub');

    // The stub prints the base URL it was handed; it must be the base, not the normalized endpoint.
    const lines = stdoutLines(result.stdout);
    expect(lines).toContain('OPENAI_BASE_URL=http://127.0.0.1:4123/v1');
    expect(lines).not.toContain('OPENAI_BASE_URL=http://127.0.0.1:4123/v1/responses');

    const config = readSmokeConfig(result.configDir ?? '');
    expect(config).toContain('base_url = "http://127.0.0.1:4123/v1"');
    expect(config).not.toContain('/responses');
    expect(config).toContain('wire_api = "responses"');

    const notes = result.notes.join('\n');
    expect(notes).toContain('trailing `/responses` path removed');
  });

  it('leaves a URL that carries no /responses path untouched', async () => {
    const result = await runCodexSmoke({
      model: 'codex-golden',
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: 'smoke-test-key',
      redactor: new Redactor(),
      keepLogs: true,
    });

    expect(result.ok).toBe(true);
    expect(stdoutLines(result.stdout)).toContain('OPENAI_BASE_URL=http://127.0.0.1:9/v1');
    expect(readSmokeConfig(result.configDir ?? '')).toContain('base_url = "http://127.0.0.1:9/v1"');
  });
});

describe('codex smoke: the answer has to be the answer', () => {
  it('does not accept a reply that merely contains the expected word', async () => {
    // The old check used `includes('pong')`, so "not pong" and "pongpong" passed
    // as a working session. The stub answers whatever this variable says.
    process.env.SMOKE_STUB_ANSWER = 'not pong';

    try {
      const result = await runCodexSmoke({
        model: 'codex-golden',
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'smoke-test-key',
        redactor: new Redactor(),
        keepLogs: true,
      });

      expect(result.attempted).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.stdout ?? '').toContain('not pong');
      expect(result.notes.join('\n')).toContain('pong');
    } finally {
      delete process.env.SMOKE_STUB_ANSWER;
    }
  });
});
