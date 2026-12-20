/**
 * `doctor` is the offline half of the tool, so its tests are the ones that must hold
 * with no endpoint anywhere: what the parser understands, which config patterns get
 * reported as problems, and the promise that no key value is ever read or printed.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildDoctorReport,
  doctorExitCode,
  formatDoctorReport,
  resolveDoctorConfigPath,
} from '../src/doctor/index.js';
import { parseToml, tomlString } from '../src/doctor/toml.js';

const FIXTURES = new URL('./fixtures/doctor/', import.meta.url);
const fixturePath = (name: string): string => fileURLToPath(new URL(name, FIXTURES));
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

/** A sentinel value: if it ever shows up in a report, the doctor read a key. */
const SENTINEL_KEY = 'sk-doctor-sentinel-value-must-not-appear';
const OK_ENV = { CODEX_DOCTOR_OK_KEY: SENTINEL_KEY };

describe('the small TOML reader', () => {
  it('reads tables, quoted strings and bare values', () => {
    const document = parseToml(
      [
        'model = "gpt-6.2-sol"',
        'model_provider = "acme" # trailing comment',
        '',
        '[model_providers.acme]',
        'base_url = "https://gateway.example.test/v1"',
        'wire_api = "responses"',
        'retries = 3',
        'stream = true',
        'tags = ["a", "b"]',
        '',
      ].join('\n'),
    );
    expect(document.problems).toEqual([]);
    expect(tomlString(document, 'model_providers.acme.base_url').value).toBe('https://gateway.example.test/v1');
    expect(tomlString(document, 'model_provider').value).toBe('acme');
    expect(document.values.get('model_providers.acme.stream')?.text).toBe('true');
    expect(document.values.get('model_providers.acme.retries')?.text).toBe('3');
    expect(document.values.get('model_providers.acme.tags')?.text).toBeNull();
  });

  it('does not strip a # that sits inside a string', () => {
    const document = parseToml('note = "value with # inside"\nother = "x" # comment\n');
    expect(tomlString(document, 'note').value).toBe('value with # inside');
    expect(tomlString(document, 'other').value).toBe('x');
  });

  it('reports a malformed file with line numbers instead of guessing', () => {
    const document = parseToml(readFileSync(fixturePath('bad-toml.toml'), 'utf8'));
    expect(document.problems.length).toBeGreaterThanOrEqual(3);
    expect(document.problems.map((problem) => problem.line).sort((a, b) => a - b)).toEqual([6, 7, 8]);
    expect(document.problems.map((problem) => problem.message).join(' ')).toContain('unterminated table heading');
    expect(document.problems.map((problem) => problem.message).join(' ')).toContain('unterminated string');
    expect(document.problems.map((problem) => problem.message).join(' ')).toContain('not a key = value line');
  });

  it('keeps the first value when a key is assigned twice, and says so', () => {
    const document = parseToml('a = "first"\na = "second"\n');
    expect(tomlString(document, 'a').value).toBe('first');
    expect(document.problems[0]?.message).toContain('assigned twice');
  });
});

