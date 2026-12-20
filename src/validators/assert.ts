import { CHECK_REGISTRY, type CheckId } from './registry.js';
import type { AssertionResult, HttpCapture, Level, SkipKind, Status } from '../types.js';

/**
 * The assertion collector: the only place where a scenario's observations become
 * assertion results.
 *
 * Every id is resolved against `CHECK_REGISTRY`, so an id a scenario invents
 * throws here instead of silently passing, and `audit()` reports both directions
 * of drift (used but unregistered, declared but unused).
 *
 * Collects assertion outcomes for one scenario and enforces the invariant that
 * every assertion id comes from the registry.
 */
export class AssertionCollector {
  private readonly results: AssertionResult[] = [];

  /**
   * `sink` is how one run keeps hold of the collectors it created.
   *
   * The budget path needs it: when a run runs out of requests the scenario is
   * still recorded, and everything it had already observed has to survive into
   * that record (P0-2) instead of being thrown away with the stack.
   */
  constructor(
    private readonly scenario: string,
    sink?: AssertionCollector[],
  ) {
    sink?.push(this);
  }

  private resolve(id: CheckId, status: Status, actual: string, evidence: string, override?: Partial<AssertionResult>): AssertionResult {
    const def = CHECK_REGISTRY[id];
    if (!def) {
      throw new Error(`unknown assertion id "${id}" used by scenario "${this.scenario}"`);
    }
    const level: Level = override?.level ?? def.level;
    const result: AssertionResult = {
      id,
      level,
      status,
      scenario: this.scenario as AssertionResult['scenario'],
      name: def.name,
      expected: override?.expected ?? def.expected,
      actual,
      evidence,
    };
    const fixId = override?.fixId ?? def.fixId;
    if (fixId) result.fixId = fixId;
    if (override?.skipKind) result.skipKind = override.skipKind;
    /*
     * P0-1.2 (root-cause order): a synthetic row is built by hand from a capture
     * that threw, and the status it carries is the one fact that says whether an
     * HTTP response arrived at all. Dropping it here sent every consumer back to
     * the wording of `actual` to guess the status, which is what P0-2.4 forbids.
     */
    if (override?.httpStatus !== undefined) result.httpStatus = override.httpStatus;
    /*
     * P0 (unified execution facts): how an exchange failed is a fact the runner
     * established, so it travels on the row exactly like the status does. Without
     * it every consumer was left to infer "nothing answered" from a missing
     * status, which conflated a timeout or a budget stop with an endpoint that
     * never spoke.
     */
    if (override?.failureKind !== undefined) result.failureKind = override.failureKind;
    /*
     * R1: the body facts travel as a pair, exactly like the status above. They
     * were the one override the collector accepted and then dropped on the
     * floor: scenario d's three-request legs pass both on the row they write
     * when a continuation request fails, and the row reached the JSON with
     * neither — so "the read died after 64 bytes" and "no body was read at all"
     * printed the same document, and the count survived only in the evidence
     * text. The pair is written only when the byte count is known (a row with no
     * capture answers neither question), and the flag is written as an explicit
     * `false` rather than omitted, so "read, and it finished" stays readable as
     * such instead of looking like a missing answer.
     */
    if (override?.responseBodyBytes !== undefined) {
      result.responseBodyBytes = override.responseBodyBytes;
      result.responseBodyIncomplete = override.responseBodyIncomplete === true;
    }
    return result;
  }

  pass(id: CheckId, actual: string, evidence = ''): void {
    this.results.push(this.resolve(id, 'pass', actual, evidence));
  }

  /**
   * Records a warning.
   *
   * A critical id may not be recorded as a warning. `warn` means "observed and
   * not decision-relevant", which is exactly what a critical check is not: the
   * verdict's top rungs are claims about every critical check, so a critical
   * result filed as a warning lets a run that never established the check read
   * as a clean pass. That was BUGHUNT B1.
   *
   * The call is therefore filed as an unverified skip instead of a warning —
   * the observation is still reported, and the id now blocks the top rung
   * rather than passing quietly. A scenario that observed a real deviation
   * should call `fail`; a scenario whose precondition legitimately never
   * occurred should call `skip` with `not-applicable`.
   */
  warn(id: CheckId, actual: string, evidence = ''): void {
    if (this.levelOf(id) === 'critical') {
      const note = `recorded as a warning, which a critical check may not be: ${actual}${evidence ? ` [${evidence}]` : ''}`;
      this.results.push(this.resolve(id, 'skip', 'not verified', note, { skipKind: 'unverified' }));
      return;
    }
    this.results.push(this.resolve(id, 'warn', actual, evidence));
  }

