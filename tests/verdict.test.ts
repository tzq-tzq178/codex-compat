import { describe, expect, it } from 'vitest';

import type { ScenarioId } from '../src/constants.js';
import type { AssertionResult, Level, ScenarioResult, Status, Verdict } from '../src/types.js';
import { CHECK_REGISTRY, transportFailureId } from '../src/validators/registry.js';
import type { CheckId } from '../src/validators/registry.js';
import {
  PROTOCOL_CEILING_NOTE,
  compareVerdicts,
  computeCoverage,
  computeVerdict,
  verdictRank,
} from '../src/verdict.js';

const ALL_SCENARIOS: ScenarioId[] = ['a', 'b', 'c', 'd', 'e'];

function assertion(id: string, status: Status, level: Level = 'critical', extra: Partial<AssertionResult> = {}): AssertionResult {
  return {
    id,
    level,
    status,
    scenario: 'a',
    name: id,
    expected: 'expected value',
    actual: 'observed value',
    evidence: '',
    ...extra,
  };
}

/** An assertion that came from a real 2xx exchange, so "something answered" is recorded. */
function answered(id: string): AssertionResult {
  return assertion(id, 'pass', 'critical', { httpStatus: 200 });
}

/**
 * 0.1.6, four-way audit: the upper rungs are claims about a run that graded
 * everything the registry declares. A hand-written assertion list is partial
 * coverage — the verdict caps it now — so a test that wants the top rung has to
 * record the registry's critical set, exactly the way a real run does.
 */
const gradedCriticals = (): AssertionResult[] =>
  (Object.keys(CHECK_REGISTRY) as CheckId[]).filter((id) => CHECK_REGISTRY[id].level === 'critical').map((id) => answered(id));

function scenario(id: ScenarioId, status: ScenarioResult['status'], extra: Partial<ScenarioResult> = {}): ScenarioResult {
  return { id, title: `${id} scenario`, status, assertions: [], requests: 1, ...extra };
}

const allRunning = () => ALL_SCENARIOS.map((id) => scenario(id, 'pass'));

