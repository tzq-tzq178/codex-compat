import { describe, expect, it } from 'vitest';

import type { AssertionResult, ScenarioResult } from '../src/types.js';
import { computeVerdict } from '../src/verdict.js';
import { CHECK_REGISTRY, type CheckId } from '../src/validators/registry.js';

/**
 * 0.1.4 group 2: the verdict has to answer two questions instead of one, and it
 * has to stop short of claiming more than the evidence supports.
 *
 *  1. "Protocol" and "CLI" are different claims backed by different evidence:
 *     `RESPONSES-COMPATIBLE` says the wire format held, not that a Codex session
 *     finished, and a report must be able to state both without implying one.
 *  2. "What can a Codex session do here" is three capability groups
 *     (Basic/Tool/Session), because a gateway that streams text but cannot hand
 *     over a tool call fails a session while still passing half the ladder.
 *  3. A mock run is evidence about the checker and its own fixture, never about
 *     a real gateway, and a run that measured part of the surface (`--only`,
 *     skipped scenarios, ungraded critical checks) must not read as complete.
 */
function scenario(id: ScenarioResult['id'], status: ScenarioResult['status'] = 'pass'): ScenarioResult {
  return { id, title: id, status, assertions: [], requests: 1 };
}

function assertion(
  id: string,
  scenarioId: ScenarioResult['id'],
  status: AssertionResult['status'],
  level: 'critical' | 'warning' = 'critical',
  extra: Partial<AssertionResult> = {},
): AssertionResult {
  return { id, scenario: scenarioId, name: id, level, status, expected: 'expected', actual: 'actual', evidence: '', ...extra };
}

const running = (): ScenarioResult[] => [
  scenario('a'),
  scenario('b'),
  scenario('c'),
  scenario('d'),
  scenario('e'),
];

