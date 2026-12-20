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

import type {
  AssertionResult,
  CapabilityTier,
  EvidenceSource,
  ExecutionFailureKind,
  FailureLayer,
  ScenarioResult,
  Status,
  TierResult,
  Verdict,
  VerdictLevel,
  VerdictScope,
} from './types.js';
import { CHECK_REGISTRY, transportFailureId } from './validators/registry.js';

export interface VerdictInput {
  scenarios: ScenarioResult[];
  assertions: AssertionResult[];
  /** Running against the bundled fake server rather than a real endpoint. */
  mock: boolean;
  /**
   * True when a real Codex CLI smoke test produced evidence for this run. It is
   * set only when a session actually completed, so a protocol-only run never
   * reaches the upper two rungs; a `--mock` run is clamped below them as well.
   */
  realCliTested?: boolean;
  /** Set when the request budget stopped the run before it finished. */
  budgetExhausted?: boolean;
  /**
   * Scenario ids the run was restricted to (`--only`). A restricted run
   * measured part of the surface on purpose, so it must not read as a
   * complete pass.
   */
  only?: string[];
}

/**
 * The capability groups, in the order a Codex session needs them.
 *
 * Membership is by scenario, deliberately: the scenarios are what exercise a
 * capability end to end, and an id list would drift from them. `session`
 * additionally requires a real CLI session, because a continuation leg driven
 * by this tool is not the same claim as a Codex session that completes.
 */
const TIER_DEFINITIONS: { tier: CapabilityTier; name: string; scenarios: string[]; needsCli: boolean }[] = [
  { tier: 'basic', name: 'Basic', scenarios: ['a', 'b'], needsCli: false },
  { tier: 'tool', name: 'Tool', scenarios: ['c', 'd'], needsCli: false },
  { tier: 'session', name: 'Session', scenarios: ['d'], needsCli: true },
];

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
 * What the run established about HTTP, read from structured fields only (P0-2).
 *
 * Three separate decisions used to be guessed: "did anything answer at all?" by
 * an arithmetic over `httpStatus >= 200`, "was the endpoint unreachable?" by the
 * two assertion ids a transport failure happened to use, and "was the credential
 * refused?" by a regular expression over the human-readable `actual` text. All
 * three could be wrong together, because a synthesised row carried no status
 * unless the capture brought one — a gateway that answered 401 and then dropped
 * the connection looked exactly like a request that never arrived.
 *
 * A fact is now read from the status a row carries (P0-1 makes that reliable on
 * every path, including the synthetic ones) plus the row's own id family, and
 * the verdict's headline explanation is a switch over these facts rather than
 * over ids or wording. A row that failed with no status is a `no-response`: the
 * absence is itself the fact, and it is never filled in from text.
 */
export type HttpFactKind =
  | 'no-response'
  /** The run stopped before the request could be sent (P0). */
  | 'budget-stopped'
  /** The exchange ran out of time, on either deadline (P0). */
  | 'timeout'
  /** The connection failed below HTTP: reset, DNS, TLS (P0). */
  | 'transport'
  /** The response was larger than this run is allowed to read (P0). */
  | 'too-large'
  /** A redirect hop was followed but the chain could not finish (P0). */
  | 'redirect'
  /** A redirect hop was refused by the URL policy (P0). */
  | 'unsupported'
  | 'auth-rejected'
  | 'rate-limited'
  | 'server-error'
  | 'body-read-failure'
  | 'protocol-mismatch'
  | 'request-refused'
  | 'unexpected-status';

export interface HttpFact {
  kind: HttpFactKind;
  /** The status the row carried; absent when no HTTP response arrived at all. */
  status?: number;
  /** The row the fact was read from. */
  id: string;
}

/** Row ids whose failure, under a 2xx status, means the body could not be read. */
const BODY_READ_IDS = new Set(['B-EMPTY-STREAM', 'B-DELTA-ASSEMBLY', 'B-TRUNCATED-STREAM', 'B-MULTI-BYTE-UTF8']);

/**
 * The runner's failure kinds, as verdict facts (P0).
 *
 * One-to-one by design: the runner decides how an exchange failed, and the
 * verdict names that decision. Nothing here is inferred, and nothing is folded
 * together — "we never asked", "we asked and it never answered" and "the
 * connection dropped mid-answer" are three different statements about an
 * endpoint, and a report that prints one of them for all three is wrong twice.
 */
