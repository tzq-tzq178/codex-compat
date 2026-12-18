/**
 * Codex CLI smoke test.
 *
 * Purpose: the protocol suite can only prove that an endpoint speaks the
 * Responses dialect. Proving that the *Codex CLI itself* completes a session
 * against it needs the real client, so this module exists to drive one.
 *
 * Honesty rules baked in here:
 *
 *  - Nothing about the CLI's interface is assumed. The command name, the
 *    subcommand shape and the flags are read out of the CLI's own `--help`
 *    output, and the excerpt that justified the decision is carried into the
 *    report. If the help text does not confirm a flag we need, the run is
 *    reported as NOT RUN with the excerpt attached — never guessed at.
 *  - The run happens in a throwaway `CODEX_HOME`. Whatever the CLI writes
 *    (history, session logs, credentials) lands in a temporary directory, not
 *    in the operator's real configuration.
 *  - Model output, stdout and stderr are passed through the redactor before
 *    they are returned, so a CLI that echoes a token cannot leak one into a
 *    report.
 */

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import type { Redactor } from '../security/redact.js';

/** The one prompt this smoke test sends. Text only: no tools, no files. */
const SMOKE_PROMPT = 'Reply with exactly one word and nothing else: pong';
const SMOKE_EXPECTED = 'pong';

const PROBE_TIMEOUT_MS = 20_000;
const DEFAULT_RUN_TIMEOUT_MS = 120_000;
const HELP_EXCERPT_CHARS = 1200;
const OUTPUT_EXCERPT_CHARS = 4000;

/** Models are interpolated into a shell command, so only boring names are allowed. */
const MODEL_PATTERN = /^[A-Za-z0-9._:/-]{1,64}$/;

/** The provider id the smoke `config.toml` registers, so the run is recognisably ours. */
const PROVIDER_ID = 'codex-compat';

/**
 * Quote a value for a TOML basic string.
 *
 * The endpoint URL is operator input, and one stray quote or backslash would turn
 * the config handed to the CLI into a parse error at best. `\b` and `\f` are spelled
 * out because TOML has no short escape for them.
 */
