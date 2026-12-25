import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  FORBIDDEN_KEY_FLAGS,
  assertNoPlaintextKey,
  buildConfig,
  parseFormats,
  resolveApiKey,
} from '../src/config.js';
import {
  ABSOLUTE_LIMITS,
  BudgetExceededError,
  DEFAULT_LIMITS,
  RequestBudget,
  clampLimit,
} from '../src/security/limits.js';
import { PLACEHOLDER, Redactor, maskValue } from '../src/security/redact.js';
import {
  UrlPolicyError,
  endpointTypeLabel,
  evaluateUrlPolicy,
  isPrivateNetworkAddress,
  normalizeBaseUrl,
} from '../src/security/url-policy.js';

describe('Redactor', () => {
  it('masks a registered literal, and refuses to treat short strings as secrets', () => {
    const redactor = new Redactor();
    redactor.addLiteral('sk-live-0123456789abcdef');
    expect(redactor.text('key=sk-live-0123456789abcdef')).toBe(`key=${PLACEHOLDER}`);
    expect(redactor.count('literal')).toBe(1);
    redactor.addLiteral('abc');
    expect(redactor.text('abc')).toBe('abc');
  });

  it('reports whether a text still contains a known secret', () => {
    const redactor = new Redactor({ literals: ['super-secret-value'] });
    expect(redactor.leaks('token=super-secret-value')).toBe(true);
    expect(redactor.leaks('nothing here')).toBe(false);
  });

  it('masks credential shapes that arrived inside arbitrary text', () => {
    const redactor = new Redactor();

    const bearer = redactor.text('Authorization: Bearer abcdefghijklmnop');
    expect(bearer).not.toContain('abcdefghijklmnop');
    expect(bearer).toContain(PLACEHOLDER);

    expect(redactor.text('k=sk-0123456789abcdef')).not.toContain('0123456789abcdef');

    const jwt = redactor.text('token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghij');
    expect(jwt).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(jwt).toContain(PLACEHOLDER);

    expect(redactor.text('AKIAIOSFODNN7EXAMPLE')).toBe(PLACEHOLDER);
    expect(redactor.text('ghp_0123456789abcdefghijklmnop')).toBe(PLACEHOLDER);

    const pem = redactor.text('-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----');
    expect(pem).not.toContain('MIIEow');

    const jsonish = redactor.text('{"api_key": "do-not-print-this"}');
    expect(jsonish).toContain(PLACEHOLDER);
    expect(jsonish).not.toContain('do-not-print-this');
  });

  it('masks sensitive headers and leaves the rest alone', () => {
    const redactor = new Redactor();
    const masked = redactor.headers({ Authorization: 'Bearer abcdefghijklmnop', 'Content-Type': 'application/json' });
    expect(masked.values.Authorization).toBe(PLACEHOLDER);
    expect(masked.masked).toEqual(['Authorization']);
    expect(masked.values['Content-Type']).toBe('application/json');
  });

  it('masks credentials, sensitive query values and registered hosts in URLs', () => {
    const redactor = new Redactor({ hosts: ['gateway.internal.example'] });
    const url = redactor.url(
      'http://user:super-secret-pass@gateway.internal.example/v1/responses?api_key=leakme&model=gpt-5-codex',
    );
    expect(url).not.toContain('super-secret-pass');
    expect(url).not.toContain('leakme');
    expect(url).not.toContain('gateway.internal.example');
    // P0-8 (方案甲): the host keeps a readable label plus a hash, so a report stays recognisable
    // to its own operator while still carrying no hostname. `readableHost` is asserted directly
    // in tests/redaction.test.ts; here the point is that the URL no longer carries the literal.
    expect(url).toMatch(/endpoint-[0-9a-f]{5}\.internal\.example/);
    expect(url).toContain('model=gpt-5-codex');
    expect(url).toContain('REDACTED');

    // text() is value-based and deliberately not URL-aware; url() is the one
    // that understands query strings.
    expect(redactor.text('?api_key=leakme')).toContain('leakme');
  });

  it('falls back to value masking when the input is not a URL at all', () => {
    const redactor = new Redactor({ literals: ['sk-live-0123456789abcdef'] });
    expect(redactor.url('not a url sk-live-0123456789abcdef')).toBe(`not a url ${PLACEHOLDER}`);
  });

  it('masks credential-shaped keys anywhere in a JSON tree', () => {
    const redactor = new Redactor();
    const masked = redactor.json({
      api_key: 'v1',
      nested: { password: 'v2', model: 'gpt-5-codex' },
      list: ['Bearer abcdefghijklmnop'],
    });
    expect(masked.api_key).toBe(PLACEHOLDER);
    expect(masked.nested.password).toBe(PLACEHOLDER);
    expect(masked.nested.model).toBe('gpt-5-codex');
    expect(masked.list[0]).not.toContain('abcdefghijklmnop');
  });

  it('truncates on a character boundary and never emits a broken character', () => {
    const redactor = new Redactor();
    const cut = redactor.truncate('中文中文', 5);
    expect(cut.truncated).toBe(true);
    expect(cut.bytes).toBe(12);
    expect(cut.text.startsWith('中')).toBe(true);
    expect(cut.text).not.toContain('\uFFFD');

    const whole = redactor.truncate('short', 64);
    expect(whole).toEqual({ text: 'short', truncated: false, bytes: 5 });
  });

  it('describes how much was withheld without revealing any of it', () => {
    expect(maskValue('')).toBe(PLACEHOLDER);
    expect(maskValue('abc')).toBe(PLACEHOLDER);
    expect(maskValue('abcdefghij')).toBe(`${PLACEHOLDER}(len=10)`);
  });
});

