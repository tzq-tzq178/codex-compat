import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { EXIT_BELOW_FLOOR, EXIT_OK, main } from '../src/cli.js';
import { REPORT_SCHEMA_VERSION, TOOL_NAME, VERSION } from '../src/constants.js';
import { BaselineError, compareToBaseline, readBaseline } from '../src/report/baseline.js';
import { renderJson } from '../src/report/index.js';
import type { AssertionResult, ReportEnvelope, Status, Verdict, VerdictLevel } from '../src/types.js';

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-baseline-'));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function verdict(level: VerdictLevel, overrides: Partial<Verdict> = {}): Verdict {
  return {
    level,
    finalState: 'adjudicated',
    refusal: null,
    reasons: [],
    criticalFailures: [],
    warnings: 0,
    realCliTested: false,
    protocolCeiling: 'RESPONSES-COMPATIBLE',
    // 0.1.6: the level and the ceiling travel separately; a fixture that states
    // a level states what evidence could justify it too.
    evidenceCeiling: 'RESPONSES-COMPATIBLE',
    scope: 'complete',
    // A fixture that states "complete" states the run's own budget fact too (A1).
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
    completenessNote: 'every scenario completed',
    ...overrides,
  };
}

function assertion(id: string, status: Status, level: 'critical' | 'warning' = 'critical'): AssertionResult {
  return { id, scenario: 'a', name: id, level, status, expected: 'expected', actual: 'actual', evidence: '' };
}

/**
 * A report with only the parts a comparison reads. `baseline` itself is left out on purpose: a comparison
 * is never nested inside the report it describes.
 */
function report(level: VerdictLevel, entries: Array<[string, Status]>, overrides: Partial<ReportEnvelope> = {}): ReportEnvelope {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    tool: { name: TOOL_NAME, version: VERSION },
    generatedAt: '2026-12-17T00:00:00.000Z',
    model: 'gpt-5-codex',
    endpoint: {
      display: 'http://127.0.0.1:65535/v1/responses',
      normalized: 'http://127.0.0.1:65535/v1/responses',
      class: 'localhost-http',
      notes: [],
    },
    mode: 'mock',
    verdict: verdict(level),
    scenarios: [],
    assertions: entries.map(([id, status]) => assertion(id, status)),
    fixes: [],
    scope: { tested: [], notTested: [], endpointType: 'loopback HTTP (unencrypted)', cliSmoke: null },
    counters: { requests: 1, maxRequests: 8, timeouts: 0, skippedScenarios: 0 },
    ...overrides,
  };
}

function writeFile(name: string, content: string): string {
  const path = join(workDir, name);
  writeFileSync(path, content, 'utf8');
  return path;
}

/** Run the CLI in-process with stdout and stderr silenced; only the exit code matters here. */
async function runCli(argv: string[]): Promise<number> {
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    return await main(argv);
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
}

describe('reading a baseline report', () => {
  it('reads a report this tool wrote, ignoring fields it does not need', () => {
    const path = writeFile('ok.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']])));
    const baseline = readBaseline(path);
    expect(baseline.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    // The line below compares VERSION against the fixture this file built from VERSION: a round
    // trip, and never a version-consistency claim. Cross-source: the constant the build bakes must
    // equal the version package.json declares. Comparing VERSION with itself is how 0.1.7 shipped a
    // build whose `--version` and `tool.version` both called themselves 0.1.6.
    expect(baseline.tool.version).toBe(VERSION);
    expect(VERSION).toBe(
      (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string })
        .version,
    );
    expect(baseline.mode).toBe('mock');
    expect(baseline.verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(baseline.assertions).toEqual([{ id: 'A-JSON-ENVELOPE', name: 'A-JSON-ENVELOPE', level: 'critical', status: 'pass' }]);
  });

  it('refuses a baseline it cannot use, and says why', () => {
    expect(() => readBaseline(join(workDir, 'does-not-exist.json'))).toThrow(BaselineError);
    expect(() => readBaseline(join(workDir, 'does-not-exist.json'))).toThrow(/cannot read/);

    const notJson = writeFile('not-json.json', 'this is not json at all');
    expect(() => readBaseline(notJson)).toThrow(/is not JSON/);

    const notReport = writeFile('not-report.json', JSON.stringify({ hello: 'world' }));
    expect(() => readBaseline(notReport)).toThrow(/is not a codex-compat JSON report/);

    const wrongVersion = writeFile(
      'old-schema.json',
      renderJson({ ...report('RESPONSES-COMPATIBLE', []), schemaVersion: '0.9' }),
    );
    expect(() => readBaseline(wrongVersion)).toThrow(/was written with schema 0\.9/);
  });
});