function tomlString(value: string): string {
  // A literal backspace is spliced in by hand: writing it as a regex escape trips
  // `no-control-regex`, and it is the one control character that needs naming.
  const backspace = String.fromCharCode(8);
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .split(backspace)
    .join('\\b')
    .replace(/\f/g, '\\f')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

/**
 * Write the complete Codex configuration for one throwaway run.
 *
 * A `config.toml` that both names a provider and sets `wire_api = "responses"` is what
 * makes this a test of the responses *wire mode* rather than of whatever the operator's
 * own configuration happens to say: the CLI reads this file because `CODEX_HOME` points
 * at a fresh directory, and the provider entry routes that CLI at our endpoint. The key
 * travels through the environment variable the entry names (`env_key`), never in the file.
 */
function writeSmokeConfig(configDir: string, model: string, baseUrl: string): void {
  const content =
    `# Written by codex-compat for one throwaway smoke run.\n` +
    `# This directory is deleted after the run unless --keep-logs was passed.\n` +
    `model = ${tomlString(model)}\n` +
    `model_provider = ${tomlString(PROVIDER_ID)}\n` +
    `\n` +
    `[model_providers.${PROVIDER_ID}]\n` +
    `name = ${tomlString(PROVIDER_ID)}\n` +
    `base_url = ${tomlString(baseUrl)}\n` +
    `env_key = "OPENAI_API_KEY"\n` +
    `wire_api = "responses"\n`;
  writeFileSync(join(configDir, 'config.toml'), content, 'utf8');
}

/**
 * The URL the Codex CLI wants for a `wire_api = "responses"` provider.
 *
 * The CLI appends `/responses` itself, so handing it this checker's own normalized
 * endpoint (`…/v1/responses`) sends every session to `…/v1/responses/responses`; the
 * CLI then fails before the first token, which is exactly how this was found — no run
 * of the smoke path had ever been driven far enough to notice. Strip that one path
 * segment back off, and leave any other URL shape untouched.
 */
function cliProviderBaseUrl(endpoint: string): string {
  return endpoint.replace(/\/responses$/i, '');
}

/**
 * Delete the throwaway home, reporting whether it is gone.
 *
 * A failure here is normal on Windows (a file still mapped by the child), and it is not
 * worth failing the run over: the directory never held a credential, only the endpoint
 * URL and the model name the operator already typed.
 */
function discardConfigDir(configDir: string): boolean {
  try {
    rmSync(configDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * How a shell says "that command does not exist", without saying it in words.
 *
 * `spawnSync({ shell: true })` reports a missing binary as a *successful spawn of
 * the shell*: cmd.exe exits 9009 (or 1) and prints "'codex' is not recognized as
 * an internal or external command", a POSIX shell exits 127. The exit status is
 * locale-independent; the sentence is not — a Chinese-locale cmd.exe answers
 * "'codex' 不是内部或外部命令" — so the text is never parsed, only the code.
 */
const SHELL_NOT_FOUND_EXIT_CODES = new Set([126, 127, 9009]);

export interface CodexProbe {
  /** Command name that answered, when one did. */
  command: string;
  found: boolean;
  version: string | null;
  /** True when the help text confirms the subcommand and flags this module uses. */
  drivable: boolean;
  /** True when `exec --help` advertises the flag that skips the git-repo precondition. */
  skipGitRepoCheckFlag: boolean;
  notes: string[];
}

export interface SmokeRunOptions {
  model: string;
  baseUrl: string;
  apiKey: string | null;
  redactor: Redactor;
  timeoutMs?: number;
  /** Keep the throwaway `CODEX_HOME` on disk for inspection instead of deleting it. */
  keepLogs?: boolean;
}

export interface SmokeRunResult {
  attempted: boolean;
  ok: boolean;
  cliVersion: string | null;
  model: string | null;
  /**
   * Basename of the throwaway `CODEX_HOME`, never its absolute path: the path carries the
   * operator's user name, and this value ends up in a report meant to be shareable.
   */
  configDir: string | null;
  /** True when that directory was deliberately left on disk (`--keep-logs`). */
  configDirKept: boolean;
  exitCode: number | null;
  stdout: string | null;
  stderr: string | null;
  notes: string[];
}

/* ------------------------------------------------------------------ */
/* shell helper                                                        */
/* ------------------------------------------------------------------ */

/**
 * Run one command line through the platform shell and return its raw result.
 *
 * The shell is used deliberately: on Windows the CLI is a `.cmd` shim, which
 * `spawn` cannot execute without one. Every value interpolated into the line is
 * validated first (see `MODEL_PATTERN`), because a shell string built from
 * unvalidated input is an injection waiting to happen.
 */
function runLine(line: string, timeoutMs: number, env?: NodeJS.ProcessEnv): SpawnSyncReturns<string> {
  return spawnSync(line, {
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    env: env ?? process.env,
  });
}

function excerpt(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit)}…`;
}

/**
 * Is there a binary called `command` on PATH?
 *
 * Asked of the shell's own lookup built-in — `where` on Windows, `command -v`
 * elsewhere — and judged by exit status alone, because that is the only part of
 * the answer that does not change with the operator's locale.
 */
function commandExists(command: string): boolean {
  const probe = process.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
  const result = runLine(probe, PROBE_TIMEOUT_MS);
  return result.status === 0 && (result.stdout ?? '').trim().length > 0;
}

/* ------------------------------------------------------------------ */
/* probe                                                               */
/* ------------------------------------------------------------------ */

/** The command name tried first; on Windows the `.cmd` shim is tried as a fallback. */
const PRIMARY_COMMAND = 'codex';

function candidateCommands(): string[] {
  return process.platform === 'win32' ? [PRIMARY_COMMAND, 'codex.cmd'] : [PRIMARY_COMMAND];
}

/**
 * Work out whether a usable Codex CLI is installed, using only its own output.
 */
export function probeCodexCli(): CodexProbe {
  const notes: string[] = [];
  for (const command of candidateCommands()) {
    if (!commandExists(command)) {
      notes.push(`no \`${command}\` on PATH`);
      continue;
    }
    const versionResult = runLine(`${command} --version`, PROBE_TIMEOUT_MS);
    if (versionResult.error !== undefined && versionResult.status === null) {
      const reason = (versionResult.error as NodeJS.ErrnoException).code ?? String(versionResult.error.message);
      if (reason !== 'ENOENT') {
        notes.push(`\`${command} --version\` could not run: ${reason}`);
      }
      continue;
    }
    // A shell that cannot find the binary still reports through stderr/status.
    const combined = `${versionResult.stdout ?? ''}${versionResult.stderr ?? ''}`.trim();
    if (versionResult.status !== null && SHELL_NOT_FOUND_EXIT_CODES.has(versionResult.status)) {
      notes.push(`no \`${command}\` on PATH (the shell answered \`${command} --version\`)`);
      continue;
    }    if (versionResult.status !== 0 && combined === '') {
      notes.push(`\`${command} --version\` produced no output and exited ${String(versionResult.status)}`);
      continue;
    }
    const version = /(\d+\.\d+\.\d+[^\s]*)/.exec(combined)?.[1] ?? (combined === '' ? null : excerpt(combined, 120));
    notes.push(`\`${command} --version\` -> ${excerpt(combined, 200) || '(empty output)'}`);

    const helpResult = runLine(`${command} --help`, PROBE_TIMEOUT_MS);
    const help = `${helpResult.stdout ?? ''}${helpResult.stderr ?? ''}`;
    const hasExec = /\bexec\b/.test(help);
    let hasModelFlag = false;
    let hasSkipGitFlag = false;
    if (hasExec) {
      const execHelp = runLine(`${command} exec --help`, PROBE_TIMEOUT_MS);
      const execText = `${execHelp.stdout ?? ''}${execHelp.stderr ?? ''}`;
      hasModelFlag = /--model\b/.test(execText) || /\bmodel\b/.test(execText);
      hasSkipGitFlag = /--skip-git-repo-check\b/.test(execText);
      notes.push(`\`${command} exec --help\` excerpt: ${excerpt(execText, HELP_EXCERPT_CHARS)}`);
    } else {
      notes.push(`\`${command} --help\` excerpt: ${excerpt(help, HELP_EXCERPT_CHARS)}`);
    }

    const drivable = hasExec && hasModelFlag;
    if (!drivable) {
      notes.push(
        hasExec
          ? 'the exec subcommand exists but its help does not confirm the model flag; refusing to run with guessed flags'
          : 'the help output does not mention an exec subcommand; refusing to guess a session shape',
      );
    }
    return { command, found: true, version, drivable, skipGitRepoCheckFlag: hasSkipGitFlag, notes };
  }
  notes.push(`no Codex CLI answered on PATH (tried ${candidateCommands().join(', ')})`);
  return { command: PRIMARY_COMMAND, found: false, version: null, drivable: false, skipGitRepoCheckFlag: false, notes };
}