describe('the verdict ladder', () => {
  it('a clean full run reaches RESPONSES-COMPATIBLE and never claims CODEX-READY', () => {
    const verdict = computeVerdict({ scenarios: allRunning(), assertions: gradedCriticals(), mock: false });
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.protocolCeiling).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.criticalFailures).toEqual([]);
    expect(verdict.realCliTested).toBe(false);
    expect(verdict.reasons.join('\n')).toContain('every scenario completed and no critical check failed');
    expect(verdict.reasons.join('\n')).toContain('stops one rung below CODEX-SMOKE-TESTED');
  });

  it('any critical failure ends at NOT-READY even though the endpoint answered', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [
        answered('A-JSON-ENVELOPE'),
        assertion('C-FUNCTION-CALL-ITEM', 'fail', 'critical', {
          httpStatus: 200,
          actual: 'the response carried no function_call item',
          evidence: 'deltas=0',
        }),
      ],
      mock: false,
    });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.protocolCeiling).toBe('NOT-READY');
    expect(verdict.reasons[0]).toBe('the endpoint answered, but the Responses dialect is not fully met:');
    expect(verdict.reasons.some((reason) => reason.includes('C-FUNCTION-CALL-ITEM'))).toBe(true);
    expect(verdict.reasons.some((reason) => reason.includes('deltas=0'))).toBe(true);
    expect(verdict.reasons.some((reason) => reason.includes('severity note'))).toBe(true);
    expect(verdict.criticalFailures).toEqual(['C-FUNCTION-CALL-ITEM']);
  });

  it('leads with the reachability explanation when nothing usable came back', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [
        assertion('A-HTTP-STATUS', 'fail', 'critical', { actual: 'the endpoint did not answer with a usable response' }),
        answered('B-CONTENT-TYPE'),
      ],
      mock: false,
    });
    expect(verdict.level).toBe('NOT-READY');
    // P0-2: the headline comes from the HTTP facts, not from the sentence "the endpoint
    // did not answer with a usable response" — no status was recorded at all here.
    expect(verdict.reasons[0]).toBe('no HTTP response arrived for the request(s) that failed, so the endpoint was not reached:');
  });

  it('gives a transport failure its own headline instead of blaming the dialect', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [assertion('D-HTTP-STATUS', 'fail', 'critical', { actual: 'transport error: socket hang up before any response' })],
      mock: false,
    });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.reasons[0]).toBe('no HTTP response was recorded in this run, so the dialect could not be exercised at all');
  });

  it('fails closed when the run emitted an id the registry does not declare', () => {
    // The assertion passes, so nothing else would stop this run from claiming
    // RESPONSES-COMPATIBLE: the fail-closed branch is the only thing standing
    // between a checker bug and a published verdict about somebody's gateway.
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [answered('A-JSON-ENVELOPE'), assertion('Z-NOT-A-CHECK', 'pass', 'warning')],
      mock: false,
    });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.protocolCeiling).toBe('NOT-READY');
    expect(verdict.incomplete).toBe(true);
    expect(verdict.completenessNote).toContain('withheld');
    expect(verdict.reasons[0]).toBe(
      'the checker emitted assertion id(s) outside its own registry, so this report is inconsistent and cannot be published as a verdict about this endpoint:',
    );
    expect(verdict.reasons.some((reason) => reason.includes('"Z-NOT-A-CHECK"'))).toBe(true);
    expect(verdict.criticalFailures).toEqual([]);
  });

  it('says so instead of over-claiming when no scenario ever saw a 2xx response', () => {
    const verdict = computeVerdict({ scenarios: allRunning(), assertions: [assertion('A-JSON-ENVELOPE', 'pass')], mock: false });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.reasons[0]).toBe('no HTTP response was recorded in this run, so the dialect could not be exercised at all');
  });

  it('refuses to conclude anything when no scenario ran', () => {
    const verdict = computeVerdict({
      scenarios: ALL_SCENARIOS.map((id) => scenario(id, 'skipped', { skippedReason: 'budget' })),
      assertions: [],
      mock: false,
    });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.reasons[0]).toBe('no scenario executed, so nothing about this endpoint was established');
  });

  it('fails closed when the checker itself is inconsistent', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [
        answered('A-JSON-ENVELOPE'),
        assertion('D-NO-FALSE-GLOBAL-FAILURE', 'fail', 'critical', { actual: 'two scenarios disagreed about the same fact' }),
      ],
      mock: false,
    });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.reasons[0]).toContain('the checker itself reported a self-consistency failure');
  });

  it('reports a partial run as a floor rather than a finding', () => {
    const scenarios = [
      ...ALL_SCENARIOS.slice(0, 4).map((id) => scenario(id, 'pass')),
      scenario('e', 'skipped', { skippedReason: 'the request budget ran out' }),
    ];
    const verdict = computeVerdict({ scenarios, assertions: [answered('A-JSON-ENVELOPE')], mock: false });
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.reasons.some((reason) => reason.includes('only 4 of 5 scenarios executed'))).toBe(true);
    expect(verdict.reasons.some((reason) => reason.includes('scenario e did not run: the request budget ran out'))).toBe(true);
    expect(verdict.reasons.some((reason) => reason.includes('this verdict is not final'))).toBe(true);
  });

  it('never lets a warning-level failure decide the verdict', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [answered('A-JSON-ENVELOPE'), assertion('A-RESPONSE-FIELDS', 'fail', 'warning', { httpStatus: 200 })],
      mock: false,
    });
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.warnings).toBe(1);
    expect(verdict.criticalFailures).toEqual([]);
  });

  it('summarises warning-level failures inside an already-failing run', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [
        answered('A-JSON-ENVELOPE'),
        assertion('C-FUNCTION-CALL-ITEM', 'fail', 'critical', { httpStatus: 200 }),
        assertion('C-TOOL-NAME', 'fail', 'warning', { httpStatus: 200 }),
      ],
      mock: false,
    });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.warnings).toBe(1);
    expect(verdict.reasons.some((reason) => reason.includes('and 1 warning-level check(s) failed as well'))).toBe(true);
  });

  it('unlocks CODEX-READY only with a real CLI session, and keeps the ceiling honest', () => {
    const verdict = computeVerdict({ scenarios: allRunning(), assertions: gradedCriticals(), mock: false, realCliTested: true });
    expect(verdict.level).toBe('CODEX-READY');
    expect(verdict.realCliTested).toBe(true);
    // The evidence ceiling travels with the level: a complete live run that
    // graded everything can justify the top rung.
    expect(verdict.evidenceCeiling).toBe('CODEX-READY');
    expect(verdict.scope).toBe('complete');
    expect(verdict.protocolCeiling).toBe('RESPONSES-COMPATIBLE');
    expect(verdictRank(verdict.protocolCeiling)).toBeLessThan(verdictRank(verdict.level));
    expect(verdict.reasons.some((reason) => reason.includes('a real Codex CLI session was driven'))).toBe(true);
  });

  it('carries the mock and budget caveats inside the verdict itself', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [answered('A-JSON-ENVELOPE')],
      mock: true,
      budgetExhausted: true,
    });
    expect(verdict.reasons.some((reason) => reason.includes('bundled fake server'))).toBe(true);
    expect(verdict.reasons.some((reason) => reason.includes('request budget was exhausted'))).toBe(true);
  });

  it('mentions the assertions that could not be evaluated', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [
        answered('A-JSON-ENVELOPE'),
        assertion('C-STATELESS-INPUT-ECHO', 'skip', 'critical', { evidence: 'stateless style not advertised' }),
      ],
      mock: false,
    });
    expect(verdict.reasons.some((reason) => reason.includes('1 assertion(s) could not be evaluated'))).toBe(true);
  });

  it('never reports a ceiling above the level it reached', () => {
    const inputs = [
      { scenarios: allRunning(), assertions: [answered('A-JSON-ENVELOPE')], mock: false },
      { scenarios: allRunning(), assertions: [assertion('C-FUNCTION-CALL-ITEM', 'fail')], mock: false },
      { scenarios: [], assertions: [], mock: false },
      { scenarios: allRunning(), assertions: [answered('A-JSON-ENVELOPE')], mock: true, realCliTested: true },
    ];
    for (const input of inputs) {
      const verdict = computeVerdict(input);
      expect(verdictRank(verdict.protocolCeiling)).toBeLessThanOrEqual(verdictRank(verdict.level));
    }
  });

  it('ranks the rungs by how much was actually established', () => {
    const ranks = (['NOT-READY', 'RESPONSES-COMPATIBLE', 'CODEX-SMOKE-TESTED', 'CODEX-READY'] as const).map(verdictRank);
    expect(ranks).toEqual([0, 1, 2, 3]);
  });

  it('states the protocol ceiling in prose without turning it into a per-run excuse', () => {
    expect(PROTOCOL_CEILING_NOTE).toContain('CODEX-SMOKE-TESTED');
    expect(PROTOCOL_CEILING_NOTE).toContain('CODEX-READY');
  });

  it('counts skips separately from failures', () => {
    const coverage = computeCoverage(allRunning(), [
      answered('A-JSON-ENVELOPE'),
      assertion('A-RESPONSE-FIELDS', 'warn', 'warning'),
      assertion('C-FUNCTION-CALL-ITEM', 'fail', 'critical'),
      assertion('C-STATELESS-INPUT-ECHO', 'skip', 'critical'),
    ]);
    expect(coverage).toEqual({ total: 4, passed: 1, warned: 1, failed: 1, skipped: 1, skippedUnverified: 0 });
  });

  it('refuses to compare verdicts taken on different rungs', () => {
    const protocol: Verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [answered('A-JSON-ENVELOPE')],
      mock: false,
    });
    const smoke: Verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [answered('A-JSON-ENVELOPE')],
      mock: false,
      realCliTested: true,
    });
    const crossRung = compareVerdicts(protocol, smoke);
    expect(crossRung.comparable).toBe(false);
    expect(crossRung.note).toContain('different rungs');

    const sameRung = compareVerdicts(
      protocol,
      computeVerdict({ scenarios: allRunning(), assertions: [answered('A-JSON-ENVELOPE')], mock: false }),
    );
    expect(sameRung.comparable).toBe(true);
    expect(sameRung.note).toContain('same rung');

    const weaker = computeVerdict({
      scenarios: allRunning(),
      assertions: [assertion('C-FUNCTION-CALL-ITEM', 'fail', 'critical')],
      mock: false,
    });
    expect(compareVerdicts(protocol, weaker).note).toContain('stronger');
    expect(compareVerdicts(weaker, protocol).note).toContain('weaker');
  });
});