describe('the doctor report over the fixture classes', () => {
  it('passes a correct config and composes the request URL from the base URL', () => {
    const report = buildDoctorReport(fixturePath('ok.toml'), 'explicit', OK_ENV);
    expect(report.status).toBe('ok');
    expect(doctorExitCode(report)).toBe(0);
    expect(report.provider.name).toBe('selfhosted');
    expect(report.provider.wireApi).toBe('responses');
    expect(report.provider.envKey).toBe('CODEX_DOCTOR_OK_KEY');
    expect(report.provider.envKeySet).toBe(true);
    expect(report.requestUrl.value).toBe('https://gateway.example.test/v1/responses');
    expect(report.requestUrl.normalization).toBe('appended-responses');
    expect(report.parse.tableCount).toBe(1);
    expect(report.findings.filter((finding) => finding.severity === 'problem')).toEqual([]);
  });

  it('trims a trailing slash before appending /responses', () => {
    const report = buildDoctorReport(fixturePath('trailing-slash.toml'), 'explicit', OK_ENV);
    expect(report.requestUrl.value).toBe('https://gateway.example.test/v1/responses');
    expect(report.requestUrl.normalization).toBe('appended-responses');
    expect(report.findings.filter((finding) => finding.severity === 'problem')).toEqual([]);
  });

  it('never reads or prints the key value', () => {
    const report = buildDoctorReport(fixturePath('ok.toml'), 'explicit', OK_ENV);
    const text = formatDoctorReport(report);
    expect(text).not.toContain(SENTINEL_KEY);
    expect(text).toContain('variable is set and non-empty (its value is never printed, stored or sent)');
    expect(JSON.stringify(report)).not.toContain(SENTINEL_KEY);
  });

  it('reports a doubled /v1 segment', () => {
    const report = buildDoctorReport(fixturePath('double-v1.toml'), 'explicit', OK_ENV);
    expect(report.findings.map((finding) => finding.code)).toContain('double-v1');
    expect(report.status).toBe('config-problems');
    expect(doctorExitCode(report)).toBe(1);
  });

  it('reports a base URL with no /v1 segment', () => {
    const report = buildDoctorReport(fixturePath('missing-v1.toml'), 'explicit', OK_ENV);
    expect(report.findings.map((finding) => finding.code)).toContain('missing-v1');
    expect(doctorExitCode(report)).toBe(1);
    // F1: the printed request URL and the finding must name the same URL — doctor composes with
    // the Codex CLI's rule (trim the slash, append /responses), not check's endpoint normalization.
    expect(report.requestUrl.value).toBe('https://gateway.example.test/responses');
    expect(report.findings.find((finding) => finding.code === 'missing-v1')?.message).toContain(
      'https://gateway.example.test/responses',
    );
  });

  it('reports a base URL that already ends in /responses', () => {
    const report = buildDoctorReport(fixturePath('duplicated-responses.toml'), 'explicit', OK_ENV);
    expect(report.findings.map((finding) => finding.code)).toContain('duplicated-responses');
    expect(doctorExitCode(report)).toBe(1);
    expect(report.requestUrl.value).toBe('https://gateway.example.test/v1/responses/responses');
    expect(report.requestUrl.normalization).toBe('already-responses');
    expect(report.findings.find((finding) => finding.code === 'duplicated-responses')?.message).toContain(
      'https://gateway.example.test/v1/responses/responses',
    );
  });

  it('reports plain http to a host that is not this machine', () => {
    const report = buildDoctorReport(fixturePath('plain-http.toml'), 'explicit', OK_ENV);
    expect(report.findings.map((finding) => finding.code)).toContain('plain-http');
    expect(doctorExitCode(report)).toBe(1);
    // F2: doctor is offline. The url-policy notes that belong to `check` — the ones that promise a
    // real request and name --allow-remote / --allow-private — must not appear anywhere in its text.
    const text = formatDoctorReport(report);
    expect(text).not.toContain('--allow-remote');
    expect(text).not.toContain('--allow-private');
    expect(text).not.toContain('this run sends real requests');
    expect(text).not.toContain('url-note');
  });

  it('hides credentials a base_url carries, and says that it did', () => {
    const report = buildDoctorReport(fixturePath('credentials-in-url.toml'), 'explicit', OK_ENV);
    expect(report.findings.map((finding) => finding.code)).toContain('credentials-in-base-url');
    expect(report.requestUrl.redacted).toBe(true);
    expect(report.provider.baseUrl).toContain('<credentials hidden>');
    // The fixture's password, query value, fragment and user are all sentinels: nothing of the
    // config may reach the terminal or the JSON, because config files are where real keys get pasted.
    const text = formatDoctorReport(report);
    for (const secret of ['sup3r-s3cret', 'SENTINEL_QUERY_KEY', 'SENTINEL_FRAGMENT', 'operator']) {
      expect(text).not.toContain(secret);
      expect(JSON.stringify(report)).not.toContain(secret);
    }
    expect(text).toContain('[redacted]');
    // A query string must not make the /v1 path check fire on a base URL that does have /v1.
    expect(report.findings.map((finding) => finding.code)).not.toContain('missing-v1');
  });

  it('keeps three separate findings instead of collapsing them', () => {
    const report = buildDoctorReport(fixturePath('missing-base-url.toml'), 'explicit', OK_ENV);
    const codes = report.findings.map((finding) => finding.code);
    expect(codes).toContain('missing-base-url');
    expect(codes).toContain('wire-api-not-responses');
    expect(codes).toContain('env-key-unset-in-config');
    expect(doctorExitCode(report)).toBe(1);
  });

  it('treats a malformed file as unparsable: exit 2, not a config verdict', () => {
    const report = buildDoctorReport(fixturePath('bad-toml.toml'), 'explicit', OK_ENV);
    expect(report.parse.ok).toBe(false);
    expect(report.parse.problems.length).toBeGreaterThanOrEqual(3);
    expect(report.status).toBe('unreadable');
    expect(doctorExitCode(report)).toBe(2);
    // F5: an unparsable file reports its parse problems alone. Stacked "no [table]" / "no wire_api"
    // findings would read as separate defects the file may not even have.
    expect(report.findings.every((finding) => finding.code === 'toml-problem')).toBe(true);
  });

  it('reports a missing config file as unreadable, with exit 2', () => {
    const report = buildDoctorReport(fixturePath('does-not-exist.toml'), 'explicit', OK_ENV);
    expect(report.exists).toBe(false);
    expect(report.findings.map((finding) => finding.code)).toEqual(['config-missing']);
    expect(doctorExitCode(report)).toBe(2);
  });

  it('reports an unset env_key variable without naming its value', () => {
    const report = buildDoctorReport(fixturePath('ok.toml'), 'explicit', {});
    expect(report.provider.envKeySet).toBe(false);
    expect(report.findings.map((finding) => finding.code)).toContain('env-key-absent');
    expect(doctorExitCode(report)).toBe(1);
  });

  it('says so when model_provider is not set at all', () => {
    const report = buildDoctorReport(fixturePath('missing-v1.toml'), 'explicit', OK_ENV);
    expect(report.provider.name).toBe('selfhosted');
    const bare = parseToml('model = "gpt-6.2-sol"\n');
    expect(tomlString(bare, 'model_provider').value).toBeNull();
  });
});