/* ------------------------------------------------------------------ */
/* run                                                                 */
/* ------------------------------------------------------------------ */

/**
 * Drive one real CLI session against `baseUrl`.
 *
 * Reports `attempted: false` with a reason rather than throwing whenever the
 * environment cannot support a fair test: no CLI, unconfirmed flags, an
 * unusable model name, or a failure to create the throwaway config home.
 */
export async function runCodexSmoke(options: SmokeRunOptions): Promise<SmokeRunResult> {
  const probe = probeCodexCli();
  const base: SmokeRunResult = {
    attempted: false,
    ok: false,
    cliVersion: probe.version,
    model: options.model,
    configDir: null,
    configDirKept: false,
    exitCode: null,
    stdout: null,
    stderr: null,
    notes: [...probe.notes],
  };

  if (!probe.found) {
    return { ...base, notes: [...base.notes, 'no CLI to drive; the smoke test was not attempted'] };
  }
  if (!probe.drivable) {
    return { ...base, notes: [...base.notes, 'the CLI interface could not be confirmed from its own help; not attempted'] };
  }
  if (!MODEL_PATTERN.test(options.model)) {
    return {
      ...base,
      notes: [...base.notes, `model name ${JSON.stringify(options.model)} is outside the accepted charset; not attempted`],
    };
  }

  const providerBaseUrl = cliProviderBaseUrl(options.baseUrl);

  let configDir: string;
  try {
    configDir = mkdtempSync(join(tmpdir(), 'codex-compat-smoke-'));
  } catch (cause) {
    return {
      ...base,
      notes: [...base.notes, `could not create a throwaway CODEX_HOME: ${(cause as Error).message}`],
    };
  }
  const homeName = basename(configDir);

  try {
    writeSmokeConfig(configDir, options.model, providerBaseUrl);
  } catch (cause) {
    discardConfigDir(configDir);
    return {
      ...base,
      notes: [...base.notes, `could not write the smoke config.toml: ${(cause as Error).message}`],
    };
  }

  const flags = ['--model', options.model];
  if (probe.skipGitRepoCheckFlag) flags.push('--skip-git-repo-check');
  // The prompt is a fixed literal, so it needs no quoting beyond the shell's own.
  const line = `${probe.command} exec ${flags.join(' ')} "${SMOKE_PROMPT}"`;

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    CODEX_HOME: configDir,
    OPENAI_BASE_URL: providerBaseUrl,
  };
  if (options.apiKey) childEnv.OPENAI_API_KEY = options.apiKey;

  const timeoutMs = options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
  const started = Date.now();
  const result = runLine(line, timeoutMs, childEnv);
  const durationMs = Date.now() - started;

  const stdout = options.redactor.text(result.stdout ?? '');
  const stderr = options.redactor.text(result.stderr ?? '');
  const keepLogs = options.keepLogs === true;
  const removed = keepLogs ? false : discardConfigDir(configDir);
  const notes = [
    ...probe.notes,
    `ran with an isolated CODEX_HOME (${homeName}, a fresh directory under the system temp dir); the operator's own configuration was not touched`,
    'that directory held a complete config.toml: a `codex-compat` provider with wire_api = "responses", pointed at the endpoint with the trailing `/responses` path removed (that CLI appends the path itself), and the key handed over through OPENAI_API_KEY rather than stored in the file',
    'OPENAI_BASE_URL and OPENAI_API_KEY were set for the child process only; the key is never printed',
    `exit code ${String(result.status)} after ${durationMs} ms${result.error ? ` (${String(result.error.message)})` : ''}`,
  ];
  if (keepLogs) {
    notes.push(`the throwaway CODEX_HOME was kept as ${homeName} (--keep-logs); remove it yourself when done`);
  } else if (removed) {
    notes.push('the throwaway CODEX_HOME was deleted after the run');
  } else {
    notes.push(`the throwaway CODEX_HOME (${homeName}) could not be deleted, most likely because a file was still in use; it holds no credential`);
  }
  if (result.error !== undefined) {
    notes.push(
      'the run did not complete cleanly (a timeout or a missing binary looks the same from here); treat this as NOT RUN, not as a failing endpoint',
    );
  }

  /**
   * The prompt asks for exactly one word, so the answer is compared as a whole
   * word. `includes('pong')` used to accept "not pong" and "pongpong", which
   * turned a wrong answer into a passing smoke test. Case is folded because a
   * model may capitalise the word; nothing else is excused.
   *
   * The answer is the last non-empty line of stdout, not the whole of it: a real
   * session prints provider warnings ("Model metadata ... not found") before the
   * answer, and grading those as part of the answer would fail every endpoint
   * that warns about anything.
   */
  const answer = (result.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1)
    ?.toLowerCase() ?? '';
  const ok = result.status === 0 && answer === SMOKE_EXPECTED;
  if (result.status === 0 && !ok) {
    notes.push(`the CLI exited cleanly but its answer (the last non-empty line of stdout) was not exactly "${SMOKE_EXPECTED}" after trimming (case-insensitive); the session did not complete as asked`);
  }

  return {
    attempted: true,
    ok,
    cliVersion: probe.version,
    model: options.model,
    configDir: homeName,
    configDirKept: keepLogs || !removed,
    exitCode: result.status,
    stdout: excerpt(stdout, OUTPUT_EXCERPT_CHARS) || null,
    stderr: excerpt(stderr, OUTPUT_EXCERPT_CHARS) || null,
    notes,
  };
}