/* ------------------------------------------------------------------ */
/* The tool round-trip has two independent legs                        */
/* ------------------------------------------------------------------ */

/** Levels come from the registry, exactly as they do in a real run. */
function fromRegistry(id: CheckId, status: Status, extra: Partial<AssertionResult> = {}): AssertionResult {
  return assertion(id, status, CHECK_REGISTRY[id].level, extra);
}

/**
 * A run where one continuation leg of scenario D fails. The assertions mirror
 * what `scenarioD` actually collects: a failed leg skips its own consumption
 * proof, and the aggregation reports whether *any* leg worked.
 *
 * The streaming leg's id is critical, so its failure is what turns scenario d
 * into a failed scenario; a stateless-only failure stays warning-level.
 */
function toolRoundTrip(streaming: Status, stateless: Status): { scenarios: ScenarioResult[]; assertions: AssertionResult[] } {
  const bothFailed = streaming === 'fail' && stateless === 'fail';
  return {
    scenarios: ALL_SCENARIOS.map((id) => scenario(id, id === 'd' && streaming === 'fail' ? 'fail' : 'pass')),
    assertions: [
      answered('A-JSON-ENVELOPE'),
      fromRegistry('C-FUNCTION-CALL-ITEM', 'pass', { httpStatus: 200 }),
      fromRegistry('D-STATEFUL-CONTINUE', streaming, { httpStatus: streaming === 'fail' ? 400 : 200 }),
      fromRegistry('D-STATEFUL-CONSUMES-TOOL-OUTPUT', streaming === 'fail' ? 'skip' : 'pass', { httpStatus: 200 }),
      fromRegistry('D-STATELESS-CONTINUE', stateless, { httpStatus: stateless === 'fail' ? 500 : 200 }),
      fromRegistry('D-STATELESS-INPUT-ECHO', stateless === 'fail' ? 'skip' : 'pass', { httpStatus: 200 }),
      fromRegistry('D-AT-LEAST-ONE-CONTINUATION', bothFailed ? 'fail' : 'pass', { httpStatus: 200 }),
    ],
  };
}

