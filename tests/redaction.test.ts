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
import { Redactor } from '../src/security/redact.js';
import type { AssertionResult, ReportEnvelope } from '../src/types.js';

const PLACEHOLDER_HOST = '[REDACTED-HOST]';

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
    tool: { name: 'codex-compat', version: '1.0.0' },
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
      reasons: [`nothing answered at http://${canary}/v1/responses`],
      criticalFailures: ['A-HTTP-STATUS'],
      warnings: 0,
      realCliTested: false,
      protocolCeiling: 'RESPONSES-COMPATIBLE',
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

    const guarded = redactEnvelope(envelope, redactor);
    const serialized = JSON.stringify(guarded);
    expect(serialized).not.toContain(canary);
    expect(serialized).not.toContain(canary.split('.')[0] ?? canary);
    expect(serialized).toContain(PLACEHOLDER_HOST);
    // The path is what stays useful after the host is masked.
    expect(guarded.endpoint.display).toBe(`http://${PLACEHOLDER_HOST}/v1/responses`);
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
  it('leaks the canary host into none of the four formats', async () => {
    const canary = `codex-compat-canary-${randomUUID().slice(0, 8)}.invalid`;
    const dir = mkdtempSync(join(tmpdir(), 'codex-compat-canary-'));
    try {
      const run = await runCliCapturing([
        'check',
        '--base-url',
        `http://${canary}`,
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
      // shape survive the mask.
      expect(run.stdout).toContain('NOT-READY');
      expect(run.stdout).toContain(PLACEHOLDER_HOST);
      expect(artifacts[3]?.[1]).toContain(PLACEHOLDER_HOST);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