const FAILURE_KIND_FACTS: Record<ExecutionFailureKind, HttpFactKind> = {
  budget: 'budget-stopped',
  timeout: 'timeout',
  transport: 'transport',
  'too-large': 'too-large',
  redirect: 'redirect',
  unsupported: 'unsupported',
};

export function httpFacts(assertions: AssertionResult[]): HttpFact[] {
  const facts: HttpFact[] = [];
  for (const result of assertions) {
    // Only failing rows describe a failure. A row that passed says the exchange
    // worked, whatever status it carried.
    if (result.status !== 'fail') continue;
    if (result.failureKind !== undefined) {
      // The runner established why this exchange failed; that is a fact, and it
      // is never re-derived from the wording of `actual` (P0).
      const fact: HttpFact = { kind: FAILURE_KIND_FACTS[result.failureKind], id: result.id };
      if (typeof result.httpStatus === 'number') fact.status = result.httpStatus;
      facts.push(fact);
      continue;
    }
    const status = result.httpStatus;
    if (typeof status !== 'number') {
      // No status and no stated failure kind: nothing answered for that
      // exchange, and the absence is the fact.
      facts.push({ kind: 'no-response', id: result.id });
      continue;
    }
    if (status === 401 || status === 403) facts.push({ kind: 'auth-rejected', status, id: result.id });
    else if (status === 429) facts.push({ kind: 'rate-limited', status, id: result.id });
    else if (status >= 500) facts.push({ kind: 'server-error', status, id: result.id });
    else if (status >= 200 && status < 300) {
      facts.push({ kind: BODY_READ_IDS.has(result.id) ? 'body-read-failure' : 'protocol-mismatch', status, id: result.id });
    } else if (status >= 400) facts.push({ kind: 'request-refused', status, id: result.id });
    else facts.push({ kind: 'unexpected-status', status, id: result.id });
  }
  return facts;
}

/**
 * The fact kinds that describe a run which never reached a graded response (0.2).
 *
 * `transport` never completed a connection, `timeout` completed one and got no
 * answer inside the deadline, `no-response` has no status and no stated failure
 * kind — three different sentences, all of them about a layer below HTTP. They
 * are grouped because their *advice* is the same kind of advice: an address, a
 * port, a proxy, a certificate, a deadline. Nothing here justifies a routing,
 * payload or stream recommendation, and that is the rule `failureLayer` and the
 * connection-layer advice in `fixes.ts` are built on.
 */
export const CONNECTION_FACT_KINDS: ReadonlySet<HttpFactKind> = new Set<HttpFactKind>([
  'transport',
  'timeout',
  'no-response',
]);

/**
 * Which layer blocked the run, read from the facts (0.2).
 *
 * `connection` means every recorded failure happened below HTTP, so the report
 * must speak about reachability and deadlines rather than about routes or
 * payloads. A run with a mixed record reached HTTP somewhere, so it is graded
 * `protocol`: the protocol findings are the ones a reader can act on, and hiding
 * them because one exchange never connected would be the worse mistake. No
 * failure at all is `none`, not `connection` — an offline pass is not a network
 * finding.
 */
export function failureLayer(facts: HttpFact[]): FailureLayer {
  if (facts.length === 0) return 'none';
  return facts.every((fact) => CONNECTION_FACT_KINDS.has(fact.kind)) ? 'connection' : 'protocol';
}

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

/**
 * Light the three capability groups from the assertions that carry them.
 *
 * A group is `verified` only when every critical check that applies to it
 * passed; `unverified` when the run was meant to grade one and could not, or
 * when one of its scenarios never ran; `failed` when a critical check failed.
 * A critical check skipped because its condition never occurred — the
 * negative-shape checks on a healthy endpoint — does not unlight a group: it is
 * counted in `notApplicableCritical` and named in the note, because a check that
 * had no occasion to run is a design fact rather than a hole in the evidence.
 */