describe('the tool round-trip legs', () => {
  it('a streaming-continuation refusal is a warning, and the open stateless leg carries the run', () => {
    const run = toolRoundTrip('fail', 'pass');
    const verdict = computeVerdict({ scenarios: run.scenarios, assertions: run.assertions, mock: false });
    // P2-2: the two legs are alternative paths, so refusing one of them is a warning;
    // the aggregate id (D-AT-LEAST-ONE-CONTINUATION) keeps the weight for the case
    // where no path works at all.
    expect(verdict.criticalFailures).not.toContain('D-STATEFUL-CONTINUE');
    expect(verdict.criticalFailures).toEqual([]);
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(run.scenarios.find((entry) => entry.id === 'd')?.status).toBe('fail');
    // The stateless replay still passed, so this is not a global "tool workflows
    // are broken" claim: the failure stays attached to the one leg that was refused.
    expect(computeCoverage(run.scenarios, run.assertions).failed).toBe(1);
  });

  it('a stateless-only failure is not generalised into a global failure', () => {
    const run = toolRoundTrip('pass', 'fail');
    const verdict = computeVerdict({ scenarios: run.scenarios, assertions: run.assertions, mock: false });
    expect(verdict.criticalFailures).toEqual([]);
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(computeCoverage(run.scenarios, run.assertions).failed).toBe(1);
  });

  it('both legs failing ends at NOT-READY with the aggregate id', () => {
    const run = toolRoundTrip('fail', 'fail');
    const verdict = computeVerdict({ scenarios: run.scenarios, assertions: run.assertions, mock: false });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.criticalFailures).toContain('D-AT-LEAST-ONE-CONTINUATION');
    expect(run.scenarios.find((entry) => entry.id === 'd')?.status).toBe('fail');
  });
});

