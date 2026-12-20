/**
 * The HTTP fact chain (root-cause order: P0-2, P1-1, P1-2, P1-3, P2-1, P2-2).
 *
 * These cases are unit-level on purpose: each one calls `computeVerdict` (or
 * `httpFacts`) with rows describing exactly one shape, so a failure names the rule
 * that broke rather than a gateway that misbehaved. The end-to-end shapes — a stub
 * that answers 401 and then drops the connection, a real connection refusal — live
 * in tests/auth-and-operational.test.ts, tests/refusal-channels.test.ts and
 * tests/auth-stop-contract.test.ts, which drive the real CLI against a real socket.
 */
import { describe, expect, it } from 'vitest';

import type { ScenarioId } from '../src/constants.js';
import type { AssertionResult, Level, ScenarioResult, Status } from '../src/types.js';
import { CHECK_REGISTRY, transportFailureId } from '../src/validators/registry.js';
import type { CheckId } from '../src/validators/registry.js';
import { computeVerdict, httpFacts, verdictRank } from '../src/verdict.js';

const ALL_SCENARIOS: ScenarioId[] = ['a', 'b', 'c', 'd', 'e'];

/** Every case here is a live reading, so the required mock: false is supplied once. */
type VerdictSeed = Parameters<typeof computeVerdict>[0];
const judge = (input: Omit<VerdictSeed, 'mock'>): ReturnType<typeof computeVerdict> =>
  computeVerdict({ ...input, mock: false } as VerdictSeed);

function assertion(id: string, status: Status, level: Level = 'critical', extra: Partial<AssertionResult> = {}): AssertionResult {
  return { id, level, status, scenario: 'a', name: id, expected: 'expected value', actual: 'observed value', evidence: '', ...extra };
}

function answered(id: string): AssertionResult {
  return assertion(id, 'pass', 'critical', { httpStatus: 200 });
}

/** Every registry id at the given level, as a passing row — the shape a complete run has. */
function graded(level: Level): AssertionResult[] {
  return (Object.keys(CHECK_REGISTRY) as CheckId[]).filter((id) => CHECK_REGISTRY[id].level === level).map((id) => answered(id));
}

function scenario(id: ScenarioId, status: ScenarioResult['status'], extra: Partial<ScenarioResult> = {}): ScenarioResult {
  return { id, title: `${id} scenario`, status, assertions: [], requests: 1, ...extra };
}

const allRunning = (): ScenarioResult[] => ALL_SCENARIOS.map((id) => scenario(id, 'pass'));

describe('the HTTP fact classifier', () => {
  it('reads each family from the status a row carries, never from its wording', () => {
    const facts = httpFacts([
      assertion('A-HTTP-STATUS', 'pass', 'critical', { httpStatus: 200 }),
      assertion('A-HTTP-STATUS', 'fail', 'critical', { httpStatus: 401 }),
      assertion('A-HTTP-STATUS', 'fail', 'critical', { httpStatus: 403 }),
      assertion('E-RATE-LIMIT-ERROR-CLASS', 'fail', 'warning', { httpStatus: 429 }),
      assertion('E-BAD-REQUEST-STATUS', 'fail', 'critical', { httpStatus: 503 }),
      assertion('B-EMPTY-STREAM', 'fail', 'critical', { httpStatus: 200 }),
      assertion('B-CONTENT-TYPE', 'fail', 'critical', { httpStatus: 200 }),
      assertion('A-JSON-ENVELOPE', 'fail', 'critical', { httpStatus: 404 }),
      assertion('A-HTTP-STATUS', 'fail', 'critical', { httpStatus: 302 }),
      assertion('A-TRANSPORT-NO-RECORD', 'fail', 'warning'),
      assertion('A-TRANSPORT-NO-RECORD', 'skip', 'warning', { skipKind: 'not-applicable' }),
    ]);
    expect(facts.map((fact) => fact.kind)).toEqual([
      'auth-rejected',
      'auth-rejected',
      'rate-limited',
      'server-error',
      'body-read-failure',
      'protocol-mismatch',
      'request-refused',
      'unexpected-status',
      'no-response',
    ]);
    expect(facts.every((fact) => fact.status !== undefined || fact.kind === 'no-response')).toBe(true);
  });

  it('does not read a status out of the text of a row that has none', () => {
    // The regression guard for P0-2.4: a row whose wording mentions 401 is not an
    // auth rejection. Before this fix the CLI's regular expression over `actual`
    // would have taken the pass, and the run would report a credential problem it
    // never observed.
    const rows = [assertion('A-HTTP-STATUS', 'fail', 'critical', { actual: 'HTTP 401 refused by the text of this row', evidence: 'HTTP 401' })];
    const facts = httpFacts(rows);
    expect(facts.map((fact) => fact.kind)).toEqual(['no-response']);
    const verdict = judge({ scenarios: allRunning(), assertions: [answered('A-HTTP-STATUS'), ...rows] });
    expect(verdict.reasons.join('\n')).not.toContain('credential');
    expect(verdict.reasons.join('\n')).toContain('no HTTP response arrived');
  });
});

