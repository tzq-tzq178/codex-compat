import { join, resolve } from 'node:path';

import type { OutputFormat, UrlPolicyDecision } from './types.js';
import { DEFAULT_LIMITS, type Limits } from './security/limits.js';
import { KEY_ENV_CANDIDATES } from './constants.js';
import { evaluateUrlPolicy, UrlPolicyError } from './security/url-policy.js';

/**
 * Configuration assembly: turn parsed CLI arguments into one validated `Config`.
 *
 * Decisions that must not be spread across the CLI live here: limit clamping,
 * environment-only key resolution, and the URL-policy verdict.
 */

export type MockScenarioName = 'pass' | 'fail-missing-events' | 'fail-no-tools' | 'fail-bad-stream' | 'fail-http' | 'fail-streaming-continuation' | 'off';

export interface Config {
  /** Normalized endpoint URL. Null when running purely against the mock server. */
  baseUrl: string | null;
  model: string;
  formats: OutputFormat[];
  /** Directory to write reports into; null means terminal only. */
  outDir: string | null;
  /** Report file basename without extension. */
  outBase: string;
  mock: MockScenarioName;
  limits: Limits;
  /** Environment variable actually used for the key, when one was found. */
  keyEnvName: string | null;
  /** Never logged, never serialised, never written to disk. */
  apiKey: string | null;
  /** True when the key came from the environment. */
  keySource: 'env' | 'none';
  urlDecision: UrlPolicyDecision | null;
  includeRawSnippets: boolean;
  allowRemote: boolean;
  allowPrivate: boolean;
  dryRun: boolean;
  quiet: boolean;
  /**
   * `--allow-partial-exit-0`: a restricted (`--only`) or otherwise partial run that passed exits 0
   * by request instead of 2.
   *
   * Off by default and deliberately opt-in: a partial run's level is a lower bound, so exit 2
   * ("this run does not answer the question") is the honest code, and a CI that runs part of the
   * surface on purpose has to ask for the other reading. The report says `PARTIAL` either way —
   * the escape hatch moves the exit code, never the wording.
   */
  allowPartialExit0: boolean;
  /** Warnings collected while building the config, shown in the report. */
  configWarnings: string[];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Argument names that must never exist: keys belong in the environment. */
export const FORBIDDEN_KEY_FLAGS = [
  '--api-key',
  '--key',
  '--token',
  '--apikey',
  '--api_key',
  '--auth',
  '--bearer',
  '--access-token',
] as const;

/**
 * Guard invoked *before* commander parses anything. If a plaintext key is on
 * the command line we refuse to run: argv is visible in shell history, in
 * `ps`, and in CI logs.
 */
export function assertNoPlaintextKey(argv: string[]): void {
  const hit = argv.find((arg) => {
    const name = arg.split('=')[0]?.toLowerCase() ?? '';
    return (FORBIDDEN_KEY_FLAGS as readonly string[]).includes(name);
  });
  if (hit) {
    const flag = hit.split('=')[0];
    throw new ConfigError(
      `refusing to run: "${flag}" puts a secret on the command line.\n` +
        '  Command lines leak into shell history, process listings and CI logs.\n' +
        '  Put the key in the environment instead, for example:\n' +
        '    CODEX_COMPAT_API_KEY=sk-... codex-compat check --base-url <url> --model <name>\n' +
        '  A literal "sk-..." value passed as a positional argument is also rejected.',
    );
  }
  const positional = argv.slice(2).find((arg) => !arg.startsWith('-') && /^(sk-|sk-ant-|Bearer\s)/i.test(arg));
  if (positional) {
    throw new ConfigError('refusing to run: a literal API key was passed on the command line; use an environment variable');
  }
}

export interface KeyResolution {
  name: string | null;
  value: string | null;
  source: 'env' | 'none';
  considered: string[];
}

/**
 * Resolve the key strictly from the environment.
 *
 * `--api-key-env <NAME>` (if given) reads that variable and only that one: a
 * name that is unset (or empty) is a refusal, not a fallback to another name.
 * Without it the candidates are CODEX_COMPAT_API_KEY, then OPENAI_API_KEY. An
 * empty string counts as "not set" so a stray `export OPENAI_API_KEY=` in a
 * shell profile does not produce a confusing 401.
 */
export function resolveApiKey(envSource: NodeJS.ProcessEnv, explicitEnvName?: string): KeyResolution {
  const considered: string[] = [];
  const candidates = explicitEnvName ? [explicitEnvName] : [...KEY_ENV_CANDIDATES];
  considered.push(...candidates);
  for (const name of candidates) {
    const raw = envSource[name];
    if (raw && raw.trim().length > 0) {
      return { name, value: raw.trim(), source: 'env', considered };
    }
  }
  return { name: null, value: null, source: 'none', considered };
}

const FORMAT_ALIASES: Record<string, OutputFormat> = {
  terminal: 'terminal',
  tty: 'terminal',
  md: 'md',
  markdown: 'md',
  html: 'html',
  json: 'json',
};

export function parseFormats(input: string | string[] | undefined, warnings: string[]): OutputFormat[] {
  if (!input) return ['terminal'];
  const raw = Array.isArray(input) ? input : input.split(',');
  const out: OutputFormat[] = [];
  for (const item of raw) {
    const key = item.trim().toLowerCase();
    if (!key) continue;
    const mapped = FORMAT_ALIASES[key];
    if (!mapped) {
      warnings.push(`unknown --format "${item.trim()}" ignored (expected terminal|md|html|json)`);
      continue;
    }
    if (!out.includes(mapped)) out.push(mapped);
  }
  if (out.length === 0) {
    warnings.push('no valid --format value given; falling back to terminal');
    out.push('terminal');
  }
  return out;
}

export interface BuildConfigInput {
  baseUrl?: string;
  model?: string;
  formats?: string | string[];
  outDir?: string;
  outBase?: string;
  mock?: string;
  maxRequests?: number;
  timeout?: number;
  idleTimeout?: number;
  maxResponseBytes?: number;
  apiKeyEnv?: string;
  includeRawSnippets?: boolean;
  allowRemote?: boolean;
  allowPrivate?: boolean;
  dryRun?: boolean;
  quiet?: boolean;
  allowPartialExit0?: boolean;
  env?: NodeJS.ProcessEnv;
}

export const MOCK_SCENARIOS: MockScenarioName[] = [
  'off',
  'pass',
  'fail-missing-events',
  'fail-no-tools',
  'fail-bad-stream',
  'fail-http',
  'fail-streaming-continuation',
];

/**
 * Report file names are operator-chosen output names, not free-form paths.
 *
 * WKBD P3: a 300-character `--out-base` used to survive every check and then
 * fail deep in `writeFileSync` with a bare ENOENT, after the whole suite had
 * already spent requests. Validate here, before anything runs. The 240-character
 * path cap is deliberately below Windows' 260 MAX_PATH so the longest report
 * extension (`.html`) still fits inside the common non-long-path limit.
 */
function validateOutBase(input: BuildConfigInput): string {
  const base = input.outBase ?? 'codex-compat-report';
  const hasControl = [...base].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
  if (!base || base.trim() !== base || base === '.' || base === '..' || hasControl || /[\\/:*?"<>|]/.test(base)) {
    throw new ConfigError(`invalid --out-base "${base}"; use a plain file name without path separators or reserved characters`);
  }
  if (base.length > 100) {
    throw new ConfigError(`--out-base must be at most 100 characters (got ${base.length}); shorten it before running`);
  }
  const longestPath = join(resolve(input.outDir ?? '.'), `${base}.html`).length;
  if (longestPath > 240) {
    throw new ConfigError(
      `--out-base would make a report path ${longestPath} characters long; keep it under 240 ` +
        '(shorten --out or --out-base)',
    );
  }
  return base;
}

export function buildConfig(input: BuildConfigInput): Config {
  const warnings: string[] = [];
  const env = input.env ?? process.env;
  const mock = normalizeMock(input.mock);
  const outBase = validateOutBase(input);

  const limits: Limits = {
    maxRequests: clamp(input.maxRequests, DEFAULT_LIMITS.maxRequests, 1, 64, '--max-requests', warnings),
    timeoutMs: clamp(input.timeout, DEFAULT_LIMITS.timeoutMs, 1000, 300_000, '--timeout', warnings),
    // Floor is lower than --timeout's: a stall probe is useful at a few hundred
    // milliseconds, and the two deadlines are configured independently on
    // purpose (see Limits.idleTimeoutMs).
    idleTimeoutMs: clamp(input.idleTimeout, DEFAULT_LIMITS.idleTimeoutMs, 200, 300_000, '--idle-timeout', warnings),
    maxResponseBytes: clamp(
      input.maxResponseBytes,
      DEFAULT_LIMITS.maxResponseBytes,
      1024,
      32 * 1024 * 1024,
      '--max-response-bytes',
      warnings,
    ),
    maxRedirects: DEFAULT_LIMITS.maxRedirects,
    maxSnippetBytes: DEFAULT_LIMITS.maxSnippetBytes,
  };

  const key = resolveApiKey(env, input.apiKeyEnv);
  /*
   * Scope-1 (P0): a missing or empty credential is a configuration problem, not a result about
   * the endpoint. A previous build only warned here, sent the run anyway and reported NOT-READY
   * — which reads like "this gateway is incompatible" when all that was measured was its 401.
   * The refusal itself lives in the check command, ahead of the first request; this warning is
   * what a caller who builds a config without running anything still sees.
   */
  if (key.source === 'none' && mock === 'off') {
    const named =
      input.apiKeyEnv === undefined
        ? 'no API key was found'
        : `--api-key-env ${input.apiKeyEnv} is set but that variable is empty or missing`;
    warnings.push(`${named}; the check command stops before the first request — a run without a credential would only measure the gateway's rejection of an empty one`);
  }
  if (input.apiKeyEnv && key.source === 'none' && mock !== 'off') {
    warnings.push(`--api-key-env ${input.apiKeyEnv} is set but that variable is empty or missing (no request is sent in a --mock run)`);
  }

  let urlDecision: UrlPolicyDecision | null = null;
  if (mock === 'off') {
    if (!input.baseUrl) {
      throw new ConfigError(
        'no target given. Use --base-url <url> --model <name>, or run entirely offline with --mock pass',
      );
    }
    try {
      urlDecision = evaluateUrlPolicy(input.baseUrl, {
        allowRemote: Boolean(input.allowRemote),
        allowPrivate: Boolean(input.allowPrivate),
        dryRun: Boolean(input.dryRun),
      });
    } catch (error) {
      if (error instanceof UrlPolicyError) throw new ConfigError(error.message);
      throw error;
    }
  } else if (input.baseUrl) {
    warnings.push('--base-url is ignored while --mock is active; the mock server is local by design');
  }
  if (mock !== 'off' && input.model?.trim()) {
    warnings.push(
      '--model has no effect on --mock runs; the bundled fake endpoint replays fixed fixture responses ' +
        '(the value is still recorded in the report)',
    );
  }

  return {
    baseUrl: urlDecision ? urlDecision.normalizedUrl : null,
    model: input.model?.trim() || 'gpt-5-codex',
    formats: parseFormats(input.formats, warnings),
    outDir: input.outDir ?? null,
    outBase,
    mock,
    limits,
    keyEnvName: key.name,
    apiKey: key.value,
    keySource: key.source,
    urlDecision,
    includeRawSnippets: Boolean(input.includeRawSnippets),
    allowRemote: Boolean(input.allowRemote),
    allowPrivate: Boolean(input.allowPrivate),
    dryRun: Boolean(input.dryRun),
    quiet: Boolean(input.quiet),
    allowPartialExit0: Boolean(input.allowPartialExit0),
    configWarnings: warnings,
  };
}

/**
 * An unknown `--mock` name is a parameter error, not a fallback. Treating it as
 * "off" once meant `--mock nope --base-url <real-url> --allow-remote` quietly
 * stopped simulating and spent real requests against a real endpoint; refusing
 * is the safe reading, and it puts the allowed names in front of the user.
 */
function normalizeMock(value: string | undefined): MockScenarioName {
  if (!value) return 'off';
  const normalized = value.trim().toLowerCase();
  if ((MOCK_SCENARIOS as string[]).includes(normalized)) return normalized as MockScenarioName;
  throw new ConfigError(`unknown --mock "${value}"; expected one of ${MOCK_SCENARIOS.join('|')}`);
}

function clamp(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  flag: string,
  warnings: string[],
): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    warnings.push(`${flag} must be a positive number; using ${fallback}`);
    return fallback;
  }
  if (value < min) {
    warnings.push(`${flag}=${value} is below the minimum ${min}; clamped`);
    return min;
  }
  if (value > max) {
    warnings.push(`${flag}=${value} exceeds the hard ceiling ${max}; clamped`);
    return max;
  }
  return Math.floor(value);
}
