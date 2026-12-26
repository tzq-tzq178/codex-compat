/**
 * CC-081-TRUST-CLOSE-01 package A (A09–A15): credentials, query strings and fragments in the
 * base URL are refused before a request is made, a config is written or an export is produced;
 * an ordinary HTTPS address, a custom path and loopback keep working; a record written by an
 * older build with a secret in its address stays on disk untouched while nothing displayed or
 * exported repeats the secret.
 */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeBaseUrl, evaluateUrlPolicy, UrlPolicyError } from '../src/security/url-policy.js';
import { buildCodexConfig } from '../src/codex-config/index.js';
import { applyCodexInit, planCodexInit } from '../src/codex-config/init.js';
import { verifyCodexConfig } from '../src/codex-config/verify.js';
import {
  buildSetupEvidence,
  configFromVerifyRecord,
  normalizeBaseUrlInput,
  renderSetupEvidenceMarkdown,
  safeDisplayBaseUrl,
  type VerifyRecord,
} from '../src/gui/v5/setup.js';

const SECRET = 'sk-secret-in-url-9f3a2c';
const INPUT = {
  baseUrl: 'http://127.0.0.1:8790/v1',
  model: 'gpt-5-codex',
  keyEnv: 'MY_GATEWAY_KEY',
  verdictLevel: 'RESPONSES-COMPATIBLE',
};