describe('comparing a run against a baseline', () => {
  it('calls two identical runs unchanged', () => {
    const baseline = readBaseline(writeFile('same.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]));
    expect(comparison.direction).toBe('unchanged');
    expect(comparison.changed).toEqual([]);
    expect(comparison.comparable).toBe(true);
    expect(comparison.summary).toContain('verdict RESPONSES-COMPATIBLE → RESPONSES-COMPATIBLE');
  });

  it('calls a dropped verdict level a regression, and names the assertion', () => {
    const baseline = readBaseline(writeFile('pass.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]))));
    const current = report('NOT-READY', [['A-JSON-ENVELOPE', 'fail']]);
    const comparison = compareToBaseline(baseline, current);
    expect(comparison.direction).toBe('regressed');
    expect(comparison.baselineLevel).toBe('RESPONSES-COMPATIBLE');
    expect(comparison.currentLevel).toBe('NOT-READY');
    expect(comparison.summary).toContain('verdict RESPONSES-COMPATIBLE → NOT-READY');
    expect(comparison.summary).toContain('1 worse, 0 better');
    expect(comparison.changed).toEqual([
      { id: 'A-JSON-ENVELOPE', name: 'A-JSON-ENVELOPE', level: 'critical', from: 'pass', to: 'fail', kind: 'regression' },
    ]);
  });

  it('calls a raised verdict level an improvement', () => {
    const baseline = readBaseline(writeFile('fail.json', renderJson(report('NOT-READY', [['A-JSON-ENVELOPE', 'fail']]))));
    const comparison = compareToBaseline(baseline, report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]));
    expect(comparison.direction).toBe('improved');
    expect(comparison.changed[0]?.kind).toBe('improvement');
  });

  it('reports a new failure at an unchanged level as a regression, not as "no change"', () => {
    const baseline = readBaseline(writeFile('two-pass.json', renderJson(report('NOT-READY', [['A-JSON-ENVELOPE', 'pass'], ['B-CONTENT-TYPE', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('NOT-READY', [['A-JSON-ENVELOPE', 'pass'], ['B-CONTENT-TYPE', 'fail']]));
    expect(comparison.direction).toBe('regressed');
    expect(comparison.changed).toHaveLength(1);
    expect(comparison.changed[0]?.id).toBe('B-CONTENT-TYPE');
  });

  it('says "mixed" when something broke and something else was fixed', () => {
    const baseline = readBaseline(writeFile('mixed-before.json', renderJson(report('NOT-READY', [['A-JSON-ENVELOPE', 'pass'], ['B-CONTENT-TYPE', 'fail']]))));
    const comparison = compareToBaseline(baseline, report('NOT-READY', [['A-JSON-ENVELOPE', 'fail'], ['B-CONTENT-TYPE', 'pass']]));
    expect(comparison.direction).toBe('mixed');
    expect(comparison.changed.map((change) => change.kind).sort()).toEqual(['improvement', 'regression']);
  });

  it('treats an assertion that was not evaluated as absent rather than as a pass', () => {
    const baseline = readBaseline(writeFile('had-more.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass'], ['E-AUTH-ERROR-CLASS', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]));
    expect(comparison.direction).toBe('unchanged');
    expect(comparison.changed).toEqual([
      { id: 'E-AUTH-ERROR-CLASS', name: 'E-AUTH-ERROR-CLASS', level: 'critical', from: 'pass', to: 'absent', kind: 'neutral' },
    ]);
    expect(comparison.summary).toContain('0 worse');
  });

  it('counts a newly evaluated passing assertion as an improvement', () => {
    const baseline = readBaseline(writeFile('had-less.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass'], ['E-AUTH-ERROR-CLASS', 'pass']]));
    expect(comparison.direction).toBe('improved');
    expect(comparison.changed[0]).toMatchObject({ id: 'E-AUTH-ERROR-CLASS', from: 'absent', to: 'pass', kind: 'improvement' });
  });

  it('refuses to compare runs on different rungs, while still diffing them', () => {
    const baseline = readBaseline(
      writeFile('smoke.json', renderJson(report('CODEX-SMOKE-TESTED', [['A-JSON-ENVELOPE', 'pass']], { verdict: verdict('CODEX-SMOKE-TESTED', { realCliTested: true }) }))),
    );
    const comparison = compareToBaseline(baseline, report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]));
    expect(comparison.comparable).toBe(false);
    expect(comparison.note).toContain('different rungs');
    expect(comparison.summary).toContain('not comparable');
    // The level did drop, but a protocol-only run and a smoke-tested run measured different things,
    // so no direction word is claimed (BUGHUNT B7): the diff below still lists the real changes.
    expect(comparison.direction).toBe('unchanged');
    expect(comparison.changed).toEqual([]);
  });

  it('says a partial run is partial instead of reading it as a worse endpoint', () => {
    const baseline = readBaseline(writeFile('full.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]))));
    const partial = report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']], {
      verdict: verdict('RESPONSES-COMPATIBLE', { incomplete: true, completenessNote: 'one scenario did not execute' }),
    });
    const comparison = compareToBaseline(baseline, partial);
    expect(comparison.summary).toContain('this run was partial');
  });

  it('counts a new warning at an unchanged level as a regression', () => {
    const baseline = readBaseline(writeFile('warned-before.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-RESPONSE-FIELDS', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('RESPONSES-COMPATIBLE', [['A-RESPONSE-FIELDS', 'warn']]));
    expect(comparison.direction).toBe('regressed');
    expect(comparison.changed[0]).toMatchObject({ from: 'pass', to: 'warn', kind: 'regression' });
  });
});

describe('the CLI and --baseline', () => {
  it('writes the comparison into the report and stays at exit 0 for an unchanged run', async () => {
    const first = await runCli(['check', '--mock', 'pass', '--quiet', '--format', 'json', '--out', workDir, '--out-base', 'cli-baseline']);
    expect(first).toBe(EXIT_OK);
    const baselinePath = join(workDir, 'cli-baseline.json');
    const second = await runCli(['check', '--mock', 'pass', '--quiet', '--format', 'json', '--out', workDir, '--out-base', 'cli-compared', '--baseline', baselinePath]);
    expect(second).toBe(EXIT_OK);
    const written = JSON.parse(readFileSync(join(workDir, 'cli-compared.json'), 'utf8')) as {
      baseline?: { direction: string; comparable: boolean; changed: unknown[] };
    };
    expect(written.baseline?.direction).toBe('unchanged');
    expect(written.baseline?.comparable).toBe(true);
    expect(written.baseline?.changed).toEqual([]);
  });

  it('exits 1 when an assertion got worse at an unchanged verdict level', async () => {
    const code = await runCli(['check', '--mock', 'pass', '--quiet', '--format', 'json', '--out', workDir, '--out-base', 'flip-source']);
    expect(code).toBe(EXIT_OK);

    // The passing run warns about a few optional fields. Writing those warnings away in the baseline
    // makes the next identical run look worse than the baseline while the verdict stays RESPONSES-
    // COMPATIBLE — the one case where the exit code is decided by --baseline alone.
    const source = JSON.parse(readFileSync(join(workDir, 'flip-source.json'), 'utf8')) as {
      assertions: Array<{ status: string }>;
    };
    const warned = source.assertions.filter((assertion) => assertion.status === 'warn');
    expect(warned.length).toBeGreaterThan(0);
    for (const assertion of warned) assertion.status = 'pass';
    const baselinePath = writeFile('flipped.json', JSON.stringify(source));

    const regressed = await runCli(['check', '--mock', 'pass', '--quiet', '--baseline', baselinePath]);
    expect(regressed).toBe(EXIT_BELOW_FLOOR);

    // Same run without --baseline: the verdict floor is what decides, and it is met.
    const plain = await runCli(['check', '--mock', 'pass', '--quiet']);
    expect(plain).toBe(EXIT_OK);
  });

  it('refuses to run against a baseline it cannot use', async () => {
    await expect(runCli(['check', '--mock', 'pass', '--quiet', '--baseline', join(workDir, 'nope.json')])).rejects.toThrow(BaselineError);
  });
});

describe('BUGHUNT B7: a diff has to describe the same experiment', () => {
  it('counts a check that used to pass and is skipped now as lost coverage, not as neutral', () => {
    const baseline = readBaseline(writeFile('b7-skip-before.json', renderJson(report('RESPONSES-COMPATIBLE', [['C-TERMINAL-STATE', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('RESPONSES-COMPATIBLE', [['C-TERMINAL-STATE', 'skip']]));

    expect(comparison.changed).toEqual([
      { id: 'C-TERMINAL-STATE', name: 'C-TERMINAL-STATE', level: 'critical', from: 'pass', to: 'skip', kind: 'regression' },
    ]);
    expect(comparison.summary).toContain('1 worse, 0 better');
  });

  it('does not turn a vanished id into good news, not even when it was failing before', () => {
    const baseline = readBaseline(writeFile('b7-vanish-before.json', renderJson(report('NOT-READY', [['A-JSON-ENVELOPE', 'fail'], ['B-CONTENT-TYPE', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('NOT-READY', [['B-CONTENT-TYPE', 'pass']]));

    const change = comparison.changed.find((entry) => entry.id === 'A-JSON-ENVELOPE');
    expect(change?.to).toBe('absent');
    expect(change?.kind).toBe('neutral');
    expect(comparison.summary).toContain('0 worse, 0 better');
  });

  it('refuses to claim a direction across a mock baseline and a live run', () => {
    const baseline = readBaseline(writeFile('b7-mode-before.json', renderJson(report('RESPONSES-COMPATIBLE', [['A-JSON-ENVELOPE', 'pass']]))));
    const comparison = compareToBaseline(baseline, report('NOT-READY', [['A-JSON-ENVELOPE', 'fail']], { mode: 'live' }));

    expect(comparison.modeComparable).toBe(false);
    expect(comparison.comparable).toBe(false);
    // The per-assertion diff is still listed — the facts do not disappear — but the direction word
    // does, because "regressed" beside "not comparable" is a contradiction.
    expect(comparison.changed).toHaveLength(1);
    expect(comparison.changed[0]?.kind).toBe('regression');
    expect(comparison.direction).toBe('unchanged');
    expect(comparison.summary).toContain('not comparable');
    expect(comparison.summary).toContain('built-in fake endpoint');
  });
});