describe('the headline follows the fact, not the id table', () => {
  it('T04: a 503 is an operational failure, not a dialect gap', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [...graded('critical'), assertion('E-BAD-REQUEST-STATUS', 'fail', 'critical', { httpStatus: 503, scenario: 'e' })],
    });
    expect(verdict.level).toBe('NOT-READY');
    const text = verdict.reasons.join('\n');
    expect(text).toContain('failed at the server level');
    expect(text).not.toContain('did not return a usable Responses response');
    expect(text).not.toContain('the request never completed at the transport level');
  });

  it('T06: a connection that never answered is a reachability fact, not a protocol one', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [assertion(transportFailureId('a'), 'fail', 'critical', { actual: 'transport: TypeError: fetch failed' })],
    });
    expect(verdict.level).toBe('NOT-READY');
    const text = verdict.reasons.join('\n');
    expect(text).toMatch(/no HTTP response (arrived for the request\(s\) that failed|was recorded in this run)/);
    expect(text).not.toContain('the Responses dialect is not fully met');
  });

  it('T07: a 2xx with the wrong content type is a protocol gap, not a reachability one', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [...graded('critical'), assertion('B-CONTENT-TYPE', 'fail', 'critical', { httpStatus: 200, scenario: 'b' })],
    });
    expect(verdict.level).toBe('NOT-READY');
    const text = verdict.reasons.join('\n');
    expect(text).toContain('the Responses dialect is not fully met');
    expect(text).not.toContain('no HTTP response arrived');
    expect(text).not.toContain('was not reached');
  });

  it('T14: a run that never received a response at all says exactly that', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [assertion(transportFailureId('a'), 'fail', 'critical')],
    });
    expect(verdict.level).toBe('NOT-READY');
    expect(verdict.reasons.join('\n')).toContain('no HTTP response was recorded in this run');
  });

  it('keeps a self-check failure blaming the checker rather than the endpoint', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [assertion('D-NO-FALSE-GLOBAL-FAILURE', 'fail', 'critical')],
    });
    expect(verdict.level).toBe('NOT-READY');
    const text = verdict.reasons.join('\n');
    expect(text).toContain('the checker itself reported a self-consistency failure');
    expect(text).not.toContain('was not reached');
  });
});

describe('P1-1: a critical check that could not be graded constrains the verdict', () => {
  it('T08: an unverified critical check caps the evidence ceiling even when a CLI session ran', () => {
    const rows = [
      ...graded('critical'),
      assertion('C-TERMINAL-STATE', 'skip', 'critical', { skipKind: 'unverified', scenario: 'c', actual: 'no terminal event was observed' }),
    ];
    const verdict = judge({ scenarios: allRunning(), assertions: rows, realCliTested: true });
    expect(verdict.scope).toBe('partial');
    expect(verdict.evidenceCeiling).toBe('RESPONSES-COMPATIBLE');
    expect(verdictRank(verdict.level)).toBeLessThan(verdictRank('CODEX-READY'));
    expect(verdict.criticalUnverified).toBe(1);
    expect(verdict.reasons.join('\n')).toContain('could not be');
  });

  it('does not turn a conditional check into a failure', () => {
    const rows = [
      ...graded('critical'),
      assertion('B-UNKNOWN-EVENT-TOLERATED', 'skip', 'critical', { skipKind: 'not-applicable', scenario: 'b' }),
    ];
    const verdict = judge({ scenarios: allRunning(), assertions: rows });
    expect(verdict.criticalFailures).toEqual([]);
    expect(verdict.criticalUnverified).toBe(0);
    expect(verdict.criticalNotApplicable).toBeGreaterThan(0);
  });
});

