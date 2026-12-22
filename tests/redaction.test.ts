/**
 * Regression for the redaction bypass (review work order T2).
 *
 * Snippets and capture URLs were always redacted inside the runner, but the text
 * built *from* those captures was not: a transport error reached `actual` and
 * `evidence` verbatim, the endpoint notes kept the host, and the CLI smoke
 * `configDir` was passed through untouched. All four formats are written from the
 * same envelope, so a single unredacted field leaked into every artifact a user
 * might paste into an issue.
 *
 * The property under test is blunt on purpose: one canary host, four formats, zero
 * occurrences. The end-to-end half uses a hostname in the reserved `.invalid` TLD,
 * so the failure is a real transport failure and the hostname is guaranteed not to
 * resolve.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { EXIT_BELOW_FLOOR, main } from '../src/cli.js';
import { redactEnvelope } from '../src/report/index.js';
import { readableHost, Redactor } from '../src/security/redact.js';
import type { AssertionResult, ReportEnvelope } from '../src/types.js';

// P0-8 (D-02 方案甲): a registered host keeps its shape — a readable prefix, a stable five-hex
// fingerprint and the remaining domain segments — instead of collapsing into one opaque token.
function maskedHost(host: string): string {
  return readableHost(host);
}

async function runCliCapturing(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const realOut = process.stdout.write;
  const realErr = process.stderr.write;
  const collect = (sink: (text: string) => void) =>
    ((chunk: string | Uint8Array): boolean => {
      sink(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;
  process.stdout.write = collect((text) => (stdout += text));
  process.stderr.write = collect((text) => (stderr += text));
  try {
    return { code: await main(argv), stdout, stderr };
  } finally {
    process.stdout.write = realOut;
    process.stderr.write = realErr;
  }
}

function syntheticEnvelope(canary: string): ReportEnvelope {
  const assertion: AssertionResult = {
    id: 'A-HTTP-STATUS',
    level: 'critical',
    status: 'fail',
    scenario: 'a',
    name: 'the endpoint answers',
    expected: 'a 2xx response',
    actual: `transport error: getaddrinfo ENOTFOUND ${canary}`,
    evidence: `the request to http://${canary}/v1/responses never completed`,
  };
  return {
    schemaVersion: '1.0',
    tool: { name: 'codex-compat', version: '0.1.0' },
    generatedAt: new Date(0).toISOString(),
    model: 'gpt-5-codex',
    endpoint: {
      display: `http://${canary}/v1/responses`,
      normalized: `http://${canary}/v1/responses`,
      class: 'public',
      notes: [`target is a public endpoint (${canary}); pass --allow-remote to confirm it`],
    },
    mode: 'live',
    verdict: {
      level: 'NOT-READY',
      finalState: 'adjudicated',
      refusal: null,
      reasons: [`nothing answered at http://${canary}/v1/responses`],
      criticalFailures: ['A-HTTP-STATUS'],
      warnings: 0,
      realCliTested: false,
      protocolCeiling: 'RESPONSES-COMPATIBLE',
      evidenceCeiling: 'RESPONSES-COMPATIBLE',
      scope: 'complete',
      budgetExhausted: false,
      source: 'live',
      cliVerified: false,
      cliLevel: null,
      tiers: [],
      criticalUnverified: 0,
      criticalNotApplicable: 0,
      duplicateIdRows: 0,
      unrecordedIds: [],
      criticalUnrecorded: 0,
      incomplete: false,
      completenessNote: `the run reached ${canary}`,
    },
    scenarios: [
      {
        id: 'a',
        title: 'reachability',
        status: 'fail',
        requests: 1,
        skippedReason: `skipped after the transport failure against ${canary}`,
        assertions: [assertion],
      },
    ],
    assertions: [assertion],
    fixes: [],
    scope: {
      tested: [`a — reachability`],
      notTested: ['b — streaming'],
      endpointType: `remote endpoint ${canary}`,
      cliSmoke: {
        attempted: true,
        ok: false,
        cliVersion: null,
        model: null,
        configDir: `C:\\Users\\someone\\.codex-smoke-${canary}`,
        configDirKept: false,
        notes: [`no Codex CLI on PATH; tried ${canary}`],
      },
    },
    counters: { requests: 1, maxRequests: 8, timeouts: 0, skippedScenarios: 0 },
    // `--include-raw-snippets` is the one output the tool documents as "redacted"
    // in its own warning text, so it is the field a bypass would hide in.
    rawSnippets: [
      {
        id: `http://${canary}/v1/responses#0/request`,
        snippet: {
          text: `{"model":"gpt-5-codex","input":"tell me about ${canary}","stream":true}`,
          truncated: false,
          bytes: 72,
        },
        warning: `request body as sent to ${canary}, after redaction`,
      },
      {
        id: `http://${canary}/v1/responses#0/response`,
        snippet: { text: `data: {"type":"response.created","note":"${canary}"}`, truncated: false, bytes: 46 },
        warning: 'response body as received, after redaction',
      },
    ],
  };
}

describe('report redaction choke point', () => {
  it('masks a host in every free-text field the envelope carries', () => {
    const canary = `codex-compat-canary-${randomUUID().slice(0, 8)}.invalid`;
    const envelope = syntheticEnvelope(canary);
    const redactor = new Redactor({ hosts: [canary] });

    // Control: the input really does carry the host in every one of these fields,
    // so a passing assertion below cannot be an accident of the fixture.
    const raw = JSON.stringify(envelope);
    expect(raw).toContain(canary);
    expect(envelope.assertions[0]?.actual).toContain(canary);
    expect(envelope.assertions[0]?.evidence).toContain(canary);
    expect(envelope.endpoint.notes.join(' ')).toContain(canary);
    expect(envelope.scenarios[0]?.skippedReason ?? '').toContain(canary);
    expect(envelope.scope.cliSmoke?.configDir ?? '').toContain(canary);
    expect(envelope.verdict.reasons.join(' ')).toContain(canary);
    expect(envelope.rawSnippets?.[0]?.snippet.text ?? '').toContain(canary);
    expect(envelope.rawSnippets?.[1]?.snippet.text ?? '').toContain(canary);
    expect(envelope.rawSnippets?.[0]?.warning ?? '').toContain(canary);
    expect(envelope.rawSnippets?.[0]?.id ?? '').toContain(canary);

    const guarded = redactEnvelope(envelope, redactor);
    const serialized = JSON.stringify(guarded);
    expect(serialized).not.toContain(canary);
    expect(serialized).not.toContain(canary.split('.')[0] ?? canary);
    expect(serialized).toContain(maskedHost(canary));
    // The path is what stays useful after the host is masked.
    expect(guarded.endpoint.display).toBe(`http://${maskedHost(canary)}/v1/responses`);
    // The snippet half: text, id and warning all carry the host on the way in.
    expect(guarded.rawSnippets?.[0]?.snippet.text).toContain(maskedHost(canary));
    expect(guarded.rawSnippets?.[1]?.warning).not.toContain(canary);
    expect(guarded.rawSnippets?.[0]?.id).toContain(maskedHost(canary));
    // …and the snippet is still evidence: masking does not empty it.
    expect(guarded.rawSnippets?.[0]?.snippet.text).toContain('tell me about');
    expect(guarded.rawSnippets?.[0]?.snippet.bytes).toBe(72);
  });

  it('is idempotent, so a second pass cannot corrupt an already-safe report', () => {
    const canary = `codex-compat-canary-${randomUUID().slice(0, 8)}.invalid`;
    const redactor = new Redactor({ hosts: [canary] });
    const once = redactEnvelope(syntheticEnvelope(canary), redactor);
    const twice = redactEnvelope(once, redactor);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });
});

describe('check against an unresolvable canary endpoint', () => {
  /*
   * Both spellings matter, and only the ported one finds the hole. `URL.host` keeps the port and
   * `URL.hostname` does not, while a transport failure names the host the second way
   * (`getaddrinfo ENOTFOUND <host>`) — so a redactor that registers only `host` masks every URL
   * around the error and still writes the operator's hostname into `actual` and `skippedReason`.
   * The portless case stays in the table because it is the shape every earlier report was written
   * from, and it must keep working.
   */
  it.each([
    ['without a port', ''],
    ['with a port', ':8443'],
  ])('leaks the canary host into none of the four formats (%s)', async (_label, port) => {
    const canary = `codex-compat-canary-${randomUUID().slice(0, 8)}.invalid`;
    const endpointHost = `${canary}${port}`;
    const dir = mkdtempSync(join(tmpdir(), 'codex-compat-canary-'));
    try {
      process.env.CODEX_COMPAT_LIVE_KEY = 'sentinel-not-a-real-key';
      const run = await runCliCapturing([
        'check',
        '--base-url',
        `http://${endpointHost}`,
        '--api-key-env',
        'CODEX_COMPAT_LIVE_KEY',
        '--allow-remote',
        '--timeout',
        '3000',
        '--format',
        'terminal,md,html,json',
        '--out',
        dir,
        '--out-base',
        'canary',
      ]);

      expect(run.code).toBe(EXIT_BELOW_FLOOR);

      const artifacts: Array<[string, string]> = [['terminal (stdout)', run.stdout]];
      for (const [name, file] of [
        ['md', 'canary.md'],
        ['html', 'canary.html'],
        ['json', 'canary.json'],
      ] as Array<[string, string]>) {
        const path = join(dir, file);
        expect(existsSync(path), `${name} report was written`).toBe(true);
        artifacts.push([name, readFileSync(path, 'utf8')]);
      }

      for (const [name, content] of artifacts) {
        expect(content, `${name} must not carry the host`).not.toContain(canary);
        // Nor the bare label, in case only part of the name survived a mask.
        expect(content, `${name} must not carry the host label`).not.toContain(canary.split('.')[0] ?? canary);
      }

      // The report still has to be worth reading: the verdict and the endpoint
      // shape survive the mask. One host, two spellings, two stable tokens — the
      // URL keeps the port, the transport error cannot. Both are asserted, because
      // masking only the ported spelling is exactly the failure this catches.
      expect(run.stdout).toContain('NOT-READY');
      expect(run.stdout).toContain(maskedHost(endpointHost));
      expect(artifacts[3]?.[1]).toContain(maskedHost(endpointHost));
      expect(artifacts[3]?.[1]).toContain(maskedHost(canary));
      if (port !== '') expect(maskedHost(endpointHost)).not.toBe(maskedHost(canary));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('raw snippets against the mock with a key in the environment', () => {
  it('writes snippets that carry neither the key nor a credential header', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-compat-snippets-'));
    const key = `sk-live-${randomUUID().replace(/-/g, '')}`;
    const previous = process.env.CODEX_COMPAT_API_KEY;
    process.env.CODEX_COMPAT_API_KEY = key;
    try {
      const run = await runCliCapturing([
        'check',
        '--mock',
        'pass',
        '--include-raw-snippets',
        '--format',
        'json',
        '--out',
        dir,
        '--out-base',
        'snips',
        '--quiet',
      ]);
      // Exit 0 is itself an assertion: the fake endpoint refuses a request whose
      // body carries the key (`mock_canary_tripped`), because the key is handed
      // over as its canary.
      expect(run.code).toBe(0);

      const report = JSON.parse(readFileSync(join(dir, 'snips.json'), 'utf8')) as ReportEnvelope;
      const snippets = report.rawSnippets ?? [];
      expect(snippets.length).toBeGreaterThan(0);

      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain(key);
      expect(serialized.toLowerCase()).not.toContain('bearer ');
      for (const entry of snippets) {
        expect(entry.snippet.text).not.toContain(key);
        // The blank is not the fix: snippets are evidence, so they stay non-empty.
        expect(entry.snippet.text.length).toBeGreaterThan(0);
        expect(entry.id.length).toBeGreaterThan(0);
      }
      expect(snippets.some((entry) => entry.id.endsWith('/request'))).toBe(true);
      expect(serialized).toContain('gpt-5-codex');
    } finally {
      if (previous === undefined) delete process.env.CODEX_COMPAT_API_KEY;
      else process.env.CODEX_COMPAT_API_KEY = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