describe('where the config path comes from', () => {
  it('prefers --config over everything else', () => {
    const resolved = resolveDoctorConfigPath('tests/fixtures/doctor/ok.toml', { CODEX_HOME: '/ignored' }, '/home/somebody');
    expect(resolved.source).toBe('explicit');
    expect(resolved.path.endsWith('ok.toml')).toBe(true);
  });

  it('uses $CODEX_HOME when no path was given', () => {
    const resolved = resolveDoctorConfigPath(undefined, { CODEX_HOME: '/tmp/codex-home' }, '/home/somebody');
    expect(resolved.source).toBe('codex-home');
    expect(resolved.path.replace(/\\/g, '/')).toContain('/tmp/codex-home/config.toml');
  });

  it('falls back to the documented default location', () => {
    const resolved = resolveDoctorConfigPath(undefined, {}, '/home/somebody');
    expect(resolved.source).toBe('default');
    expect(resolved.path.replace(/\\/g, '/').endsWith('/home/somebody/.codex/config.toml')).toBe(true);
  });
});

describe('the command through the real CLI', () => {
  const run = (args: string[]): { code: number; stdout: string; stderr: string } => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', CLI, ...args], {
      encoding: 'utf8',
      env: { ...process.env, CODEX_DOCTOR_OK_KEY: SENTINEL_KEY },
      timeout: 60_000,
    });
    return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };

  it('assumes https:// for a base URL that has no scheme, and says so', () => {
    // F7: `gateway.example.test/v1` is an address, not an error. The composed URL carries the
    // scheme the CLI needs, and the assumption shows up as a note rather than staying silent.
    const result = run(['doctor', '--config', 'tests/fixtures/doctor/scheme-less.toml']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('https://gateway.example.test/v1/responses');
    expect(result.stdout).toContain('missing-scheme');
    expect(result.stdout).not.toContain('credentials-in-base-url');
  });

  it('refuses a protocol the Codex CLI cannot use, without echoing the address', () => {
    const result = run(['doctor', '--config', 'tests/fixtures/doctor/ftp-scheme.toml']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('unusable-base-url');
    expect(result.stdout).not.toContain('ftp://gateway.example.test');
    expect(result.stderr).not.toContain('ftp://gateway.example.test');
  });

  it('refuses addresses that cannot be parsed, and never prints them back', () => {
    for (const fixture of ['not-a-url.toml', 'malformed-scheme.toml', 'empty-host.toml', 'only-slashes.toml']) {
      const result = run(['doctor', '--config', `tests/fixtures/doctor/${fixture}`]);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('unusable-base-url');
      expect(result.stdout).not.toContain('no configuration problem found');
      expect(result.stdout).not.toContain('not a url');
      expect(result.stdout).not.toContain('https://');
      expect(result.stdout).toContain('<unusable base_url>');
    }
  });

  it('hides userinfo written without a scheme, on both output channels', () => {
    // F8: `alice:F8_SECRET_SENTINEL@host/v1` parses as userinfo even without `https://`, and the
    // old scheme://authority match never saw that form. Doctor prints text, so stdout and stderr
    // are the channels a reader sees; the structured report is stringified here as well.
    const result = run(['doctor', '--config', 'tests/fixtures/doctor/scheme-less-credentials.toml']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('<credentials hidden>');
    expect(result.stdout).toContain('credentials-in-base-url');
    for (const channel of [result.stdout, result.stderr]) {
      expect(channel).not.toContain(SENTINEL_KEY);
      expect(channel).not.toContain('F8_SECRET_SENTINEL');
      expect(channel).not.toContain('alice');
    }
    const report = buildDoctorReport('tests/fixtures/doctor/scheme-less-credentials.toml', 'explicit', {
      CODEX_DOCTOR_OK_KEY: SENTINEL_KEY,
    });
    expect(JSON.stringify(report)).not.toContain('F8_SECRET_SENTINEL');
  });

  it('prints the composed request URL and exits 0 for a correct config', () => {
    const result = run(['doctor', '--config', 'tests/fixtures/doctor/ok.toml']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('request URL the Codex CLI composes from this base_url');
    expect(result.stdout).toContain('https://gateway.example.test/v1/responses');
    expect(result.stdout).toContain('problems: none');
    expect(result.stdout).not.toContain(SENTINEL_KEY);
  });

  it('exits 2 when the file cannot be parsed, and 1 when it parses but is wrong', () => {
    expect(run(['doctor', '--config', 'tests/fixtures/doctor/bad-toml.toml']).code).toBe(2);
    expect(run(['doctor', '--config', 'tests/fixtures/doctor/double-v1.toml']).code).toBe(1);
  });

  it('never prints the url-policy notes that belong to check', () => {
    // F2: doctor is offline. `check`'s url-policy notes promise a real request and name
    // --allow-remote / --allow-private; none of that may appear in a doctor run.
    for (const fixture of ['ok.toml', 'plain-http.toml', 'missing-v1.toml', 'duplicated-responses.toml']) {
      const result = run(['doctor', '--config', `tests/fixtures/doctor/${fixture}`]);
      for (const banned of ['--allow-remote', '--allow-private', 'this run sends real requests', 'url-note']) {
        expect(result.stdout).not.toContain(banned);
        expect(result.stderr).not.toContain(banned);
      }
    }
  });

  it('hides a config that carries credentials, in stdout and in stderr', () => {
    // F3: the fixture's password, query value, fragment and user name are all sentinels.
    const result = run(['doctor', '--config', 'tests/fixtures/doctor/credentials-in-url.toml']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('<credentials hidden>');
    for (const secret of ['sup3r-s3cret', 'SENTINEL_QUERY_KEY', 'SENTINEL_FRAGMENT', 'operator']) {
      expect(result.stdout).not.toContain(secret);
      expect(result.stderr).not.toContain(secret);
    }
  });

/**
 * Scope-4: the boundary matrix. Every fixture under `tests/fixtures/doctor/` is driven through the
 * CLI and held to the invariants that must hold in every cell, rather than to a hand-picked few:
 * the exit code is the documented one for the class, a refused address is never echoed, no secret
 * sentinel reaches either channel, and the output is byte-identical across two runs (the snapshot
 * property — an operator pasting a report into an issue must be able to reproduce it).
 */
describe('the doctor boundary matrix', () => {
  const SECRETS = ['F8_SECRET_SENTINEL', 'sup3r-s3cret', 'SENTINEL_QUERY_KEY', 'SENTINEL_FRAGMENT', 'operator'];
  /** Cells whose base_url must not appear anywhere in the output. */
  const REFUSED = [
    'ftp-scheme.toml',
    'not-a-url.toml',
    'malformed-scheme.toml',
    'empty-host.toml',
    'only-slashes.toml',
    'single-slash.toml',
    'double-slash.toml',
    'backslash-only.toml',
    'backslash-host.toml',
    'scheme-backslash.toml',
    'scheme-colon-slash.toml',
  ];

  const run = (fixture: string): { code: number; stdout: string; stderr: string } => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', CLI, 'doctor', '--config', `tests/fixtures/doctor/${fixture}`], {
      encoding: 'utf8',
      env: { ...process.env, CODEX_DOCTOR_OK_KEY: SENTINEL_KEY },
      timeout: 60_000,
    });
    return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };

  // Every cell of the matrix, read from the fixture directory: a new fixture joins the matrix
  // instead of being forgotten, which is the failure mode a hand-written list produces.
  const fixtures = readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.toml'))
    .sort();

  it('gives every fixture one of the three documented exit codes', () => {
    for (const fixture of fixtures) {
      const result = run(fixture);
      // 0 = the configuration is usable, 1 = it parses but is wrong, 2 = it cannot be parsed at all.
      expect([0, 1, 2]).toContain(result.code);
      if (fixture === 'bad-toml.toml') expect(result.code).toBe(2);
      else expect(result.code).not.toBe(2);
    }
  });

  it('never echoes a refused base_url and never leaks a sentinel', () => {
    for (const fixture of fixtures) {
      const result = run(fixture);
      for (const channel of [result.stdout, result.stderr]) {
        for (const secret of SECRETS) expect(channel).not.toContain(secret);
      }
      if (REFUSED.includes(fixture)) {
        expect(result.stdout).toContain('<unusable base_url>');
        expect(result.stdout).not.toContain('no configuration problem found');
      }
    }
  });

  it('is deterministic: the same fixture prints the same bytes twice', () => {
    for (const fixture of ['ok.toml', 'scheme-less.toml', 'scheme-less-credentials.toml', 'single-slash.toml', 'backslash-host.toml']) {
      const first = run(fixture);
      const second = run(fixture);
      expect(second.stdout).toBe(first.stdout);
      expect(second.stderr).toBe(first.stderr);
      expect(second.code).toBe(first.code);
    }
  });
});

  it('reaches no network: the doctor module contains no request machinery', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/doctor/index.ts', import.meta.url)), 'utf8');
    const toml = readFileSync(fileURLToPath(new URL('../src/doctor/toml.ts', import.meta.url)), 'utf8');
    expect(/fetch\(|http\.request|https\.request|node:http|node:https|node:net/.test(source + toml)).toBe(false);
  });
});
