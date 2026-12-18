/**
 * The verdict.
 *
 * This file produces the one sentence the whole tool exists for, so it is also
 * the file where over-claiming is easiest. Three invariants:
 *
 *  1. The verdict is computed from assertion results alone. No scenario may set
 *     it directly, so there is no path by which a hard-coded "looks fine" can
 *     leak in.
 *  2. The scope caveats travel inside the verdict that shipped, not next to it,
 *     so a summary quoting only the verdict cannot drop them.
 *  3. The ladder is four rungs and no rung may be skipped:
 *
 *       NOT-READY              a critical check failed. Either nothing usable
 *                              came back (a transport failure, a non-2xx, an
 *                              auth rejection) or the endpoint answered in a
 *                              dialect that is not the Responses one. The
 *                              ladder deliberately has no rung between those
 *                              two: a dialect that is half met is not a weaker
 *                              kind of working — a gateway that cannot hand
 *                              over a tool call breaks the workflow the Codex
 *                              CLI depends on.
 *       RESPONSES-COMPATIBLE   every critical check passed. A live Codex CLI
 *                              session has not been driven, so this is a claim
 *                              about the wire format and nothing more.
 *       CODEX-SMOKE-TESTED     a real Codex CLI session was driven against it
 *                              and completed. Only the CLI smoke test can set
 *                              this.
 *       CODEX-READY            a smoke-tested endpoint that also survived every
 *                              scenario. Requires CODEX-SMOKE-TESTED first.
 *
 * Because rung 2 requires realCliTested to be false and rungs 3-4 require it to
 * be true, a protocol-only run can never print CODEX-READY no matter how clean
 * the results are. That is the point: "this endpoint is Codex-ready" is a claim
 * only a CLI session can support.
 */

import type { AssertionResult, ScenarioResult, Status, Verdict, VerdictLevel } from './types.js';
import { CHECK_REGISTRY } from './validators/registry.js';

export interface VerdictInput {
  scenarios: ScenarioResult[];
  assertions: AssertionResult[];
/** Running against the bundled fake server rather than a real endpoint. */
  mock: boolean;
  /**
   * True when a real Codex CLI smoke test produced evidence for this run.
   * Nothing in this codebase sets it to true yet; the field exists so the
   * upper two rungs are unreachable until something actually does.
   */
  realCliTested?: boolean;
  /** Set when the request budget stopped the run before it finished. */
  budgetExhausted?: boolean;
}

export interface Coverage {
  total: number;
  passed: number;
  warned: number;
  failed: number;
  skipped: number;
  /** Of those, the ones that should have been graded and were not. */
  skippedUnverified: number;
}

/**
 * Failure ids that mean "the endpoint did not answer at all", as opposed to
 * "the endpoint answered in the wrong dialect".
 *
 * Both end at NOT-READY. These ids only decide *which* explanation the verdict
 * leads with, so that a transport problem is not reported as a protocol gap.
 */
const UNREACHABLE_IDS = new Set(['A-HTTP-STATUS', 'B-CONTENT-TYPE']);

/** Failure ids that mean this tool malfunctioned rather than the endpoint. */
const SELF_CHECK_IDS = new Set(['D-NO-FALSE-GLOBAL-FAILURE']);

/**
 * Rank used only to compare two verdicts. Ordered by "how much was actually
 * established", which is why a protocol-level incompleteness sits below a
 * positive protocol verdict.
 */
const LEVEL_RANK: Record<VerdictLevel, number> = {
  'NOT-READY': 0,
  'RESPONSES-COMPATIBLE': 1,
  'CODEX-SMOKE-TESTED': 2,
  'CODEX-READY': 3,
};

export function verdictRank(level: VerdictLevel): number {
  return LEVEL_RANK[level];
}

