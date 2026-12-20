/**
 * `codex-compat doctor` — the offline half of this tool.
 *
 * `check` answers "does this endpoint run Codex" by sending requests. The doctor
 * answers the question that comes *before* that: is the config the operator already
 * has even pointing anywhere sensible? It reads `~/.codex/config.toml`, prints the
 * base URL, the URL the Codex CLI will actually compose from it, the `wire_api`, and
 * whether the variable named by `env_key` exists — and it does none of the three
 * things that would make that answer expensive: it reads no key value, sends no
 * request, and needs no network at all.
 *
 * The error patterns it reports are the ones that silently produce a plausible-looking
 * config: `/v1` doubled or missing, a base URL that already ends in `/responses` (the
 * CLI appends its own), plain `http` to a host that is not this machine, and a
 * `wire_api` that is not `responses`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { evaluateUrlPolicy, UrlPolicyError } from '../security/url-policy.js';
import { parseToml, tomlString, type TomlProblem } from './toml.js';

export type DoctorStatus = 'ok' | 'config-problems' | 'unreadable';
export type DoctorPathSource = 'explicit' | 'codex-home' | 'default';

export interface DoctorFinding {
  /** Stable code, so a test can assert the pattern rather than the wording. */
  code: string;
  severity: 'problem' | 'note';
  message: string;
  line: number | null;
}

