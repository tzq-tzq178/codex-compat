/**
 * `codex-compat doctor` — the offline half of this tool.
 *
 * `check` answers "does this endpoint run Codex" by sending requests. The doctor
 * answers the question that comes *before* that: is the config the operator already
 * has even pointing anywhere sensible? It reads `~/.codex/config.toml`, prints the
 * base URL (redacted if it carries credentials), the URL the Codex CLI will actually
 * compose from it, the `wire_api`, and whether the variable named by `env_key` is set
 * and non-empty — and it does none of the three things that would make that answer
 * expensive: it never prints, stores or sends a key value, it sends no request, and it
 * needs no network at all.
 *
 * The request URL follows the Codex CLI's own rule (trim trailing slashes, append
 * `/responses`), *not* `check`'s endpoint normalization — borrowing that rule made the
 * printed URL contradict doctor's own findings.
 *
 * The error patterns it reports are the ones that silently produce a plausible-looking
 * config: `/v1` doubled or missing, a base URL that already ends in `/responses` (the
 * CLI appends its own), plain `http` to a host that is not this machine, and a
 * `wire_api` that is not `responses`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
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
    /** `true`/`false` for "the variable exists and is non-empty"; null when unknown. Its value is never printed, stored or sent. */
    envKeySet: boolean | null;
  };
  /** The URL the Codex CLI composes from `base_url`. `redacted` marks a value that hid credentials. */
  requestUrl: { value: string | null; normalization: string | null; error: string | null; redacted: boolean };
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
      requestUrl: { value: null, normalization: null, error: null, redacted: false },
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
      requestUrl: { value: null, normalization: null, error: null, redacted: false },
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
  // F4: keys at the file's root live in the implicit root scope; counting that empty name as a
  // table made a config with a single [table] report "2 tables".
  const scopes = new Set(
    [...document.values.keys()]
      .map((key) => key.split('.').slice(0, -1).join('.'))
      .filter((scope) => scope !== ''),
  );
  const tableCount = scopes.size;

  for (const problem of document.problems) {
    findings.push({
      code: 'toml-problem',
      severity: 'problem',
      message: problem.message,
      line: problem.line,
    });
  }

  if (document.problems.length > 0) {
    // F5: with an unparsable file the derived checks have nothing to stand on. "no [table]", "no
    // wire_api", "no env_key" printed beside three parse errors read as four independent defects,
    // so this stops here, reports the parse problems alone, and lets the caller exit 2.
    return {
      configPath,
      pathSource,
      exists: true,
      status: 'unreadable',
      parse: { ok: false, problems: document.problems, keyCount: document.values.size, tableCount: 0 },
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
      requestUrl: { value: null, normalization: null, error: null, redacted: false },
      findings,
    };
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

  let requestUrl: DoctorReport['requestUrl'] = { value: null, normalization: null, error: null, redacted: false };
  // The base_url as this output may show it. Unusable input is named by a placeholder: the
  // operator's string may carry credentials or be nonsense, and it is never echoed back.
  let baseUrlDisplay: string | null = null;
  if (baseUrl.value !== null) {
    const composition = composeCliRequestUrl(baseUrl.value);
    if (composition.error !== null) {
      baseUrlDisplay = '<unusable base_url>';
      requestUrl = { value: null, normalization: null, error: composition.error, redacted: false };
      findings.push({
        code: 'unusable-base-url',
        severity: 'problem',
        message: `base_url cannot be used: ${composition.error}`,
        line: baseUrl.line,
      });
    } else {
      const redaction = redactUrl(composition.value ?? '');
      baseUrlDisplay = redactUrl(baseUrl.value).display;
      requestUrl = {
        value: redaction.display,
        normalization: composition.normalization,
        error: null,
        redacted: redaction.redacted,
      };
      if (redaction.redacted) {
        findings.push({
          code: 'credentials-in-base-url',
          severity: 'problem',
          message:
            'base_url carries credentials (user information, or a query or fragment): this output shows a redacted form — keep the key in the variable named by env_key instead',
          line: baseUrl.line,
        });
      }
      const composedUrl = requestUrl.value ?? '(no base_url)';
      // F7: the path checks read the path the parse produced, so a query string cannot make a
      // pattern miss, and every message quotes the same composed URL the report prints.
      const composedPath = composition.path ?? '';
      if (/\/v1\/v1(\/|$)/.test(composedPath)) {
        findings.push({
          code: 'double-v1',
          severity: 'problem',
          message: `base_url repeats /v1 — the Codex CLI trims the trailing slash and appends /responses, so requests would go to ${composedUrl}`,
          line: baseUrl.line,
        });
      } else if (/\/responses$/i.test(composedPath)) {
        findings.push({
          code: 'duplicated-responses',
          severity: 'problem',
          message: `base_url already ends in /responses — the Codex CLI appends its own, so requests would go to ${composedUrl}`,
          line: baseUrl.line,
        });
      } else if (!/\/v1(\/|$)/.test(composedPath)) {
        findings.push({
          code: 'missing-v1',
          severity: 'problem',
          message: `base_url carries no /v1 path segment — the Codex CLI appends /responses, so requests would go to ${composedUrl}; OpenAI-compatible gateways normally serve /v1/responses`,
          line: baseUrl.line,
        });
      }
      if (!composition.hasScheme) {
        findings.push({
          code: 'missing-scheme',
          severity: 'note',
          message: 'base_url has no scheme; https:// is assumed — write it out explicitly so the intent is visible',
          line: baseUrl.line,
        });
      }
      if (composition.protocol === 'http:' && !isLoopbackHost(composition.hostname ?? '')) {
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
    // "set" means set and non-empty: an empty key behaves like an unset one, so that is exactly
    // what the report claims. Comparing against '' is not reading the value for any purpose
    // beyond that — none of it is ever printed, stored, hashed or sent.
    const rawValue = env[envKey.value];
    envKeySet = Object.prototype.hasOwnProperty.call(env, envKey.value) && rawValue !== undefined && rawValue !== '';
    if (!envKeySet) {
      findings.push({
        code: 'env-key-absent',
        severity: 'problem',
        message: `env_key = "${envKey.value}" but that variable is not set (or is empty) in this environment; its value is never printed, stored or sent by this command`,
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
      baseUrl: baseUrlDisplay,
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

/**
 * How the Codex CLI composes a request URL: it trims trailing slashes off `base_url` and appends
 * `/responses`. This is measured, not assumed — a `base_url` that already ended in `/responses`
 * made the CLI post to `…/responses/responses` (this tool's own 0.1.2 regression, recorded in
 * `docs/cases/l2-self-hosted-gateway.md`), and the real gateway run under
 * `gui-acceptance/evidence/real-codex-cli/` posts to `<base_url>/responses`.
 *
 * `check` normalizes endpoints differently (it may add `/v1`). Reusing that rule here — as this
 * command first did — printed a request URL that contradicted doctor's own findings, so doctor
 * owns this rule and the findings quote the URL it produces.
 */
function composeCliRequestUrl(
  rawBaseUrl: string,
): { value: string | null; normalization: string | null; error: string | null; path: string | null; hostname: string | null; protocol: string | null; hasScheme: boolean } {
  const empty = { value: null, normalization: null, path: null, hostname: null, protocol: null, hasScheme: false };
  const trimmed = rawBaseUrl.trim();
  if (trimmed === '') return { ...empty, error: 'base_url is empty' };
  const trimmedSlash = trimmed.replace(/\/+$/, '');
  if (trimmedSlash === '') return { ...empty, error: 'base_url is only slashes' };
  // A URL never contains raw whitespace: `not a url` would otherwise parse as host `not`.
  if (/\s/.test(trimmedSlash)) return { ...empty, error: 'base_url contains whitespace, so it is not a URL' };
  // A backslash is a Windows path artefact or a typo. WHATWG silently rewrites `host\v1` into
  // `host/v1` for http(s), which would produce a finding about a URL nobody wrote.
  if (trimmedSlash.includes('\\')) return { ...empty, error: 'base_url contains a backslash, so it is not a URL' };
  // F7: an address without a scheme is an address, not an error — the CLI needs an absolute URL,
  // so `https://` is assumed and the report says so as a note. Everything else is parsed by
  // WHATWG rules, which reject `not a url`, `ht!tp://…`, `https://` and any protocol but http(s).
  // The errors name the shape of the problem and never repeat the operator's string: that string
  // may carry credentials, and this output is read in terminals and pasted into issues.
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmedSlash);
  // A `://` that no valid scheme precedes is a typo, not an address: WHATWG would read
  // `ht!tp://host` as host `ht` plus path `!tp//host`, and then report a problem about the wrong
  // thing.
  if (!hasScheme && trimmedSlash.includes('://')) {
    return { ...empty, error: 'base_url looks like it carries a scheme, but that is not a URL scheme' };
  }
  // `https:/host` carries a scheme separator that is not `://`; WHATWG would read the whole thing
  // as a host named `https` and then report a problem about a URL nobody wrote.
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:\//i.test(trimmedSlash)) {
    return { ...empty, error: 'base_url carries a scheme separator that is not `://`' };
  }
  // `https://` loses its trailing slashes to the trim above and becomes `https:`, which WHATWG
  // would read as host `https`; a scheme-only string names no host at all.
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:$/i.test(trimmedSlash)) {
    return { ...empty, error: 'base_url names no host' };
  }
  const candidate = hasScheme ? trimmedSlash : `https://${trimmedSlash}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ...empty, error: 'base_url is not a URL this machine can parse' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ...empty, error: `base_url uses ${parsed.protocol} — the Codex CLI sends over http or https` };
  }
  if (parsed.hostname === '') return { ...empty, error: 'base_url names no host' };
  const path = parsed.pathname.replace(/\/+$/, '');
  const alreadyResponses = /\/responses$/i.test(path);
  // One parse, one object: the URL that validated the address is the one whose path is rewritten,
  // so the printed request URL and any finding quoting it can never describe two endpoints.
  // The CLI appends `/responses` to whatever path it finds — including one that already ends in
  // `/responses`, which is exactly how `…/responses/responses` happens (the 0.1.2 regression).
  parsed.pathname = `${path}/responses`;
  return {
    value: parsed.toString(),
    normalization: alreadyResponses ? 'already-responses' : 'appended-responses',
    error: null,
    path,
    hostname: parsed.hostname,
    protocol: parsed.protocol,
    hasScheme,
  };
}

/**
 * A `base_url` can carry credentials — `https://user:pass@host/v1`, `?api_key=…`, `#token` — and
 * this command prints the base URL. Anything that could hold a secret is replaced before it
 * reaches the terminal or the JSON, and the caller adds a `credentials-in-base-url` finding so
 * the redaction is visible rather than silent.
 */
function redactUrl(raw: string): { display: string; redacted: boolean } {
  const trimmed = raw.trim();
  const withoutFragment = trimmed.split('#')[0] ?? trimmed;
  const hasFragment = withoutFragment !== trimmed;
  const [beforeQuery, ...rest] = withoutFragment.split('?');
  const head = beforeQuery ?? withoutFragment;
  const hasQuery = rest.length > 0;
  let display = head;
  let redacted = hasFragment || hasQuery;
  // F8: userinfo can be written without a scheme — `alice:SECRET@host/v1` — and the old
  // `scheme://authority` match never saw it, so the secret reached stdout. Parsing it as if
  // `https://` were there redacts that form exactly like its scheme-carrying twin; when nothing
  // parses, the fallback below still names no part of the string.
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(head);
  const candidate = hasScheme ? head : `https://${head}`;
  let parsed: URL | null = null;
  try {
    parsed = new URL(candidate);
  } catch {
    parsed = null;
  }
  if (parsed === null) {
    const looksLikeUserinfo = /^[^/@\s]+@/.test(head);
    display = looksLikeUserinfo ? '<credentials hidden>' : '<base_url could not be parsed>';
    redacted = redacted || looksLikeUserinfo;
  } else if (parsed.username !== '' || parsed.password !== '') {
    redacted = true;
    display = `${parsed.protocol}//<credentials hidden>@${parsed.host}${parsed.pathname}`;
  } else if (!hasScheme) {
    // No scheme and no credentials: show it the way the operator wrote it, minus what was cut.
    display = head;
  }
  if (hasQuery) display = `${display}?<parameters hidden>`;
  return { display, redacted };
}

function lineSuffix(line: number | null): string {
  return line === null ? '' : `  (line ${line})`;
}

/** The human-readable form. Deliberately plain text: it is read in a terminal, in an issue. */
export function formatDoctorReport(report: DoctorReport): string {
  const out: string[] = [];
  out.push('codex-compat doctor — offline config check (reports whether env_key is set and non-empty; never prints, stores or sends its value; sends no request, needs no network)');
  out.push('');
  out.push(`config:   ${report.configPath}   (${report.pathSource === 'explicit' ? 'from --config' : report.pathSource === 'codex-home' ? 'from $CODEX_HOME' : 'default location'})`);
  if (!report.exists) {
    out.push('status:   no config file here');
  } else {
    out.push(`parsed:   ${report.parse.ok ? 'ok' : `${report.parse.problems.length} problem(s)`} (${report.parse.keyCount} ${report.parse.keyCount === 1 ? 'key' : 'keys'}, ${report.parse.tableCount} ${report.parse.tableCount === 1 ? 'table' : 'tables'})`);
  }
  const provider = report.provider;
  out.push('');
  out.push(`provider: ${provider.name ?? '(model_provider not set)'}${lineSuffix(provider.nameLine)}`);
  out.push(`base_url: ${provider.baseUrl ?? '(not set)'}${lineSuffix(provider.baseUrlLine)}`);
  out.push(`wire_api: ${provider.wireApi ?? '(not set)'}${lineSuffix(provider.wireApiLine)}`);
  out.push(
    `env_key:  ${provider.envKey ?? '(not set)'}${
      provider.envKeySet === null
        ? ''
        : provider.envKeySet
          ? '   variable is set and non-empty (its value is never printed, stored or sent)'
          : '   variable is NOT set (or empty) — its value is never printed, stored or sent'
    }${lineSuffix(provider.envKeyLine)}`,
  );
  out.push('');
  out.push('request URL the Codex CLI composes from this base_url:');
  out.push(
    `  ${report.requestUrl.value ?? `(none — ${report.requestUrl.error ?? 'no base_url'})`}${report.requestUrl.normalization === null ? '' : `   [${report.requestUrl.normalization}]`}${report.requestUrl.redacted ? '   [redacted]' : ''}`,
  );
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