/**
 * Why the protocol-only ceiling sits where it does, as prose.
 *
 * Kept as a module constant rather than folded into `Verdict.reasons` because
 * it is a property of the tool, not of the run: putting it in `reasons` would
 * make every report look as though something about this particular endpoint
 * had hit a limit. The report layer renders it once, near the verdict.
 */
export const PROTOCOL_CEILING_NOTE =
  'This tool speaks the Responses API wire format over HTTP. It does not drive the Codex CLI, so it cannot prove that a CLI session completes. ' +
  'A clean run means the dialect held for these five scenarios. CODEX-SMOKE-TESTED and CODEX-READY are unreachable without a real CLI session, by design.';

export function computeVerdict(input: VerdictInput): Verdict {
  const { scenarios, assertions } = input;
  const realCliTested = input.realCliTested === true;

  /**
   * Critical checks that did not pass.
   *
   * A critical check recorded as `warn` counts here as well (BUGHUNT B1). The
   * collector refuses to record one (assert.ts), so this branch is defence in
   * depth for reports and baselines produced by an older build: the rungs above
   * RESPONSES-COMPATIBLE are claims about every critical check, and "observed
   * but not decision-relevant" is not a state a critical check can be in.
   */
  const failedCritical = assertions.filter((result) => result.level === 'critical' && (result.status === 'fail' || result.status === 'warn'));
  const failedWarnings = assertions.filter((result) => result.status === 'fail' && result.level === 'warning');
  const warnings = assertions.filter(
    (result) => (result.status === 'warn' && result.level === 'warning') || (result.status === 'fail' && result.level === 'warning'),
  );

  const executedScenarios = scenarios.filter((scenario) => scenario.status !== 'skipped');
  const skippedScenarios = scenarios.filter((scenario) => scenario.status === 'skipped');

  const unreachable = failedCritical.filter((result) => UNREACHABLE_IDS.has(result.id));
  const selfCheckFailures = failedCritical.filter((result) => SELF_CHECK_IDS.has(result.id));
  const transportFailure = failedCritical.some((result) => result.id.endsWith('-HTTP-STATUS') && /transport|no response/i.test(result.actual));
  const answeredSomewhere = assertions.some((result) => typeof result.httpStatus === 'number' && result.httpStatus >= 200);
  /**
   * Ids are the contract between the scenarios and the registry: a report is only
   * readable because every id in it can be looked up (docs/assertion-policy.md).
   * An id the registry does not declare means the run's own bookkeeping broke, so
   * the report describes that bug rather than the endpoint. It is withheld, not
   * published with a caveat — see the fail-closed branch below.
   */
  const unregisteredIds = [...new Set(assertions.map((result) => result.id).filter((id) => !(id in CHECK_REGISTRY)))].sort();

  /**
   * Skips that mean "this should have been measured and was not". A conditional
   * check whose condition never occurred is a design fact — a healthy run always
   * skips the failed/incomplete-terminal shapes — but a check the run was meant
   * to exercise and could not is a gap in what this run established, so it
   * blocks the top rung instead of passing quietly.
   */
  const unverifiedSkips = assertions.filter((result) => result.status === 'skip' && result.skipKind === 'unverified');

  const reasons: string[] = [];
  const incomplete = executedScenarios.length < scenarios.length || unregisteredIds.length > 0;
  let level: VerdictLevel;

  if (unregisteredIds.length > 0) {
    // Fail closed. This is the checker's inconsistency, never a protocol gap, so
    // it must not be printed as a fact about somebody else's endpoint.
    level = 'NOT-READY';
    reasons.push('the checker emitted assertion id(s) outside its own registry, so this report is inconsistent and cannot be published as a verdict about this endpoint:');
    reasons.push(...unregisteredIds.map((id) => `unregistered assertion id "${id}"`));
  } else if (selfCheckFailures.length > 0) {
    // Fail closed. A bug in this tool must never be printed as a verdict about
    // somebody else's endpoint.
    level = 'NOT-READY';
    reasons.push('the checker itself reported a self-consistency failure, so no verdict about this endpoint can be trusted:');
    reasons.push(...selfCheckFailures.map(describe));
  } else if (failedCritical.length > 0 || !answeredSomewhere || executedScenarios.length === 0) {
    // Any critical failure ends the run at NOT-READY, whether the endpoint
    // never answered or answered in something that is not the Responses
    // dialect. The headline below picks the honest explanation; the failures
    // themselves are always listed in full.
    level = 'NOT-READY';
    if (unreachable.length > 0) {
      reasons.push('the endpoint did not return a usable Responses response to the basic request:');
    } else if (transportFailure) {
      reasons.push('the request never completed at the transport level:');
    } else if (executedScenarios.length === 0) {
      reasons.push('no scenario executed, so nothing about this endpoint was established');
    } else if (!answeredSomewhere) {
      reasons.push('no scenario received a 2xx response, so the dialect could not be exercised at all');
    } else {
      reasons.push('the endpoint answered, but the Responses dialect is not fully met:');
    }
    reasons.push(...failedCritical.map(describe));
    if (failedWarnings.length > 0) reasons.push(`and ${failedWarnings.length} warning-level check(s) failed as well`);
    if (answeredSomewhere && failedCritical.length > 0) {
      reasons.push(
        'severity note: a critical check decides the verdict, so this run stops at NOT-READY — the failures above are protocol gaps rather than proof that every path is broken',
      );
    }
    if (executedScenarios.length < scenarios.length) {
      reasons.push(
        `only ${executedScenarios.length} of ${scenarios.length} scenario(s) executed, so this is a lower bound on what is wrong rather than a complete picture`,
      );
    }
  } else if (incomplete) {
    level = 'RESPONSES-COMPATIBLE';
    reasons.push(`the core protocol held for the ${executedScenarios.length} scenario(s) that ran, but ${scenarios.length - executedScenarios.length} did not run, so this verdict is not final`);
    for (const scenario of skippedScenarios) reasons.push(`scenario ${scenario.id} did not run: ${scenario.skippedReason ?? 'reason not recorded'}`);
  } else {
    // Protocol complete. The rung above requires a real CLI session *and* a run
    // that measured everything it set out to measure.
    level = realCliTested && unverifiedSkips.length === 0 ? 'CODEX-READY' : 'RESPONSES-COMPATIBLE';
    reasons.push('every scenario completed and no critical check failed');
    if (!realCliTested) {
      reasons.push('the protocol held in full, but no real Codex CLI session was driven, so the verdict stops one rung below CODEX-SMOKE-TESTED');
    } else if (unverifiedSkips.length > 0) {
      reasons.push(`a real Codex CLI session was driven, but ${unverifiedSkips.length} assertion(s) that should have been graded could not be, so the run stops at RESPONSES-COMPATIBLE:`);
      reasons.push(...unverifiedSkips.map((result) => `${result.id}: ${result.actual}`));
    } else {
      reasons.push('a real Codex CLI session was driven against this endpoint and completed');
      if (warnings.length > 0) reasons.push(`${warnings.length} warning(s) were raised and are listed below; none of them decide the verdict`);
    }
  }

  if (input.mock) {
    reasons.push('this run exercised the bundled fake server, so a positive verdict here means the checker and the fixture agree — it is not evidence about any real endpoint');
  }
  if (input.budgetExhausted) {
    reasons.push('the request budget was exhausted, so some scenarios or sub-runs never ran');
  }

  const coverage = computeCoverage(scenarios, assertions);
  if (coverage.skipped > 0) {
    const notApplicable = coverage.skipped - coverage.skippedUnverified;
    reasons.push(
      `${coverage.skipped} assertion(s) could not be evaluated in this run: ${notApplicable} conditional check(s) whose condition never occurred, ${coverage.skippedUnverified} that should have been graded but were not` +
        (coverage.skippedUnverified > 0 ? ' — the second group blocks CODEX-READY' : '') +
        '; each is marked with the reason it was skipped',
    );
  }
  const scenarioNote =
    unregisteredIds.length > 0
      ? 'the checker emitted assertion ids outside its own registry, so this report is withheld rather than reported as a floor'
      : incomplete
        ? `only ${executedScenarios.length} of ${scenarios.length} scenarios executed, so this verdict is a floor rather than a finding`
        : 'all five scenarios executed';
  reasons.push(scenarioNote);

  /**
   * The highest rung the wire-format checks can justify on their own: `NOT-READY`
   * when nothing usable came back, `RESPONSES-COMPATIBLE` otherwise. No amount
   * of HTTP-level evidence can establish that a Codex CLI session completes,
   * so the two upper rungs are out of reach here by construction.
   *
   * Reported separately from `level` so that a future run which does drive the
   * CLI can show a level above this ceiling without this field inflating along
   * with it. Invariant: rank(protocolCeiling) <= rank(level).
   */
  const protocolCeiling: VerdictLevel = level === 'NOT-READY' ? 'NOT-READY' : 'RESPONSES-COMPATIBLE';

  return {
    level,
    reasons,
    // Ids, not a count: the count is `criticalFailures.length`, and a consumer
    // that only wants to know *which* checks failed should not have to re-walk
    // the assertion list. The readable detail stays in the assertions.
    criticalFailures: failedCritical.map((result) => result.id),
    warnings: warnings.length,
    realCliTested,
    protocolCeiling,
    // `incomplete` and `scenarioNote` were already computed for the reasons list;
    // they are returned as fields as well so that a consumer does not have to
    // read the prose to learn that this verdict is a floor.
    incomplete,
    completenessNote: scenarioNote,
  };
}