export function computeTiers(
  scenarios: ScenarioResult[],
  assertions: AssertionResult[],
  realCliTested: boolean,
  source: EvidenceSource,
): TierResult[] {
  return TIER_DEFINITIONS.map((definition) => {
    const mine = assertions.filter((result) => definition.scenarios.includes(result.scenario));
    const critical = mine.filter((result) => result.level === 'critical');
    const failed = critical.filter((result) => result.status === 'fail' || result.status === 'warn');
    const ungraded = critical.filter((result) => result.status === 'skip' && result.skipKind === 'unverified');
    const notApplicable = critical.filter((result) => result.status === 'skip' && result.skipKind !== 'unverified');
    /**
     * Scenarios of this group that did not contribute evidence: skipped, or
     * absent from the run entirely (a `--only` run leaves them out). Either way
     * a group cannot be called verified, which is exactly the "a restricted run
     * is not a complete pass" rule.
     */
    const notRun = definition.scenarios.filter((id) => {
      const found = scenarios.find((scenario) => scenario.id === id);
      return found === undefined || found.status === 'skipped';
    });

    let status: TierResult['status'];
    const blockingIds: string[] = [];
    const notes: string[] = [];

    if (failed.length > 0) {
      status = 'failed';
      blockingIds.push(...failed.map((result) => result.id));
      notes.push(`a critical check failed: ${failed.map((result) => result.id).join(', ')}`);
    } else if (ungraded.length > 0) {
      status = 'unverified';
      blockingIds.push(...ungraded.map((result) => result.id));
      notes.push(`the run could not grade ${ungraded.length} critical check(s): ${ungraded.map((result) => result.id).join(', ')}`);
    } else if (definition.needsCli && !realCliTested) {
      status = 'unverified';
      notes.push('no real Codex CLI session was driven, so this group rests on wire-format evidence alone');
    } else if (notRun.length > 0) {
      status = 'unverified';
      notes.push(
        ...notRun.map((id) => {
          const scenario = scenarios.find((candidate) => candidate.id === id);
          return scenario === undefined
            ? `scenario ${id} did not run (not part of this run)`
            : `scenario ${id} did not run: ${scenario.skippedReason ?? 'reason not recorded'}`;
        }),
      );
    } else {
      status = 'verified';
    }

    if (status === 'verified' && notApplicable.length > 0) {
      notes.push(`${notApplicable.length} conditional critical check(s) had no occasion to run`);
    }
    if (source === 'mock') {
      notes.push(
        'the evidence came from the bundled fake endpoint: this group shows the checker and its fixture agree, which is not evidence about a real gateway',
      );
    }

    return {
      tier: definition.tier,
      name: definition.name,
      status,
      scenarios: [...definition.scenarios],
      evidence: source,
      note: notes.join('; '),
      blockingIds,
      notApplicableCritical: notApplicable.length,
    };
  });
}

/**
 * Worst status seen for each assertion id.
 *
 * One id legitimately appears more than once in a run — `D-HTTP-STATUS` is
 * recorded per continuation leg, `D-TERMINAL-STATE` per leg, the capability
 * checks once per trace — and a consumer keyed by id (a CI gate, a baseline
 * diff) could read a `pass` row and miss the `warn` row next to it (BUGHUNT B6).
 * Counting is therefore done over ids with the worst status winning; the rows
 * themselves stay in the report, and the difference is published as
 * `duplicateIdRows` so the collapse is visible rather than silent.
 */
const STATUS_SEVERITY: Record<AssertionResult['status'], number> = { pass: 0, skip: 1, warn: 2, fail: 3 };

/** Between two skip rows, "this should have been graded" outranks "it did not apply". */
const SKIP_KIND_SEVERITY: Record<string, number> = { 'not-applicable': 0, unverified: 1 };

/**
 * Is the candidate row the one a consumer keyed by id should see?
 *
 * P1-2 (root-cause order): the worst status wins, but two rows of the same status
 * can still disagree — one id can be skipped `unverified` in one place and
 * `not-applicable` in another, and which of the two survived used to depend on
 * the order the scenario happened to write them in. The collapse is therefore
 * order-independent: severity first, and between two skips the unverified row
 * wins, because a hole in the evidence must not be hidden by a row that says the
 * check had no occasion to run.
 */
function outranks(candidate: AssertionResult, current: AssertionResult): boolean {
  const severity = STATUS_SEVERITY[candidate.status] - STATUS_SEVERITY[current.status];
  if (severity !== 0) return severity > 0;
  if (candidate.status === 'skip') {
    return (SKIP_KIND_SEVERITY[candidate.skipKind ?? ''] ?? 0) > (SKIP_KIND_SEVERITY[current.skipKind ?? ''] ?? 0);
  }
  return false;
}

function worstStatusPerId(assertions: AssertionResult[]): AssertionResult[] {
  const byId = new Map<string, AssertionResult>();
  for (const result of assertions) {
    const current = byId.get(result.id);
    if (current === undefined || outranks(result, current)) {
      byId.set(result.id, result);
    }
  }
  return [...byId.values()];
}