describe('request limits', () => {
  it('keeps the default budget finite and the hard ceiling fixed', () => {
    expect(DEFAULT_LIMITS.maxRequests).toBe(8);
    expect(ABSOLUTE_LIMITS.maxRequests).toBe(64);
    expect(DEFAULT_LIMITS.timeoutMs).toBe(30_000);
  });

  it('clamps a limit into the allowed range and says so', () => {
    const warnings: string[] = [];
    expect(clampLimit('maxRequests', 999, warnings)).toBe(64);
    expect(warnings.join(' ')).toContain('ceiling');
    expect(clampLimit('maxRequests', undefined, warnings)).toBe(8);
    expect(clampLimit('timeoutMs', 0, warnings)).toBe(30_000);
    expect(warnings.join(' ')).toContain('positive number');
    expect(clampLimit('maxRequests', 2.7, [])).toBe(2);
  });

  it('refuses to spend a request past the budget', () => {
    const budget = new RequestBudget(3);
    budget.reserve('a');
    budget.reserve('b');
    budget.reserve('c');
    expect(budget.used).toBe(3);
    expect(budget.remaining).toBe(0);
    expect(() => budget.reserve('d')).toThrow(BudgetExceededError);
    expect(() => budget.reserve('d')).toThrow(/budget exhausted/i);

    const single = new RequestBudget(1);
    expect(single.tryReserve()).toBe(true);
    expect(single.tryReserve()).toBe(false);
  });
});