export function computeCoverage(scenarios: ScenarioResult[], assertions: AssertionResult[]): Coverage {
  void scenarios;
  return {
    total: assertions.length,
    passed: assertions.filter((result) => result.status === 'pass').length,
    warned: assertions.filter((result) => result.status === 'warn').length,
    failed: assertions.filter((result) => result.status === 'fail').length,
    skipped: assertions.filter((result) => result.status === 'skip').length,
    skippedUnverified: assertions.filter((result) => result.status === 'skip' && result.skipKind === 'unverified').length,
  };
}

function describe(result: AssertionResult): string {
  const parts = [`${result.id} (${result.name}) ${statusWord(result.status)}: ${result.actual}`];
  if (result.evidence) parts.push(`[${result.evidence}]`);
  return parts.join(' ');
}

function statusWord(status: Status): string {
  switch (status) {
    case 'pass':
      return 'passed';
    case 'warn':
      return 'warned';
    case 'fail':
      return 'failed';
    case 'skip':
      return 'was skipped';
    default:
      return String(status);
  }
}

/**
 * How a protocol-only verdict and a smoke-tested verdict may be compared.
 *
 * The two rungs measure different things, so "the live run is weaker" is not
 * automatically a finding — it may simply be that the live rung requires more.
 */
export function compareVerdicts(a: Pick<Verdict, 'level' | 'realCliTested'>, b: Pick<Verdict, 'level' | 'realCliTested'>): { comparable: boolean; note: string } {
  if (a.realCliTested !== b.realCliTested) {
    return {
      comparable: false,
      note: `the two runs are on different rungs (realCliTested: ${a.realCliTested} vs ${b.realCliTested}), so their levels are not comparable`,
    };
  }
  if (verdictRank(a.level) === verdictRank(b.level)) {
    return { comparable: true, note: `both runs reached ${a.level}, which is the same rung` };
  }
  if (verdictRank(a.level) < verdictRank(b.level)) {
    return { comparable: true, note: `run A (${a.level}) is weaker than run B (${b.level}) at the same rung` };
  }
  return { comparable: true, note: `run A (${a.level}) is stronger than run B (${b.level}) at the same rung` };
}