function tier(verdict: ReturnType<typeof computeVerdict>, name: string) {
  const found = verdict.tiers.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no tier "${name}"`);
  return found;
}

/**
 * 0.1.6, four-way audit: a run owns the upper rungs only when it graded every
 * critical check the registry declares. A hand-written assertion list is partial
 * coverage and the verdict caps it there, so the top-rung cases grade the set.
 */
const gradedCriticals = (): AssertionResult[] =>
  (Object.keys(CHECK_REGISTRY) as CheckId[])
    .filter((id) => CHECK_REGISTRY[id].level === 'critical')
    .map((id) => assertion(id, 'a', 'pass', 'critical', { httpStatus: 200 }));

describe('capability tiers', () => {
  it('lights Basic and Tool from a clean mock run, and leaves Session unverified without a CLI session', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [assertion('A-HTTP-STATUS', 'a', 'pass'), assertion('C-FUNCTION-CALL-ITEM', 'c', 'pass')],
      mock: true,
    });

    expect(tier(verdict, 'Basic').status).toBe('verified');
    expect(tier(verdict, 'Tool').status).toBe('verified');
    expect(tier(verdict, 'Session').status).toBe('unverified');
    expect(tier(verdict, 'Session').note).toContain('no real Codex CLI session');
    // A mock run measured the checker, not a gateway, and every group says so.
    expect(verdict.source).toBe('mock');
    for (const group of verdict.tiers) expect(group.evidence).toBe('mock');
    expect(tier(verdict, 'Basic').note).toContain('bundled fake endpoint');
  });

  it('fails the group whose critical check failed', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [assertion('C-FUNCTION-CALL-ITEM', 'c', 'fail')],
      mock: false,
    });

    expect(tier(verdict, 'Tool').status).toBe('failed');
    expect(tier(verdict, 'Tool').blockingIds).toContain('C-FUNCTION-CALL-ITEM');
    expect(tier(verdict, 'Basic').status).toBe('verified');
  });

  it('leaves a group unverified when a critical check it was meant to grade could not be graded', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [
        assertion('D-STATEFUL-CONTINUE', 'd', 'skip', 'critical', { skipKind: 'unverified', actual: 'no continuation was observed' }),
        assertion('D-STATELESS-CONTINUE', 'd', 'pass'),
      ],
      mock: false,
    });

    expect(tier(verdict, 'Tool').status).toBe('unverified');
    expect(tier(verdict, 'Session').status).toBe('unverified');
    expect(verdict.criticalUnverified).toBe(1);
  });

  it('does not unlight a group for a conditional check that never came up', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [assertion('B-TRUNCATED-STREAM', 'b', 'skip', 'critical', { skipKind: 'not-applicable', actual: 'the stream was not truncated' })],
      mock: false,
    });

    expect(tier(verdict, 'Basic').status).toBe('verified');
    expect(tier(verdict, 'Basic').notApplicableCritical).toBe(1);
    expect(tier(verdict, 'Basic').note).toContain('had no occasion to run');
    expect(verdict.criticalUnverified).toBe(0);
  });

  it('treats a restricted run as partial, and does not call the groups it skipped verified', () => {
    const verdict = computeVerdict({
      scenarios: [scenario('a')],
      assertions: [assertion('A-HTTP-STATUS', 'a', 'pass')],
      mock: false,
      only: ['a'],
    });

    expect(verdict.incomplete).toBe(true);
    expect(verdict.completenessNote).toContain('restricted to scenario(s) a');
    // Basic covers a *and* b, and b is not part of a `--only a` run, so even
    // the group that ran half of its checks cannot be called verified.
    expect(tier(verdict, 'Basic').status).toBe('unverified');
    expect(tier(verdict, 'Basic').note).toContain('scenario b did not run');
    expect(tier(verdict, 'Tool').status).toBe('unverified');
    expect(tier(verdict, 'Tool').note).toContain('scenario c did not run');
    expect(tier(verdict, 'Session').status).toBe('unverified');
  });

  it('keeps the CLI claim out of the protocol claim', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: gradedCriticals(),
      mock: false,
      realCliTested: true,
    });

    expect(verdict.protocolCeiling).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.level).toBe('CODEX-READY');
    expect(verdict.evidenceCeiling).toBe('CODEX-READY');
    expect(verdict.cliVerified).toBe(true);
    expect(verdict.cliLevel).toBe('CODEX-READY');

    const withoutCli = computeVerdict({
      scenarios: running(),
      assertions: gradedCriticals(),
      mock: false,
    });
    expect(withoutCli.cliVerified).toBe(false);
    expect(withoutCli.cliLevel).toBeNull();
    expect(withoutCli.level).toBe('RESPONSES-COMPATIBLE');
  });

  it('caps a mock run at the protocol rung, and withholds the CLI claim with it', () => {
    /*
     * 0.1.6, four-way audit: a hand-built verdict (an older report, a fixture)
     * used to publish CODEX-SMOKE-TESTED / CODEX-READY from a CLI session that
     * had been driven against the bundled fake server. The fixture can only show
     * that the checker and its fixture agree, so the CLI claim is withheld.
     */
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: gradedCriticals(),
      mock: true,
      realCliTested: true,
    });

    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.evidenceCeiling).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.cliVerified).toBe(false);
    expect(verdict.cliLevel).toBeNull();
    expect(verdict.reasons.some((reason) => reason.includes('bundled fake server'))).toBe(true);
    expect(verdict.reasons.some((reason) => reason.includes('CLI claim is withheld'))).toBe(true);
  });

  it('caps a restricted run at the protocol rung and names the restriction', () => {
    const verdict = computeVerdict({
      scenarios: [scenario('a')],
      assertions: gradedCriticals(),
      mock: false,
      realCliTested: true,
      only: ['a'],
    });

    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.scope).toBe('restricted');
    expect(verdict.evidenceCeiling).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.reasons.some((reason) => reason.includes('restricted to'))).toBe(true);
  });

  it('caps a run that never recorded a declared critical check', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [assertion('A-HTTP-STATUS', 'a', 'pass', 'critical', { httpStatus: 200 })],
      mock: false,
      realCliTested: true,
    });

    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.criticalUnrecorded).toBeGreaterThan(0);
    expect(verdict.reasons.some((reason) => reason.includes('produced no record at all'))).toBe(true);
  });
});

/**
 * 0.1.4 group 3, BUGHUNT B6: one id legitimately appears more than once in a
 * run — `D-HTTP-STATUS` is recorded per continuation leg — and a consumer keyed
 * by id (a CI gate, a baseline diff) could read a `pass` row and miss the `warn`
 * row beside it. Counts are therefore taken over ids with the worst status
 * winning, and the number of collapsed rows travels with them.
 */
describe('verdict counts are taken over ids', () => {
  it('does not let a pass row hide a warn row with the same id', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [
        assertion('D-HTTP-STATUS', 'd', 'pass'),
        assertion('D-HTTP-STATUS', 'd', 'warn', 'critical', { actual: 'the stateful leg was answered 400' }),
      ],
      mock: true,
    });

    expect(verdict.duplicateIdRows).toBe(1);
    expect(verdict.criticalFailures).toEqual(['D-HTTP-STATUS']);
  });

  it('reports no collapsing when every row has its own id', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [assertion('A-JSON-ENVELOPE', 'a', 'pass'), assertion('C-TOOL-NAME', 'c', 'pass')],
      mock: true,
    });

    expect(verdict.duplicateIdRows).toBe(0);
    expect(verdict.criticalFailures).toEqual([]);
  });

  it('states how many critical checks did not apply instead of leaving them to be added up (BUGHUNT B2)', () => {
    const verdict = computeVerdict({
      scenarios: running(),
      assertions: [
        assertion('C-FUNCTION-CALL-ITEM', 'c', 'pass'),
        assertion('C-TERMINAL-STATE', 'c', 'skip', 'critical', { skipKind: 'not-applicable', actual: 'the stream could not be forced' }),
        assertion('B-TRUNCATED-STREAM', 'b', 'skip', 'critical', { skipKind: 'not-applicable', actual: 'the trace did not truncate' }),
        assertion('C-ARGUMENTS-JSON', 'c', 'skip', 'critical', { skipKind: 'unverified', actual: 'the tool call never arrived' }),
      ],
      mock: true,
    });

    // Two critical checks did not apply here and one was meant to be graded and was not. The two
    // counts have to stay apart: only the second is a hole in the run's own plan, but neither is
    // evidence that the endpoint satisfies the check.
    expect(verdict.criticalNotApplicable).toBe(2);
    expect(verdict.criticalUnverified).toBe(1);
    expect(verdict.reasons.join(' ')).toContain('2 critical check(s) did not apply to this run');
  });
});