describe('URL policy', () => {
  it('classifies loopback, private and public targets', () => {
    const loopback = evaluateUrlPolicy('http://127.0.0.1:8080');
    expect(loopback.class).toBe('localhost-http');
    expect(loopback.requiresConfirmation).toBe(false);
    expect(loopback.notes.join(' ')).toContain('unencrypted');

    expect(evaluateUrlPolicy('https://localhost').class).toBe('localhost-https');
    expect(evaluateUrlPolicy('http://foo.localhost:9').class).toBe('localhost-http');
    expect(evaluateUrlPolicy('http://[::1]:9').class).toBe('localhost-http');

    const priv = evaluateUrlPolicy('http://10.1.2.3:8000');
    expect(priv.class).toBe('private-network');
    expect(priv.requiresConfirmation).toBe(true);
    expect(priv.notes.join(' ')).toContain('--allow-private');
    expect(evaluateUrlPolicy('http://10.1.2.3:8000', { allowPrivate: true }).requiresConfirmation).toBe(false);

    const pub = evaluateUrlPolicy('https://api.example.com');
    expect(pub.class).toBe('public');
    expect(pub.requiresConfirmation).toBe(true);
    expect(pub.notes.join(' ')).toContain('--allow-remote');
    expect(evaluateUrlPolicy('https://api.example.com', { allowRemote: true }).requiresConfirmation).toBe(false);
  });

  it('knows which hosts count as private', () => {
    for (const host of [
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.1.1',
      '100.64.0.1',
      '0.0.0.1',
      'fc00::1',
      'fe80::1',
      'box.local',
      'box.internal',
      'box.lan',
    ]) {
      expect(isPrivateNetworkAddress(host), host).toBe(true);
    }
    for (const host of ['172.32.0.1', '100.128.0.1', '8.8.8.8', 'example.com']) {
      expect(isPrivateNetworkAddress(host), host).toBe(false);
    }
  });

  it('refuses embedded credentials, unsupported protocols and empty input', () => {
    expect(() => evaluateUrlPolicy('https://user:pass@example.com')).toThrow(UrlPolicyError);
    expect(() => evaluateUrlPolicy('https://user:pass@example.com')).toThrow(/credentials/);
    expect(() => evaluateUrlPolicy('ftp://example.com')).toThrow(/unsupported protocol/);
    expect(() => evaluateUrlPolicy('   ')).toThrow(/empty/);
  });

  it('normalizes the base URL to a responses endpoint and refuses query and fragment', () => {
    expect(normalizeBaseUrl('https://h.example/v1/responses')).toEqual({
      url: 'https://h.example/v1/responses',
      normalization: 'as-is',
    });
    expect(normalizeBaseUrl('https://h.example/responses').normalization).toBe('as-is');
    expect(normalizeBaseUrl('https://h.example/v1').normalization).toBe('appended-responses');
    expect(normalizeBaseUrl('https://h.example/v1').url).toBe('https://h.example/v1/responses');
    expect(normalizeBaseUrl('https://h.example').normalization).toBe('appended-v1-responses');
    expect(normalizeBaseUrl('https://h.example').url).toBe('https://h.example/v1/responses');
    expect(normalizeBaseUrl('h.example').url).toBe('https://h.example/v1/responses');

    // A query or fragment is refused rather than silently dropped: the operator must see that
    // the address they wrote is not the address being sent to, and the refusal never echoes it.
    expect(() => normalizeBaseUrl('https://h.example/v1?api_key=leak')).toThrow(/query string or fragment/);
    expect(() => normalizeBaseUrl('https://h.example/v1#frag')).toThrow(/query string or fragment/);
    let message = '';
    try {
      normalizeBaseUrl('https://h.example/v1?api_key=leak');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain('leak');

    const decision = evaluateUrlPolicy('https://h.example');
    expect(decision.notes.join(' ')).toContain('path normalized');
  });

  it('cannot be walked past with another spelling of the same address', () => {
    // Every entry is the same host written differently, and each spelling has a
    // history of slipping a naive string check: the URL parser normalizes the
    // shorthand IPv4 forms, and IPv4-mapped IPv6 arrives hex-compressed.
    for (const url of [
      'http://127.0.0.1:9',
      'http://127.1:9',
      'http://2130706433:9',
      'http://localhost:9',
      'http://foo.localhost:9',
      'http://[::1]:9',
      'http://[0:0:0:0:0:0:0:1]:9',
      'http://[::ffff:127.0.0.1]:9',
    ]) {
      expect(evaluateUrlPolicy(url).class, url).toMatch(/^localhost-/);
    }

    for (const url of [
      'http://10.0.0.5:9',
      'http://[::ffff:10.0.0.5]:9',
      'http://[fd00::1]:9',
      'http://[fe80::1]:9',
      'http://[ff02::1]:9',
      // 6to4 and Teredo tunnel a v4 address, so the effective destination cannot
      // be read off the literal: they count as private and need the flag.
      'http://[2002:0a00:0001::1]:9',
      'http://[2001:0:1::1]:9',
      'http://[::]:9',
    ]) {
      expect(evaluateUrlPolicy(url).class, url).toBe('private-network');
    }

    // A real public IPv6 endpoint is still public: a guard that refuses
    // everything is not a guard.
    const publicV6 = evaluateUrlPolicy('https://[2606:4700:4700::1111]/v1/responses');
    expect(publicV6.class).toBe('public');
    expect(publicV6.requiresConfirmation).toBe(true);
  });

  it('labels the endpoint class for the report', () => {
    expect(endpointTypeLabel('localhost-http')).toContain('loopback');
    expect(endpointTypeLabel('localhost-https')).toContain('HTTPS');
    expect(endpointTypeLabel('private-network')).toContain('private network');
    expect(endpointTypeLabel('public')).toContain('remote');
  });
});

describe('config guards', () => {
  it('refuses a plaintext key on the command line but allows naming the env variable', () => {
    const bad = [
      ['check', '--api-key', 'sk-x'],
      ['check', '--api-key=sk-x'],
      ['check', '--key'],
      ['check', '--token=abc'],
      ['check', '--bearer'],
      ['check', '--access-token', 'x'],
    ];
    for (const argv of bad) {
      expect(() => assertNoPlaintextKey(argv), argv.join(' ')).toThrow(ConfigError);
      expect(() => assertNoPlaintextKey(argv), argv.join(' ')).toThrow(/refusing to run/);
    }

    expect(() => assertNoPlaintextKey(['check', '--api-key-env', 'CODEX_COMPAT_API_KEY'])).not.toThrow();
    expect(() => assertNoPlaintextKey(['check', '--mock', 'pass'])).not.toThrow();
    expect(() => assertNoPlaintextKey(['check', '--base-url', 'https://x', 'sk-abcdef'])).toThrow(/literal API key/);
  });

  it('lists the flags that must never exist', () => {
    expect(FORBIDDEN_KEY_FLAGS).toContain('--api-key');
    expect(FORBIDDEN_KEY_FLAGS).toContain('--bearer');
    expect(FORBIDDEN_KEY_FLAGS).toHaveLength(8);
  });

  it('resolves the key from the environment only, in the documented order', () => {
    const both = resolveApiKey({ CODEX_COMPAT_API_KEY: 'k1', OPENAI_API_KEY: 'k2' });
    expect(both.name).toBe('CODEX_COMPAT_API_KEY');
    expect(both.source).toBe('env');
    expect(resolveApiKey({ OPENAI_API_KEY: 'k2' }).value).toBe('k2');
    expect(resolveApiKey({ CODEX_COMPAT_API_KEY: '   ' }).source).toBe('none');
    expect(resolveApiKey({ MY_KEY: 'k3' }, 'MY_KEY').name).toBe('MY_KEY');
    expect(resolveApiKey({ MY_KEY: 'k3' }, 'MY_KEY').considered).toEqual(['MY_KEY']);
    expect(resolveApiKey({}).source).toBe('none');
  });

  it('parses the format list, splitting commas and falling back safely', () => {
    expect(parseFormats('md,html', [])).toEqual(['md', 'html']);
    expect(parseFormats('markdown', [])).toEqual(['md']);
    expect(parseFormats('tty', [])).toEqual(['terminal']);
    expect(parseFormats('md,md', [])).toEqual(['md']);
    expect(parseFormats(['json', 'terminal'], [])).toEqual(['json', 'terminal']);
    expect(parseFormats(undefined, [])).toEqual(['terminal']);

    const warnings: string[] = [];
    expect(parseFormats('pdf', warnings)).toEqual(['terminal']);
    expect(warnings.join(' ')).toContain('unknown --format');
  });

  it('builds a config with safe defaults', () => {
    const config = buildConfig({ mock: 'pass', env: {} });
    expect(config.baseUrl).toBeNull();
    expect(config.model).toBe('gpt-5-codex');
    expect(config.outBase).toBe('codex-compat-report');
    expect(config.formats).toEqual(['terminal']);
    expect(config.limits.maxRequests).toBe(8);
    expect(config.keySource).toBe('none');
    expect(config.apiKey).toBeNull();
    expect(config.configWarnings).toEqual([]);
  });

  it('refuses to run without a target unless the mock is active', () => {
    expect(() => buildConfig({ mock: 'off', env: {} })).toThrow(/no target given/);
    const config = buildConfig({ mock: 'pass', baseUrl: 'https://api.example.com', allowRemote: true, env: {} });
    expect(config.configWarnings.join(' ')).toContain('ignored while --mock is active');
  });

  it('carries the URL decision into the config', () => {
    const config = buildConfig({ mock: 'off', baseUrl: 'https://api.example.com', env: {} });
    expect(config.urlDecision?.class).toBe('public');
    expect(config.urlDecision?.requiresConfirmation).toBe(true);
  });

  it('clamps the request budget and warns', () => {
    const high = buildConfig({ mock: 'pass', maxRequests: 999, env: {} });
    expect(high.limits.maxRequests).toBe(64);
    expect(high.configWarnings.join(' ')).toContain('hard ceiling');

    const zero = buildConfig({ mock: 'pass', maxRequests: 0, env: {} });
    expect(zero.limits.maxRequests).toBe(8);
    expect(zero.configWarnings.join(' ')).toContain('positive number');
  });

  it('warns when the named key variable is missing and refuses an unknown mock name', () => {
    const named = buildConfig({ mock: 'pass', apiKeyEnv: 'NOPE_KEY', env: {} });
    expect(named.configWarnings.join(' ')).toContain('NOPE_KEY');

    // An unknown mode used to fall back to "off", which could turn a mistyped
    // flag into a live run against a real --base-url. It is a parameter error.
    expect(() => buildConfig({ mock: 'bogus', baseUrl: 'http://127.0.0.1:9', env: {} })).toThrow(ConfigError);
    expect(() => buildConfig({ mock: 'bogus', env: {} })).toThrow(/unknown --mock "bogus"; expected one of/);
  });
});