export interface DoctorReport {
  configPath: string;
  pathSource: DoctorPathSource;
  exists: boolean;
  status: DoctorStatus;
  parse: { ok: boolean; problems: TomlProblem[]; keyCount: number; tableCount: number };
  provider: {
    name: string | null;
    nameLine: number | null;
    baseUrl: string | null;
    baseUrlLine: number | null;
    wireApi: string | null;
    wireApiLine: number | null;
    envKey: string | null;
    envKeyLine: number | null;
    /** `true`/`false` for "the variable exists in this process's environment"; null when unknown. */
    envKeySet: boolean | null;
  };
  requestUrl: { value: string | null; normalization: string | null; error: string | null };
  findings: DoctorFinding[];
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return LOOPBACK.has(host) || host.endsWith('.localhost') || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Where a doctor run reads from: `--config`, then `$CODEX_HOME`, then the home directory. */
export function resolveDoctorConfigPath(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): { path: string; source: DoctorPathSource } {
  if (explicit !== undefined && explicit.trim() !== '') {
    return { path: resolve(explicit), source: 'explicit' };
  }
  const codexHome = env.CODEX_HOME;
  if (codexHome !== undefined && codexHome.trim() !== '') {
    return { path: join(resolve(codexHome), 'config.toml'), source: 'codex-home' };
  }
  return { path: join(home, '.codex', 'config.toml'), source: 'default' };
}

/** Build the report. Pure: it reads the file, never the environment's key values. */
export function buildDoctorReport(
  configPath: string,
  pathSource: DoctorPathSource,
  env: NodeJS.ProcessEnv = process.env,
): DoctorReport {
  const findings: DoctorFinding[] = [];
  if (!existsSync(configPath)) {
    return {
      configPath,
      pathSource,
      exists: false,
      status: 'unreadable',
      parse: { ok: false, problems: [], keyCount: 0, tableCount: 0 },
      provider: {
        name: null,
        nameLine: null,
        baseUrl: null,
        baseUrlLine: null,
        wireApi: null,
        wireApiLine: null,
        envKey: null,
        envKeyLine: null,
        envKeySet: null,
      },
      requestUrl: { value: null, normalization: null, error: null },
      findings: [
        {
          code: 'config-missing',
          severity: 'problem',
          message: `no config file at ${configPath} — the Codex CLI will use its built-in defaults, which this diagnostic does not describe`,
          line: null,
        },
      ],
    };
  }

  let raw: string;
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch (error) {
    return {
      configPath,
      pathSource,
      exists: true,
      status: 'unreadable',
      parse: { ok: false, problems: [], keyCount: 0, tableCount: 0 },
      provider: {
        name: null,
        nameLine: null,
        baseUrl: null,
        baseUrlLine: null,
        wireApi: null,
        wireApiLine: null,
        envKey: null,
        envKeyLine: null,
        envKeySet: null,
      },
      requestUrl: { value: null, normalization: null, error: null },
      findings: [
        {
          code: 'config-unreadable',
          severity: 'problem',
          message: `config file could not be read: ${error instanceof Error ? error.message : String(error)}`,
          line: null,
        },
      ],
    };
  }

  const document = parseToml(raw);
  const tableCount = new Set([...document.values.keys()].map((key) => key.split('.').slice(0, -1).join('.'))).size;

  for (const problem of document.problems) {
    findings.push({
      code: 'toml-problem',
      severity: 'problem',
      message: problem.message,
      line: problem.line,
    });
  }

  const providerName = tomlString(document, 'model_provider');
  const provider = providerName.value;
  const prefix = provider === null ? null : `model_providers.${provider}`;
  const baseUrl = prefix === null ? { value: null, line: null } : tomlString(document, `${prefix}.base_url`);
  const wireApi = prefix === null ? { value: null, line: null } : tomlString(document, `${prefix}.wire_api`);
  const envKey = prefix === null ? { value: null, line: null } : tomlString(document, `${prefix}.env_key`);

  if (provider === null) {
    findings.push({
      code: 'no-model-provider',
      severity: 'note',
      message: 'model_provider is not set: the Codex CLI will use its built-in OpenAI provider, so none of the checks below describe the endpoint a run would use',
      line: null,
    });
  } else if (!document.values.has(`${prefix}.base_url`) && !document.values.has(prefix ?? '')) {
    if (![...document.values.keys()].some((key) => key.startsWith(`${prefix}.`))) {
      findings.push({
        code: 'missing-provider-table',
        severity: 'problem',
        message: `model_provider = "${provider}" but there is no [${prefix}] table in this file`,
        line: providerName.line,
      });
    } else if (baseUrl.value === null) {
      findings.push({
        code: 'missing-base-url',
        severity: 'problem',
        message: `[${prefix}] has no base_url: the Codex CLI cannot tell where to send requests`,
        line: null,
      });
    }
  }

  let requestUrl: DoctorReport['requestUrl'] = { value: null, normalization: null, error: null };
  if (baseUrl.value !== null) {
    try {
      const decision = evaluateUrlPolicy(baseUrl.value);
      requestUrl = {
        value: decision.normalizedUrl,
        normalization: decision.normalization,
        error: null,
      };
      for (const note of decision.notes) {
        findings.push({ code: 'url-note', severity: 'note', message: note, line: baseUrl.line });
      }
    } catch (error) {
      const message = error instanceof UrlPolicyError ? error.message : String(error);
      requestUrl = { value: null, normalization: null, error: message };
      findings.push({
        code: 'unusable-base-url',
        severity: 'problem',
        message: `base_url cannot be used: ${message}`,
        line: baseUrl.line,
      });
    }

    const lower = baseUrl.value.trim().toLowerCase();
    if (/\/v1\/v1(\/|$)/.test(lower)) {
      findings.push({
        code: 'double-v1',
        severity: 'problem',
        message: 'base_url repeats /v1 — the Codex CLI appends /responses to this path, so requests would go to …/v1/v1/responses',
        line: baseUrl.line,
      });
    } else if (/\/responses(\/|$)/.test(lower)) {
      findings.push({
        code: 'duplicated-responses',
        severity: 'problem',
        message: 'base_url already ends in /responses — the Codex CLI appends its own, so requests would go to …/responses/responses',
        line: baseUrl.line,
      });
    } else if (!/\/v1(\/|$)/.test(lower)) {
      findings.push({
        code: 'missing-v1',
        severity: 'problem',
        message: 'base_url carries no /v1 path segment — the CLI would post to <host>/responses (or <host>//responses after this tool normalizes it), which is not where OpenAI-compatible gateways serve',
        line: baseUrl.line,
      });
    }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl.value.trim())) {
      findings.push({
        code: 'missing-scheme',
        severity: 'note',
        message: 'base_url has no scheme; https:// is assumed — write it out explicitly so the intent is visible',
        line: baseUrl.line,
      });
    }
    if (lower.startsWith('http://')) {
      const host = lower.replace(/^http:\/\//, '').split(/[/?#]/)[0] ?? '';
      const hostname = host.replace(/:\d+$/, '');
      if (!isLoopbackHost(hostname)) {
        findings.push({
          code: 'plain-http',
          severity: 'problem',
          message: 'plain HTTP to a host that is not this machine: the key and the transcript would travel unencrypted',
          line: baseUrl.line,
        });
      }
    }
  }

  if (provider !== null && wireApi.value === null) {
    findings.push({
      code: 'wire-api-unset',
      severity: 'problem',
      message: `[${prefix}] does not set wire_api = "responses"; the Codex CLI would use its default wire format, which is not the one this tool's verdicts describe`,
      line: null,
    });
  } else if (wireApi.value !== null && wireApi.value.trim().toLowerCase() !== 'responses') {
    findings.push({
      code: 'wire-api-not-responses',
      severity: 'problem',
      message: `wire_api = "${wireApi.value}" — the Codex CLI's Responses dialect needs wire_api = "responses"`,
      line: wireApi.line,
    });
  }