function refuses(assert: () => unknown): void {
  let error: unknown;
  try {
    assert();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(UrlPolicyError);
  expect(String(error)).not.toContain(SECRET);
}

describe('A09–A12 the base URL refuses secrets in every entry point', () => {
  const variants: Array<[string, string]> = [
    ['query key', `/v1?key=${SECRET}`],
    ['percent-encoded parameter', `/v1?%61pi_key=${SECRET}`],
    ['uppercase parameter', `/v1?API_KEY=${SECRET}`],
    ['duplicate parameter', `/v1?key=${SECRET}&key=x`],
    ['bare question mark', '/v1?'],
    ['fragment', `/v1#token=${SECRET}`],
    ['bare hash', '/v1#'],
  ];

  it('URL policy, config builder, config planner, wizard input and verify all refuse them', () => {
    for (const [, tail] of variants.slice(0, 7)) {
      const url = `https://gateway.example${tail}`;
      refuses(() => normalizeBaseUrl(url));
      refuses(() => evaluateUrlPolicy(url, { allowRemote: true }));
      expect(buildCodexConfig({ baseUrl: url, model: INPUT.model, keyEnv: INPUT.keyEnv, verdictLevel: INPUT.verdictLevel })).toBeNull();
      const plan = planCodexInit({ ...INPUT, baseUrl: url }, { path: join(tmpdir(), 'cc-never-written.toml'), display: '$CODEX_HOME/config.toml', source: 'codex-home' }, null);
      expect(plan.ok).toBe(false);
      const input = normalizeBaseUrlInput(url);
      expect(input.ok).toBe(false);
      for (const text of [plan.ok ? '' : plan.error, input.ok ? '' : input.error, String(new UrlPolicyError('x'))]) {
        expect(text).not.toContain(SECRET);
      }
    }

    const embedded = `https://user:${SECRET}@gateway.example/v1`;
    refuses(() => normalizeBaseUrl(embedded));
    refuses(() => evaluateUrlPolicy(embedded, { allowRemote: true }));
    expect(buildCodexConfig({ baseUrl: embedded, model: INPUT.model, keyEnv: INPUT.keyEnv, verdictLevel: INPUT.verdictLevel })).toBeNull();
    expect(planCodexInit({ ...INPUT, baseUrl: embedded }, { path: join(tmpdir(), 'cc-never-written.toml'), display: '$CODEX_HOME/config.toml', source: 'codex-home' }, null).ok).toBe(false);
    expect(normalizeBaseUrlInput(embedded).ok).toBe(false);
  });

  it('an encoded question mark is a path character, not a query', () => {
    expect(() => normalizeBaseUrl('https://gateway.example/v1/path%3Fnot-a-query')).not.toThrow();
    expect(normalizeBaseUrlInput('https://gateway.example/v1/path%3Fnot-a-query').ok).toBe(true);
  });
});

describe('A13–A14 ordinary HTTPS, custom paths and loopback keep working', () => {
  it('appends /responses only through the parsed path', () => {
    expect(normalizeBaseUrl('https://gateway.example/v1').url).toBe('https://gateway.example/v1/responses');
    expect(normalizeBaseUrl('https://gateway.example/v1/').url).toBe('https://gateway.example/v1/responses');
    expect(normalizeBaseUrl('http://127.0.0.1:8790/custom/api').url).toBe('http://127.0.0.1:8790/custom/api/v1/responses');
    expect(evaluateUrlPolicy('https://gateway.example/v1', { allowRemote: true }).class).toBe('public');
    expect(evaluateUrlPolicy('http://127.0.0.1:8790/custom/api').class).toBe('localhost-http');
    expect(normalizeBaseUrlInput('http://127.0.0.1:8790/v1/')).toEqual({ ok: true, value: 'http://127.0.0.1:8790/v1', loopback: true });
    const snippet = buildCodexConfig({ baseUrl: 'https://gateway.example/v1', model: INPUT.model, keyEnv: INPUT.keyEnv, verdictLevel: INPUT.verdictLevel });
    expect(snippet !== null && snippet.toml).toContain('base_url = "https://gateway.example/v1"');
    const plan = planCodexInit({ ...INPUT, baseUrl: 'https://gateway.example/v1' }, { path: join(tmpdir(), 'cc-phantom.toml'), display: '$CODEX_HOME/config.toml', source: 'codex-home' }, null);
    expect(plan.ok).toBe(true);
  });
});

describe('A09 a config that already carries a query secret sends nothing', () => {
  it('verifyCodexConfig refuses the legacy address before fetch and keeps the secret out of its result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-trust-url-'));
    try {
      const target = { path: join(dir, 'config.toml'), display: '$CODEX_HOME/config.toml', source: 'codex-home' as const };
      const plan = planCodexInit({ ...INPUT, baseUrl: 'http://127.0.0.1:8790/v1' }, target, null);
      if (!plan.ok) throw new Error(plan.error);
      const applied = applyCodexInit(plan);
      if (!applied.ok) throw new Error(applied.error);
      writeFileSync(target.path, readFileSync(target.path, 'utf8').replace('http://127.0.0.1:8790/v1', `http://127.0.0.1:8790/v1?key=${SECRET}`));
      const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
      const result = await verifyCodexConfig({
        configPath: target.path,
        apiKey: 'sk-verify-key-0001',
        env: {},
        consent: true,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(result.requestSent).toBe(false);
      expect(result.kind).toBe('config-invalid');
      expect(JSON.stringify(result)).not.toContain(SECRET);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('A15 a historical record with a sensitive address stays intact while display and export are clean', () => {
  const passed = [
    { id: 'config', status: 'passed', detail: 'ok' },
    { id: 'connect', status: 'passed', detail: null },
    { id: 'auth', status: 'passed', detail: 'HTTP 200' },
    { id: 'model', status: 'passed', detail: 'ok' },
  ];
  const legacy = {
    runId: 'v-legacy',
    state: 'completed',
    startedAt: '2026-12-25T01:00:01.000Z',
    endedAt: '2026-12-25T01:00:02.000Z',
    configId: 'cfg-1234abcd',
    ok: true,
    failureStage: null,
    headline: '接入通过',
    detail: null,
    model: 'gpt-5-codex',
    keyMask: 'sk-••••••••01',
    source: 'loopback-control',
    baseUrl: `https://user:${SECRET}@gateway.example/v1?api_key=${SECRET}`,
    checks: passed,
  } as unknown as VerifyRecord;

  it('strips the sensitive part from every shown address without touching the record', () => {
    const before = JSON.stringify(legacy);
    expect(safeDisplayBaseUrl(legacy.baseUrl)).toBe('https://gateway.example/v1');
    const config = configFromVerifyRecord(legacy);
    expect(config?.baseUrl).toBe('https://gateway.example/v1');
    const evidence = buildSetupEvidence({ config, records: [legacy], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(JSON.stringify(evidence)).not.toContain(SECRET);
    const markdown = renderSetupEvidenceMarkdown(evidence);
    expect(markdown).not.toContain(SECRET);
    expect(markdown).toContain('https://gateway.example/v1');
    expect(JSON.stringify(legacy)).toBe(before);
  });
});
