import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { AssertionResult, ScenarioResult } from '../src/types.js';
import { computeVerdict } from '../src/verdict.js';
import { AssertionCollector } from '../src/validators/assert.js';
import { CHECK_REGISTRY, type CheckId } from '../src/validators/registry.js';

/**
 * BUGHUNT B1: a critical check recorded as a warning let a run that never
 * established the check read as a clean pass. Two layers keep that from coming
 * back — the collector refuses the call, and the verdict counts one that arrives
 * from foreign input (an older build's report, a baseline) as a failure.
 */

function scenario(id: ScenarioResult['id']): ScenarioResult {
  return { id, title: `${id} scenario`, status: 'pass', assertions: [], requests: 1 };
}

const allRunning = (): ScenarioResult[] => ((['a', 'b', 'c', 'd', 'e'] as ScenarioResult['id'][])).map(scenario);

function criticalWarning(): AssertionResult {
  return {
    id: 'B-DELTA-ASSEMBLY',
    level: 'critical',
    status: 'warn',
    scenario: 'b',
    name: 'deltas assemble',
    expected: 'delta assembly === final output text',
    actual: 'could not compare: nothing reported the final text',
    evidence: '',
    // A 2xx exchange, so the verdict cannot fall back to "nothing answered".
    httpStatus: 200,
  };
}

/**
 * 0.1.6: the top rung is a claim about a run that graded everything the registry
 * declares, so a test that wants it has to hand the verdict the critical set
 * rather than a single row.
 */
function gradedCriticals(): AssertionResult[] {
  return (Object.keys(CHECK_REGISTRY) as CheckId[])
    .filter((id) => CHECK_REGISTRY[id].level === 'critical')
    .map((id) => ({ ...criticalWarning(), id, status: 'pass', actual: `${id} held` }));
}

describe('severity guard', () => {
  it('refuses to record a critical check as a warning', () => {
    const collector = new AssertionCollector('b');
    collector.warn('B-DELTA-ASSEMBLY', 'assembled 27 chars but nothing reported the final text', 'no completion envelope carried output_text');

    const row = collector.all[0];
    expect(row?.level).toBe('critical');
    expect(row?.status).toBe('skip');
    expect(row?.skipKind).toBe('unverified');
    expect(row?.evidence).toContain('which a critical check may not be');
    // The observation itself is not lost.
    expect(row?.evidence).toContain('assembled 27 chars');
  });

  it('leaves warning-level warnings alone', () => {
    const collector = new AssertionCollector('b');
    collector.warn('B-DONE-SENTINEL', 'no [DONE] sentinel');

    expect(collector.all[0]?.status).toBe('warn');
    expect(collector.all[0]?.level).toBe('warning');
  });

  it('counts a critical warning from foreign input as a critical failure', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [criticalWarning()],
      mock: false,
      realCliTested: true,
    });

    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.criticalFailures).toContain('B-DELTA-ASSEMBLY');
    // It is a failure, not a warning: counting it twice would hide the severity.
    expect(verdict.warnings).toBe(0);
  });

  it('still reaches the top rung on a clean, fully-graded run', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [...gradedCriticals(), { ...criticalWarning(), status: 'pass', actual: 'delta assembly equals the reported text' }],
      mock: false,
      realCliTested: true,
    });

    expect(verdict.level).toBe('CODEX-READY');
    expect(verdict.scope).toBe('complete');
    expect(verdict.criticalUnrecorded).toBe(0);
  });

  it('has no scenario that calls warn() on a critical id', () => {
    const source = readFileSync(new URL('../src/scenarios.ts', import.meta.url), 'utf8');
    const sites = [...source.matchAll(/\bwarn\(\s*'([A-Z][A-Z0-9-]+)'/g)].map((match) => match[1] as CheckId);

    // Guard the guard: a regex that stopped matching would make this test vacuous.
    expect(sites.length).toBeGreaterThan(5);
    expect(sites.filter((id) => CHECK_REGISTRY[id]?.level === 'critical')).toEqual([]);
  });
});