  let envKeySet: boolean | null = null;
  if (provider !== null && envKey.value === null) {
    findings.push({
      code: 'env-key-unset-in-config',
      severity: 'note',
      message: `[${prefix}] sets no env_key — either the provider is meant to be keyless, or nothing tells the CLI which variable holds the key`,
      line: null,
    });
  } else if (envKey.value !== null) {
    envKeySet = Object.prototype.hasOwnProperty.call(env, envKey.value) && env[envKey.value] !== undefined && env[envKey.value] !== '';
    // The value itself is never read, printed, hashed or compared.
    if (!envKeySet) {
      findings.push({
        code: 'env-key-absent',
        severity: 'problem',
        message: `env_key = "${envKey.value}" but that variable is not set in this environment (its value is not read by this command)`,
        line: envKey.line,
      });
    }
  }

  const problems = findings.filter((finding) => finding.severity === 'problem');
  return {
    configPath,
    pathSource,
    exists: true,
    status: document.problems.length > 0 ? 'unreadable' : problems.length > 0 ? 'config-problems' : 'ok',
    parse: { ok: document.problems.length === 0, problems: document.problems, keyCount: document.values.size, tableCount },
    provider: {
      name: provider,
      nameLine: providerName.line,
      baseUrl: baseUrl.value,
      baseUrlLine: baseUrl.line,
      wireApi: wireApi.value,
      wireApiLine: wireApi.line,
      envKey: envKey.value,
      envKeyLine: envKey.line,
      envKeySet,
    },
    requestUrl,
    findings,
  };
}

function lineSuffix(line: number | null): string {
  return line === null ? '' : `  (line ${line})`;
}

/** The human-readable form. Deliberately plain text: it is read in a terminal, in an issue. */
export function formatDoctorReport(report: DoctorReport): string {
  const out: string[] = [];
  out.push('codex-compat doctor — offline config check (reads no key value, sends no request, needs no network)');
  out.push('');
  out.push(`config:   ${report.configPath}   (${report.pathSource === 'explicit' ? 'from --config' : report.pathSource === 'codex-home' ? 'from $CODEX_HOME' : 'default location'})`);
  if (!report.exists) {
    out.push('status:   no config file here');
  } else {
    out.push(`parsed:   ${report.parse.ok ? 'ok' : `${report.parse.problems.length} problem(s)`} (${report.parse.keyCount} keys, ${report.parse.tableCount} tables)`);
  }
  const provider = report.provider;
  out.push('');
  out.push(`provider: ${provider.name ?? '(model_provider not set)'}${lineSuffix(provider.nameLine)}`);
  out.push(`base_url: ${provider.baseUrl ?? '(not set)'}${lineSuffix(provider.baseUrlLine)}`);
  out.push(`wire_api: ${provider.wireApi ?? '(not set)'}${lineSuffix(provider.wireApiLine)}`);
  out.push(
    `env_key:  ${provider.envKey ?? '(not set)'}${
      provider.envKeySet === null ? '' : provider.envKeySet ? '   variable is set (value not read)' : '   variable is NOT set (value not read)'
    }${lineSuffix(provider.envKeyLine)}`,
  );
  out.push('');
  out.push('request URL the Codex CLI composes from this base_url:');
  out.push(`  ${report.requestUrl.value ?? `(none — ${report.requestUrl.error ?? 'no base_url'})`}${report.requestUrl.normalization === null ? '' : `   [${report.requestUrl.normalization}]`}`);
  out.push('');
  const problems = report.findings.filter((finding) => finding.severity === 'problem');
  const notes = report.findings.filter((finding) => finding.severity === 'note');
  out.push(problems.length === 0 ? 'problems: none' : `problems (${problems.length}):`);
  for (const finding of problems) out.push(`  - ${finding.code}: ${finding.message}${lineSuffix(finding.line)}`);
  if (notes.length > 0) {
    out.push(`notes (${notes.length}):`);
    for (const finding of notes) out.push(`  - ${finding.code}: ${finding.message}${lineSuffix(finding.line)}`);
  }
  out.push('');
  out.push(
    report.status === 'ok'
      ? 'exit code 0 — no configuration problem found'
      : report.status === 'config-problems'
        ? 'exit code 1 — configuration problems found'
        : 'exit code 2 — the config could not be read or parsed',
  );
  return out.join('\n');
}

/** Exit-code mapping, in one place: 0 clean, 1 config problems, 2 unreadable/unparsable. */
export function doctorExitCode(report: DoctorReport): number {
  if (report.status === 'unreadable') return 2;
  return report.status === 'config-problems' ? 1 : 0;
}