  private levelOf(id: CheckId): Level {
    const def = CHECK_REGISTRY[id];
    if (!def) {
      throw new Error(`unknown assertion id "${id}" used by scenario "${this.scenario}"`);
    }
    return def.level;
  }

  fail(id: CheckId, actual: string, evidence = '', override?: Partial<AssertionResult>): void {
    this.results.push(this.resolve(id, 'fail', actual, evidence, override));
  }

  /**
   * Records an assertion that produced no verdict.
   *
   * `kind` separates two situations that used to read identically: a check whose
   * precondition never occurred (`not-applicable`), and a check that should have
   * produced a verdict and could not (`unverified`). Only the second is a hole
   * in coverage — see `types.ts` for why the distinction exists.
   */
  skip(id: CheckId, reason: string, kind: SkipKind = 'not-applicable'): void {
    this.results.push(this.resolve(id, 'skip', kind === 'unverified' ? 'not verified' : 'not applicable', reason, { skipKind: kind }));
  }

  /** Conditional helper: expects a boolean, fails with the given evidence. */
  expect(id: CheckId, condition: boolean, passActual: string, failActual: string, evidence = ''): boolean {
    if (condition) {
      this.pass(id, passActual, evidence);
    } else {
      this.fail(id, failActual, evidence);
    }
    return condition;
  }

  get all(): AssertionResult[] {
    return [...this.results];
  }

  /**
   * Records the HTTP status of the exchange an assertion came from.
   *
   * The verdict needs this to answer "did anything answer at all?" from
   * evidence rather than by pattern-matching the human-readable `actual`
   * string of a handful of critical checks. Applied to every assertion a
   * scenario produced from that capture, so a partially-answering endpoint
   * cannot produce a NOT-READY verdict just because the failing check happens
   * to be one the string matcher does not know.
   */
  tagHttpStatus(from: number, status: number | null): void {
    if (status === null) return;
    for (let index = from; index < this.results.length; index++) {
      const result = this.results[index];
      if (result && result.httpStatus === undefined) result.httpStatus = status;
    }
  }

  /**
   * Records how far the response-body read got, and whether it finished (P1).
   *
   * The status variant above answers "what did the endpoint answer"; this one
   * answers "how much of it actually arrived". Applied to every row a scenario
   * produced from that exchange, so an interrupted read stays distinguishable
   * from a body that legally arrived empty — in the document itself, not only
   * in the wording of the evidence. Both fields are written together: the flag
   * is emitted as an explicit `false` on a complete body rather than left out,
   * and a row that had no capture answers neither question.
   */
  tagResponseBody(from: number, capture: HttpCapture): void {
    const summary = bodySummaryOf(capture);
    for (let index = from; index < this.results.length; index++) {
      const result = this.results[index];
      if (result === undefined || result.responseBodyBytes !== undefined) continue;
      result.responseBodyBytes = capture.responseBodyBytes;
      result.responseBodyIncomplete = capture.responseBodyIncomplete === true;
      /*
       * §2.5: the report carries one redacted line of the body by default. The line was
       * redacted and width-capped inside the runner as the body was read, so nothing reaches
       * a report that the redactor had not already seen — and a body with no readable line
       * contributes nothing rather than an empty claim.
       */
      if (summary !== undefined) result.responseBodySummary = summary;
    }
  }

  criticalFailures(): AssertionResult[] {
    return this.results.filter((r) => r.status === 'fail' && r.level === 'critical');
  }
}

/**
 * The redacted one-line body summary the runner kept for this capture, when it kept one.
 *
 * The line is already redacted and already width-capped in `src/runner.ts` (`bodySummaryLine`),
 * so this is a hand-off rather than a second transformation.
 */
function bodySummaryOf(capture: HttpCapture): string | undefined {
  return capture.bodySummary;
}

/** Test-suite helper: makes sure the registry and its users stay in sync. */export function checkRegistryIntegrity(usedIds: string[]): { unknown: string[]; unused: string[] } {
  const declared = new Set(Object.keys(CHECK_REGISTRY));
  const used = new Set(usedIds);
  const unknown = [...used].filter((id) => !declared.has(id));
  const unused = [...declared].filter((id) => !used.has(id));
  return { unknown, unused };
}