export function computeVerdict(input: VerdictInput): Verdict {
  const { scenarios, assertions } = input;
  const realCliTested = input.realCliTested === true;
  const collapsed = worstStatusPerId(assertions);

  /**
   * Critical checks that did not pass.
   *
   * A critical check recorded as `warn` counts here as well (BUGHUNT B1). The
   * collector refuses to record one (assert.ts), so this branch is defence in
   * depth for reports and baselines produced by an older build: the rungs above
   * RESPONSES-COMPATIBLE are claims about every critical check, and "observed
   * but not decision-relevant" is not a state a critical check can be in.
   */
  const failedCritical = collapsed.filter((result) => result.level === 'critical' && (result.status === 'fail' || result.status === 'warn'));
  const failedWarnings = collapsed.filter((result) => result.status === 'fail' && result.level === 'warning');
  const warnings = collapsed.filter(
    (result) => (result.status === 'warn' && result.level === 'warning') || (result.status === 'fail' && result.level === 'warning'),
  );

  const executedScenarios = scenarios.filter((scenario) => scenario.status !== 'skipped');
  const skippedScenarios = scenarios.filter((scenario) => scenario.status === 'skipped');

  const facts = httpFacts(assertions);
  const noResponseFacts = facts.filter((fact) => fact.kind === 'no-response');
  const authFacts = facts.filter((fact) => fact.kind === 'auth-rejected');
  const rateLimitFacts = facts.filter((fact) => fact.kind === 'rate-limited');
  const serverErrorFacts = facts.filter((fact) => fact.kind === 'server-error');
  const readFailureFacts = facts.filter((fact) => fact.kind === 'body-read-failure');
  const protocolFacts = facts.filter((fact) => fact.kind === 'protocol-mismatch');
  /**
   * Failures that never reached a graded response (P0).
   *
   * These used to be one bucket — "no response" — which asserted more than the
   * run had established: a budget stop never asked, a timeout asked and got no
   * answer in time, a transport reset got part of an answer, and a refused
   * redirect never went where it was pointed. Each is its own fact now, and the
   * headline names the one that happened.
   */
  const budgetFacts = facts.filter((fact) => fact.kind === 'budget-stopped');
  const tooLargeFacts = facts.filter((fact) => fact.kind === 'too-large');
  const unreachedFacts = facts.filter(
    (fact) => fact.kind === 'timeout' || fact.kind === 'transport' || fact.kind === 'redirect' || fact.kind === 'unsupported',
  );
  /**
   * Scenarios that ran and failed as a whole (P0).
   *
   * `ScenarioResult.status` carried a fact the verdict never read: it was
   * consumed only as "not skipped", so a scenario that failed without writing a
   * critical row — the transport catch, a run stopped short — arrived here as
   * silence. It now grades like the failure it is.
   */
  const failedScenarios = scenarios.filter((scenario) => scenario.status === 'fail');
  const selfCheckFailures = failedCritical.filter((result) => SELF_CHECK_IDS.has(result.id));
  /**
   * "Did any HTTP response arrive at all?" is answered from the record: a row
   * carries a status because a response carried one (P0-1). It is deliberately
   * *not* `httpStatus >= 200` — that arithmetic read a synthesised row's missing
   * status as "nothing answered", which is the one thing it cannot establish.
   */
  const answeredSomewhere = assertions.some((result) => typeof result.httpStatus === 'number');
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
  const unverifiedSkips = collapsed.filter((result) => result.status === 'skip' && result.skipKind === 'unverified');

  /** Rows that shared an id with another row and were collapsed away by the worst-status rule. */
  const duplicateIdRows = assertions.length - collapsed.length;

  /**
   * Critical checks the run was meant to grade and could not, counted over ids
   * rather than rows so that the number matches `criticalUnverified`. BUGHUNT B2:
   * eleven of thirty-two critical checks never passed in one audited run while
   * `criticalFailures` stayed empty, so the count has to be in the verdict, not
   * buried in the skip reasons.
   */
  const criticalUnverified = unverifiedSkips.filter((result) => result.level === 'critical').length;

  /**
   * Critical checks this run never exercised because they did not apply here
   * (a continuation leg the endpoint cannot build, for example). They are not
   * failures and they do not block the rung — but "not applicable here" is not
   * "verified here" either, so BUGHUNT B2 wants the number stated beside the
   * unverified one instead of left for the reader to add up from skip reasons.
   */
  const criticalNotApplicable = collapsed.filter(
    (result) => result.status === 'skip' && result.skipKind !== 'unverified' && result.level === 'critical',
  ).length;

  /**
   * Declared ids that produced no row at all (BUGHUNT R2).
   *
   * `criticalUnverified` and `criticalNotApplicable` both count *rows* the run
   * managed to write. A check that never ran writes nothing, so it was invisible
   * in both: one audited run reported `incomplete: false` and a clean grounds
   * list while a declared critical check had no record anywhere. The registry is
   * the source of truth, so what it declares is compared against what the run
   * recorded, and the ids are named rather than merely counted.
   *
   * A declared id may be conditional, and then its absence is a fact about the
   * declaration rather than a gap: scenario `e`'s generic transport id is emitted
   * only when no response arrives at all, while `e` grades the concrete statuses
   * it needs by itself (see TRANSPORT_FAILURE_IDS in the registry). That is the
   * only exemption, it is read from the declaration, and the rest of the declared
   * ids are expected to appear.
   */
  const recordedIds = new Set(collapsed.map((result) => result.id));
  /**
   * Which scenarios this invocation actually executed (P1-3).
   *
   * A registry id belongs to one scenario, and every id is prefixed with its
   * scenario's letter, so the comparison is a property of the declaration rather
   * than of the run. Before P1-3, `--only a` reported the ids of b–e as "produced
   * no record at all", which read as a hole in the checker when it was simply a
   * run that never asked those questions. The two are now separated:
   *
   *   - `unrecorded*` — declared, expected of a scenario that ran, and missing.
   *   - `notRun*`     — declared for a scenario this invocation did not execute.
   */
  const ranScenarios = new Set<string>(scenarios.map((scenario) => scenario.id));
  const scenarioOfId = (id: string): string => id.slice(0, 1).toLowerCase();
  const conditionallyAbsent = (id: string): boolean => id === transportFailureId('e');
  const unrecordedEntries = Object.entries(CHECK_REGISTRY).filter(
    ([id]) => !recordedIds.has(id) && !conditionallyAbsent(id) && ranScenarios.has(scenarioOfId(id)),
  );
  const notRunEntries = Object.entries(CHECK_REGISTRY).filter(
    ([id]) => !recordedIds.has(id) && !conditionallyAbsent(id) && !ranScenarios.has(scenarioOfId(id)),
  );
  const unrecordedIds = unrecordedEntries.map(([id]) => id);
  const criticalUnrecorded = unrecordedEntries.filter(([, entry]) => entry.level === 'critical').length;
  const notRunIds = notRunEntries.map(([id]) => id);
  const criticalNotRun = notRunEntries.filter(([, entry]) => entry.level === 'critical').length;

  /** `--only` measured part of the surface on purpose; it is not a complete pass. */
  const restrictedTo = (input.only?.length ?? 0) > 0;

  /**
   * The evidence ceiling: the highest rung the evidence *in this run* can
   * justify, whatever the assertion rows look like (0.1.6, four-way audit).
   *
   * A ladder position is a claim, and a claim needs evidence of the right kind:
   *
   *   - a withheld report (the checker's own inconsistency) supports nothing;
   *   - the bundled fake server supports no CLI rung at all: a session driven
   *     against the fixture shows the fixture, not a gateway;
   *   - a restricted (`--only`) or otherwise partial run measured part of the
   *     surface, so the whole-surface rungs are out of reach;
   *   - a declared critical check that produced no record (R2) means the run
   *     never established what the upper rungs assert, so they are capped even
   *     when every recorded assertion passed.
   *
   * `level` is clamped to this ceiling after the ladder runs, and the clamp
   * always pushes a reason, so a summary cannot quote the lower rung without the
   * sentence that explains it.
   */
  const withheld = unregisteredIds.length > 0;
  const budgetStopped = input.budgetExhausted === true;
  const scope: VerdictScope = withheld
    ? 'withheld'
    : restrictedTo
      ? 'restricted'
      : executedScenarios.length < scenarios.length || budgetStopped || criticalUnrecorded > 0 || criticalUnverified > 0 || failedScenarios.length > 0
        ? 'partial'
        : 'complete';
  const evidenceCeiling: VerdictLevel = withheld
    ? 'NOT-READY'
    : input.mock || scope !== 'complete'
      ? 'RESPONSES-COMPATIBLE'
      : realCliTested
        ? 'CODEX-READY'
        : 'RESPONSES-COMPATIBLE';

  const reasons: string[] = [];
  /*
   * P1-1 (root-cause order): a critical check that should have been graded and
   * was not is a hole in the evidence, so it constrains the *level* and the
   * *scope* rather than only being mentioned in a reason line. A run in that
   * shape is `partial`: RESPONSES-COMPATIBLE may still be honest (the protocol
   * did hold for what ran), but "complete" and any rung above it are not.
   */
  const incomplete =
    executedScenarios.length < scenarios.length ||
    unregisteredIds.length > 0 ||
    restrictedTo ||
    criticalUnrecorded > 0 ||
    criticalUnverified > 0 ||
    /*
     * P0: two facts were missing from this sum. `budgetStopped` was already in
     * `scope` but not here, so a stopped run could print scope=partial with
     * incomplete=false in the same document — a contradiction a reader has to
     * resolve by trusting one half of the sentence. A scenario that failed as a
     * whole belongs here for the same reason: the run did not establish what it
     * set out to establish.
     */
    budgetStopped ||
    failedScenarios.length > 0;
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
    /*
     * P0-2: which kind of failure this is decides the headline, and the kind is
     * read from structured facts rather than from an id table or the wording of
     * `actual`. The order matters — an auth rejection is a configuration fact, a
     * 5xx is an operational one, and a missing response is a reachability one —
     * and none of them may be reported as a protocol gap.
     */
    if (authFacts.length > 0) {
      reasons.push('the endpoint refused the credential, so nothing in this run is a statement about the Responses dialect:');
    } else if (rateLimitFacts.length > 0) {
      reasons.push('the endpoint rate-limited this run, so the dialect was not exercised:');
    } else if (serverErrorFacts.length > 0) {
      reasons.push('the endpoint (or the upstream behind it) failed at the server level, which establishes nothing about the dialect:');
    } else if (budgetFacts.length > 0) {
      // The run stopped itself. Saying "the endpoint was not reached" about a
      // request that was never sent blamed the wrong side of the wire (P0).
      reasons.push('the request budget stopped this run before the failing request was sent, so this is a statement about the run rather than about the endpoint:');
    } else if (tooLargeFacts.length > 0) {
      reasons.push('the endpoint answered with more bytes than this run was allowed to read, so the dialect could not be graded:');
    } else if (unreachedFacts.length > 0) {
      // Ahead of the "no response at all" branch on purpose: these exchanges were
      // attempted and ended below the graded response — a stall, a reset, a
      // refused redirect — and each of them is a different thing to fix. The
      // generic sentence would erase that (P0).
      reasons.push('the connection did not produce a graded response for the request(s) that failed, so the dialect was not exercised:');
      reasons.push(
        ...unreachedFacts.map((fact) => `${fact.id}: ${fact.kind}${typeof fact.status === 'number' ? ` (HTTP ${fact.status})` : ''}`),
      );
    } else if (!answeredSomewhere && executedScenarios.length > 0) {
      // Nothing in the run recorded a status at all: the honest statement is about
      // the record itself, and it comes before the per-row facts, which describe a
      // run where something did answer.
      reasons.push('no HTTP response was recorded in this run, so the dialect could not be exercised at all');
    } else if (readFailureFacts.length > 0 && protocolFacts.length === 0) {
      reasons.push('the endpoint answered with content this run could not read to the end, so the dialect could not be graded:');
    } else if (noResponseFacts.length > 0) {
      reasons.push('no HTTP response arrived for the request(s) that failed, so the endpoint was not reached:');
    } else if (facts.some((fact) => fact.kind === 'request-refused') && protocolFacts.length === 0) {
      // A 4xx that is neither auth nor a rate limit is a refusal of the request
      // itself: the endpoint was reached and declined it, which is a fact about the
      // request this run sent rather than about the dialect it serves.
      reasons.push('the endpoint answered the request with a refusal, so the dialect was never exercised:');
    } else if (executedScenarios.length === 0) {
      reasons.push('no scenario executed, so nothing about this endpoint was established');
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
    /*
     * Partial coverage, and the reason differs: scenarios that never ran, a run
     * restricted on purpose, or a run that recorded every scenario but left a
     * declared critical check without any record. Each of those has to be named
     * here rather than folded into one sentence that reads as "the run was
     * shortened" when the scenarios in fact all ran.
     */
    if (restrictedTo) {
      // First, because a restriction is the *reason* the rest of the surface is
      // missing: `--only a` leaves b–e unrun by design, not by accident.
      reasons.push(
        `the core protocol held for the scenario(s) this run was restricted to (${(input.only ?? []).join(', ')}), so it covers part of the surface and is not a complete pass`,
      );
    } else if (executedScenarios.length < scenarios.length) {
      reasons.push(
        `the core protocol held for the ${executedScenarios.length} scenario(s) that ran, but ${scenarios.length - executedScenarios.length} did not run, so this verdict is not final`,
      );
      for (const scenario of skippedScenarios) reasons.push(`scenario ${scenario.id} did not run: ${scenario.skippedReason ?? 'reason not recorded'}`);
    } else {
      reasons.push('the core protocol held for every scenario this run executed, but the run does not cover the whole surface, so this verdict is not final');
    }
    if (budgetStopped) {
      // Named in the partial branch because scope and incomplete both depend on
      // it: the run stopped itself, and a summary that quotes the rung without
      // this sentence would read as a full run (P0).
      reasons.push('the request budget was exhausted before the run finished, so the surface was not covered in full');
    }
    if (failedScenarios.length > 0) {
      reasons.push(`${failedScenarios.length} scenario(s) failed as a whole, so this verdict is not final:`);
      reasons.push(
        ...failedScenarios.map((scenario) => `scenario ${scenario.id}: ${scenario.skippedReason ?? 'the scenario reported a failure'}`),
      );
    }
    if (criticalUnverified > 0) {
      // The checks the run was meant to grade and could not: a hole in the
      // evidence, listed by id so a reader does not have to hunt through the rows.
      reasons.push(`${criticalUnverified} critical check(s) that should have been graded could not be, so this verdict does not cover them:`);
      reasons.push(...unverifiedSkips.filter((result) => result.level === 'critical').map((result) => `${result.id}: ${result.actual}`));
    }
    if (criticalUnrecorded > 0) {
      // Declared, critical, and never written down: nothing in this run says
      // whether they hold, so the ids are named (0.1.6, four-way audit).
      reasons.push(`${criticalUnrecorded} critical check(s) the registry declares produced no record at all in this run, so nothing here says whether they hold:`);
      reasons.push(...unrecordedEntries.filter(([, entry]) => entry.level === 'critical').map(([id]) => id));
    }
    if (criticalNotRun > 0) {
      // P1-3: declared for a scenario this invocation never executed. That is a
      // property of the run's scope, not a missing record, and the two must not
      // read as the same thing.
      reasons.push(`${criticalNotRun} critical check(s) belong to scenario(s) this run did not execute, so nothing here says whether they hold:`);
      reasons.push(...notRunEntries.filter(([, entry]) => entry.level === 'critical').map(([id]) => id));
    }
  } else {
    // Protocol complete. The rung above requires a real CLI session *and* a run
    // that measured everything it set out to measure.
    level = realCliTested && unverifiedSkips.length === 0 ? 'CODEX-READY' : 'RESPONSES-COMPATIBLE';
    reasons.push('every scenario completed and no critical check failed');
    if (!realCliTested) {
      reasons.push('the protocol held in full, but no real Codex CLI session was driven, so the verdict stops one rung below CODEX-SMOKE-TESTED');
      if (criticalUnverified > 0) {
        reasons.push(
          `the run also could not grade ${criticalUnverified} critical check(s) it was meant to grade, so this verdict does not cover them:`,
        );
        reasons.push(...unverifiedSkips.filter((result) => result.level === 'critical').map((result) => `${result.id}: ${result.actual}`));
      }
    } else if (unverifiedSkips.length > 0) {
      reasons.push(`a real Codex CLI session was driven, but ${unverifiedSkips.length} assertion(s) that should have been graded could not be, so the run stops at RESPONSES-COMPATIBLE:`);
      reasons.push(...unverifiedSkips.map((result) => `${result.id}: ${result.actual}`));
    } else {
      reasons.push('a real Codex CLI session was driven against this endpoint and completed');
      if (warnings.length > 0) reasons.push(`${warnings.length} warning(s) were raised and are listed below; none of them decide the verdict`);
    }
  }

  /*
   * The clamp. Everything above decided what the assertion rows support; this
   * decides what the evidence supports, and the lower of the two is what gets
   * published. It only ever lowers the level, and it always says why.
   */
  if (verdictRank(level) > verdictRank(evidenceCeiling)) {
    const because: string[] = [];
    if (input.mock) {
      because.push('the evidence came from the bundled fake server, which can only show that the checker and its fixture agree');
    }
    if (restrictedTo) {
      because.push(
        `the run was restricted to scenario(s) ${(input.only ?? []).join(', ')}, so it does not cover the surface the upper rungs speak about`,
      );
    }
    if (executedScenarios.length < scenarios.length) {
      because.push(`only ${executedScenarios.length} of ${scenarios.length} scenario(s) executed`);
    }
    if (budgetStopped) because.push('the request budget ran out before every scenario finished');
    if (criticalUnrecorded > 0) {
      because.push(
        `${criticalUnrecorded} critical check(s) the registry declares produced no record at all, so the claim the upper rungs make was never established`,
      );
    }
    if (criticalUnverified > 0) {
      // P1-1: a critical check the run was meant to grade and skipped is a hole in
      // the evidence, so it caps the rung the evidence can justify — not only the
      // rung the assertion rows reached.
      because.push(
        `${criticalUnverified} critical check(s) this run was meant to grade were skipped as unverified, so the claim the upper rungs make was never established`,
      );
    }
    reasons.push(`the verdict is capped at ${evidenceCeiling}: ${because.join('; ')}`);
    level = evidenceCeiling;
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
    (unregisteredIds.length > 0
      ? 'the checker emitted assertion ids outside its own registry, so this report is withheld rather than reported as a floor'
      : restrictedTo
        ? `the run was restricted to scenario(s) ${(input.only ?? []).join(', ')}, so it measured part of the surface on purpose and is not a complete pass`
        : executedScenarios.length < scenarios.length
          ? `only ${executedScenarios.length} of ${scenarios.length} scenarios executed, so this verdict is a floor rather than a finding`
          : 'all five scenarios executed') +
    (unrecordedIds.length > 0
      ? `, and ${unrecordedIds.length} declared check(s) — ${criticalUnrecorded} of them critical — produced no record at all in this run, so nothing here says whether they hold`
      : '') +
    (notRunIds.length > 0
      ? `, and ${notRunIds.length} declared check(s) belong to scenario(s) this run did not execute (${criticalNotRun} of them critical), which is a property of the run's scope rather than a missing record`
      : '');
  reasons.push(scenarioNote);

  if (criticalNotApplicable > 0) {
    reasons.push(
      `${criticalNotApplicable} critical check(s) did not apply to this run, so they are unverified here rather than satisfied — read them as gaps in what was established, not as agreements`,
    );
  }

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
  const source: EvidenceSource = input.mock ? 'mock' : 'live';
  /**
   * A CLI session recorded against the bundled fixture is not evidence about a
   * real gateway, so the CLI claim is withheld in a mock run. (`check` refuses
   * `--mock` together with `--codex-smoke` outright; this is defence in depth
   * for reports and baselines produced elsewhere.)
   */
  const cliClaimAllowed = realCliTested && !input.mock;
  const cliLevel: VerdictLevel | null = cliClaimAllowed
    ? level === 'CODEX-READY'
      ? 'CODEX-READY'
      : 'CODEX-SMOKE-TESTED'
    : null;
  if (realCliTested && !cliClaimAllowed) {
    reasons.push(
      'a CLI session was recorded, but this run drove it against the bundled fake server, so the CLI claim is withheld rather than published',
    );
  }

  return {
    level,
    finalState: 'adjudicated',
    refusal: null,
    reasons,
    scope,
    evidenceCeiling,
    // Read from the facts, not from the level: NOT-READY is reached by a refused
    // credential and by a wrong address alike, and those two need different
    // advice (0.2).
    failureLayer: failureLayer(facts),
    // Ids, not a count: the count is `criticalFailures.length`, and a consumer
    // that only wants to know *which* checks failed should not have to re-walk
    // the assertion list. The readable detail stays in the assertions.
    criticalFailures: failedCritical.map((result) => result.id),
    warnings: warnings.length,
    realCliTested,
    protocolCeiling,
    // The CLI claim and the protocol claim are different claims: a report must
    // be able to say "the wire format held" without implying that a Codex
    // session finished, and vice versa.
    source,
    cliVerified: cliClaimAllowed,
    cliLevel,
    tiers: computeTiers(scenarios, collapsed, realCliTested, source),
    criticalUnverified,
    criticalNotApplicable,
    duplicateIdRows,
    unrecordedIds,
    criticalUnrecorded,
    // The run's own budget fact, returned as a field rather than left inside the
    // reasons prose: a consumer must not have to read sentences to learn that the
    // run stopped itself (A1).
    budgetExhausted: budgetStopped,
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