describe('P1-2: the per-id collapse is order independent', () => {
  it('T09: unverified wins over not-applicable whichever row came first', () => {
    const unverified = assertion('C-TERMINAL-STATE', 'skip', 'critical', { skipKind: 'unverified', scenario: 'c', actual: 'no terminal event was observed' });
    const notApplicable = assertion('C-TERMINAL-STATE', 'skip', 'critical', { skipKind: 'not-applicable', scenario: 'c', actual: 'the trace has no terminal event to grade' });
    const forward = judge({ scenarios: allRunning(), assertions: [...graded('critical'), unverified, notApplicable] });
    const backward = judge({ scenarios: allRunning(), assertions: [...graded('critical'), notApplicable, unverified] });
    expect(forward.criticalUnverified).toBe(1);
    expect(backward.criticalUnverified).toBe(1);
    expect(forward.criticalNotApplicable).toBe(backward.criticalNotApplicable);
    expect(forward.level).toBe(backward.level);
  });
});

describe('P1-3: a scenario that never ran is not a missing record', () => {
  it('T10: --only a reports b–e as not executed, not as unrecorded', () => {
    const aIds = (Object.keys(CHECK_REGISTRY) as CheckId[]).filter((id) => id.startsWith('A-') && id !== transportFailureId('a'));
    const verdict = judge({
      scenarios: [scenario('a', 'pass')],
      assertions: aIds.map((id) => answered(id)),
      only: ['a'],
    });
    expect(verdict.scope).toBe('restricted');
    // The ids that belong to scenarios b–e must not be reported as unrecorded here:
    // their scenarios never ran, which is a scope fact, not a missing record.
    const bToE = (Object.keys(CHECK_REGISTRY) as CheckId[]).filter((id) => id.slice(0, 1).toLowerCase() !== 'a');
    // The run's own scenario declares one id the assertion list does not carry
    // (scenario a's transport placeholder), so exactly one unrecorded id is honest
    // here — and it belongs to scenario a, never to b–e.
    expect(verdict.criticalUnrecorded).toBe(1);
    expect(verdict.unrecordedIds).toContain(transportFailureId('a'));
    expect(verdict.unrecordedIds.filter((id) => bToE.includes(id as CheckId))).toEqual([]);
    const text = verdict.reasons.join('\n');
    expect(text).toContain('belong to scenario(s) this run did not execute');
    expect(text).toContain('restricted to scenario(s) a');
  });
});

describe('P0-2 / P1: the remaining shapes', () => {
  it('T13: an exhausted budget is named as a budget, not as an endpoint fault', () => {
    const verdict = judge({ scenarios: allRunning(), assertions: graded('critical'), budgetExhausted: true });
    const text = verdict.reasons.join('\n');
    expect(text).toContain('request budget');
    expect(text).not.toContain('was not reached');
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
    expect(verdict.scope).toBe('partial');
  });

  it('T11: a failed streaming leg alone does not sink the run (P2-2)', () => {
    expect(CHECK_REGISTRY['D-STATEFUL-CONTINUE'].level).toBe('warning');
    expect(CHECK_REGISTRY['D-AT-LEAST-ONE-CONTINUATION'].level).toBe('critical');
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [...graded('critical'), assertion('D-STATEFUL-CONTINUE', 'fail', 'warning', { httpStatus: 400, scenario: 'd' })],
    });
    expect(verdict.criticalFailures).toEqual([]);
    expect(verdict.level).toBe('RESPONSES-COMPATIBLE');
  });

  it('T12: both continuation legs refused is the critical finding', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [
        ...graded('critical'),
        assertion('D-STATEFUL-CONTINUE', 'fail', 'warning', { httpStatus: 400, scenario: 'd' }),
        assertion('D-AT-LEAST-ONE-CONTINUATION', 'fail', 'critical', { scenario: 'd' }),
      ],
    });
    expect(verdict.criticalFailures).toContain('D-AT-LEAST-ONE-CONTINUATION');
    expect(verdict.level).toBe('NOT-READY');
  });
});