describe('the top rung is a claim about what was graded', () => {
  it('keeps a real CLI session one rung down when a check could not be graded', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [
        answered('A-JSON-ENVELOPE'),
        assertion('D-TERMINAL-STATE', 'skip', 'critical', {
          httpStatus: 200,
          skipKind: 'unverified',
          actual: 'the continuation leg was never sent',
        }),
      ],
      mock: false,
      realCliTested: true,
    });

    expect(verdict.realCliTested).toBe(true);
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.reasons.join('\n')).toContain('D-TERMINAL-STATE');
    expect(verdict.reasons.join('\n')).toContain('could not be');
  });

  it('still reaches the top rung when every skip was a condition that never came up', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: [
        ...gradedCriticals(),
        assertion('D-STATELESS-INPUT-ECHO', 'skip', 'warning', {
          skipKind: 'not-applicable',
          actual: 'the endpoint never produced the situation this check describes',
        }),
      ],
      mock: false,
      realCliTested: true,
    });

    expect(verdict.level).toBe('CODEX-READY');
    expect(verdict.scope).toBe('complete');
  });
});

describe('declared checks that produced no record at all (R2)', () => {
  const declared = Object.keys(CHECK_REGISTRY) as CheckId[];
  /** Every declared id answers, so only the omissions below can show up. */
  const recorded = (ids: CheckId[] = declared) => ids.map((id) => answered(id));

  it('names the ids the run never recorded and counts the critical ones', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: recorded(declared.filter((id) => id !== 'A-JSON-ENVELOPE')),
      mock: false,
    });
    expect(verdict.unrecordedIds).toEqual(['A-JSON-ENVELOPE']);
    expect(verdict.criticalUnrecorded).toBe(1);
    expect(verdict.completenessNote).toContain('1 declared check(s)');
    expect(verdict.completenessNote).toContain('produced no record at all');
  });

  it('reports no gaps when every declared id was recorded', () => {
    const verdict = computeVerdict({ scenarios: allRunning(), assertions: recorded(), mock: false });
    expect(verdict.unrecordedIds).toEqual([]);
    expect(verdict.criticalUnrecorded).toBe(0);
    expect(verdict.completenessNote).not.toContain('produced no record');
  });

  it('counts a missing warning id as a gap but not as a critical one', () => {
    const warningId = declared.find((id) => CHECK_REGISTRY[id].level === 'warning');
    expect(warningId, 'the registry declares no warning id').toBeDefined();
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: recorded(declared.filter((id) => id !== warningId)),
      mock: false,
    });
    expect(verdict.unrecordedIds).toEqual([warningId]);
    expect(verdict.criticalUnrecorded).toBe(0);
  });

  it('treats scenario e\u2019s synthetic transport id as conditional by declaration, not missing', () => {
    const verdict = computeVerdict({
      scenarios: allRunning(),
      assertions: recorded(declared.filter((id) => id !== transportFailureId('e'))),
      mock: false,
    });
    expect(verdict.unrecordedIds).toEqual([]);
    expect(verdict.criticalUnrecorded).toBe(0);
  });
});
