import type { ScenarioId } from './constants.js';

/**
 * Shared type vocabulary for the whole tool: run configuration, HTTP captures,
 * assertion results, scenario results and the verdict ladder.
 *
 * Type-only on purpose — it carries no runtime code, so every module may import
 * it without creating a cycle.
 */

/** Severity of a single assertion. */
export type Level = 'critical' | 'warning';

/** Outcome of a single assertion. `skip` never fails a verdict. */
export type Status = 'pass' | 'fail' | 'warn' | 'skip';

/** The four-step verdict ladder. Never skip a rung. */
export type VerdictLevel =
  | 'NOT-READY'
  | 'RESPONSES-COMPATIBLE'
  | 'CODEX-SMOKE-TESTED'
  | 'CODEX-READY';

/** How sure the tool is about a remediation hint. */
export type Confidence = 'verified' | 'likely' | 'unverified';

/** Which server stack a remediation hint applies to. */
export type AppliesTo =
  | 'vLLM'
  | 'SGLang'
  | 'LiteLLM'
  | 'one-api'
  | 'new-api'
  | 'self-hosted gateway'
  | 'OpenAI API'
  | 'any Responses-compatible server';

/** Everything the CLI is allowed to emit. */
export type OutputFormat = 'terminal' | 'md' | 'html' | 'json';

/** Canonical URL risk class, decided before any request is sent. */
export type UrlClass = 'localhost-http' | 'localhost-https' | 'private-network' | 'public';

export interface UrlPolicyDecision {
  class: UrlClass;
  /** Final URL after path normalization, credentials stripped for display. */
  normalizedUrl: string;
  /** Human-readable notes shown in the report (never contains secrets). */
  notes: string[];
  /** True when the CLI must refuse to continue until the operator opts in. */
  requiresConfirmation: boolean;
  /** How the path was derived, for auditing normalization behaviour. */
  normalization: 'as-is' | 'appended-responses' | 'appended-v1-responses';
}

/* ------------------------------------------------------------------ */
/* SSE                                                                 */
/* ------------------------------------------------------------------ */

/** One raw SSE frame, already split into its `event:`/`data:` parts. */
export interface SseFrame {
  /** Value of the `event:` field, if present. */
  event?: string;
  /** Value of the `id:` field, if present. */
  id?: string;
  /** Concatenation of every `data:` line, joined with "\n". */
  data: string;
  /** Lines that started with `:` (heartbeat comments). */
  comments: string[];
  /** Monotonic index of this frame inside the stream, starting at 0. */
  index: number;
  /** Raw frame text, already redacted by the caller when captured. */
  raw: string;
}

export interface SseParseIssue {
  kind: 'bad-frame' | 'no-event-field' | 'non-json-data' | 'truncated' | 'empty-stream';
  detail: string;
  frameIndex?: number;
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

export interface RawSnippet {
  /** Always redacted, always truncated. */
  text: string;
  truncated: boolean;
  bytes: number;
}

/** One redirect hop this run actually followed, oldest first. */
export interface RedirectHop {
  /** The hop's own status (3xx). Kept even when the chain failed afterwards. */
  status: number;
  /** Where the hop pointed, redacted like every other URL in the capture. */
  location: string;
  /** True when the hop crossed to another origin, which drops credentials. */
  crossOrigin: boolean;
}

export interface HttpCapture {
  url: string;
  method: string;
  status: number | null;
  statusText: string;
  requestBodyBytes: number;
  responseBodyBytes: number;
  /**
   * Set when a body read was cut short by a failure (B1).
   *
   * `responseBodyBytes` then counts the bytes that did arrive, so "0 bytes" is
   * never mistaken for a body that arrived complete and empty.
   */
  responseBodyIncomplete?: boolean;
  contentType: string | null;
  /** Headers we are willing to show: only the safe, allow-listed ones. */
  responseHeaders: Record<string, string>;
  durationMs: number;
  redirects: number;
  /**
   * Where the chain went, hop by hop (P1-3).
   *
   * The redirect *count* plus a free-text note was the only record, so a refused
   * or over-budget chain could not be told apart from one that never redirected,
   * and none of it survived into the evidence as data.
   */
  redirectHistory?: RedirectHop[];
  /** Transport-level failure description (timeout, reset, DNS...). */
  transportError?: string;
  /** Raw JSON body for non-streaming requests (already redacted). */
  jsonBody?: unknown;
  /** Parsed SSE frames for streaming requests (already redacted). */
  frames?: SseFrame[];
  /** Whatever the stream left behind when it stopped. */
  parseIssues?: SseParseIssue[];
  rawRequestSnippet?: RawSnippet;
  rawResponseSnippet?: RawSnippet;
  /**
   * One redacted line of the response body, kept whether or not the report carries a full
   * excerpt. §2.5 of the second segment: a reader needs to see what the gateway said by
   * default, and the excerpt flag stays what it always was (an opt-in extra).
   */
  bodySummary?: string;
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

export interface FixtureHeaders {
  [name: string]: string;
}

export interface FixtureScenario {
  name: string;
  description: string;
  stream: boolean;
  'request-body': Record<string, unknown>;
  'request-headers'?: FixtureHeaders;
  /** Non-streaming only: the JSON envelope the server should return. */
  'response-body'?: Record<string, unknown>;
  /** Streaming only: the raw SSE transcript the server should emit. */
  'sse-body'?: string;
  /** Delay between SSE frames on the mock server, in milliseconds. */
  'sse-frame-delay-ms'?: number;
  /** Expected HTTP status for the happy path of this trace. */
  'expect-status'?: number;
  /** Server stack this trace was modelled against, for documentation. */
  'modelled-after'?: string;
}

export interface FixtureFile {
  $schema: string;
  'fixture-version': number;
  scenario: ScenarioId;
  'fixture-name': string;
  'hand-crafted': true;
  note: string;
  recorded: false;
  traces: FixtureScenario[];
}

/* ------------------------------------------------------------------ */
/* Assertions & report                                                 */
/* ------------------------------------------------------------------ */

/**
 * Why an assertion was skipped.
 *
 * `not-applicable` — the conditional check's precondition never occurred, so
 * there was nothing to look at (a healthy endpoint never sends
 * `response.failed`, so "the failed terminal event is well formed" has no
 * event). Honest bookkeeping; it cannot block anything.
 *
 * `unverified` — the check *should* have produced a verdict and could not,
 * which means a linkage was never proven: "we could not look" is not "it
 * works". At least one of these means the run has not earned the top rung.
 */
export type SkipKind = 'not-applicable' | 'unverified';

/**
 * How an exchange failed, when the failure was not a graded HTTP response.
 *
 * These are the runner's own kinds, carried to the report as a structured fact.
 * They exist so the verdict can name what actually happened (a budget stop, a
 * timeout, a transport reset, a refused redirect) instead of reading the wording
 * of `actual`, and instead of collapsing every row without a status into "no
 * response" — which is one specific situation, not the shape of failure in
 * general (P0, unified execution facts).
 */
export type ExecutionFailureKind = 'budget' | 'transport' | 'timeout' | 'too-large' | 'redirect' | 'unsupported';

export interface AssertionResult {
  id: string;
  level: Level;
  status: Status;
  scenario: ScenarioId;
  name: string;
  expected: string;
  actual: string;
  evidence: string;
  /** Optional hint id resolved through fixes.ts. */
  fixId?: string;
  /**
   * HTTP status of the exchange this assertion was made from.
   *
   * Present whenever the assertion came from a real HTTP exchange, absent for
   * assertions derived without one. It exists so the verdict can base
   * "something answered at all" on a recorded fact rather than on
   * pattern-matching the human-readable `actual` text.
   */
  httpStatus?: number;
  /**
   * How the exchange behind this row failed, when it failed before a response
   * could be graded.
   *
   * `httpStatus` and this field answer different questions: the status says what
   * the endpoint answered (when anything did), this says why the exchange
   * stopped. A row carrying neither is a genuine `no-response`.
   */
  failureKind?: ExecutionFailureKind;
  /**
   * Response-body bytes that actually arrived, and whether that read was cut
   * short (P1).
   *
   * Both are written together, and only on a row produced from an exchange that
   * had a capture. An interrupted read and a body that legally arrived empty
   * both report `0`, so the flag is what separates them — and it is written as
   * an explicit `false` rather than omitted, because "the body was complete"
   * and "nobody recorded the body" are different facts.
   */
  responseBodyBytes?: number;
  responseBodyIncomplete?: boolean;
  /**
   * One redacted line of the response body itself, for the channels that render
   * a reader's report (§2.5).
   *
   * The byte pair above answers "how much arrived"; this answers "what did the
   * gateway say", which is the sentence a reader needs when a 500 carries its
   * reason in the body. It is cut from the same redacted read the runner already
   * performed, so it carries no more than the snippet mode would, and it is
   * absent when the body carried no readable line at all.
   */
  responseBodySummary?: string;
  /**
   * Which kind of skip this is, present only when `status` is `skip`.
   *
   * Defaults to `not-applicable` at the collector, so a call site that says
   * nothing is never silently promoted into a blocker; the sites that can leave
   * a linkage unproven say `unverified` explicitly.
   */
  skipKind?: SkipKind;
}

export interface ScenarioResult {
  id: ScenarioId;
  title: string;
  status: 'pass' | 'fail' | 'skipped';
  assertions: AssertionResult[];
  /** Requests actually spent on this scenario. */
  requests: number;
  /** Why the scenario was skipped, when it was. */
  skippedReason?: string;
  /** Sub-mode outcomes for scenario d. */
  modes?: ScenarioModeResult[];
}

export interface ScenarioModeResult {
  id: string;
  title: string;
  status: 'pass' | 'fail' | 'warn' | 'skip';
  assertionIds: string[];
}

/**
 * Which layer of the exchange a finding belongs to (0.2).
 *
 * `connection` is everything below HTTP: an address, a port, a proxy, TLS, a
 * deadline that expired before anything answered. `protocol` is everything a run
 * can only say after an HTTP response arrived. A fix that describes a routing,
 * payload or stream change is a protocol fix, and offering it for a failure that
 * never reached HTTP is a wrong answer delivered confidently — naming the layer
 * is what makes that rule checkable instead of a matter of wording.
 */
export type FixLayer = 'connection' | 'protocol';

/** Which layer blocked a run; `none` when neither layer blocked it (0.2). */
export type FailureLayer = FixLayer | 'none';

export interface FixRecommendation {
  id: string;
  title: string;
  /** What the operator should change. */
  action: string;
  confidence: Confidence;
  appliesTo: AppliesTo[];
  triggeredBy: string[];
  /**
   * Which layer this recommendation speaks about (0.2). Read through `fixLayer()`
   * in `fixes.ts`: absent means `protocol` — everything written before this field
   * existed describes something the run saw on the wire after a response arrived.
   */
  layer?: FixLayer;
  /**
   * Which connection-layer facts produced this entry (0.2).
   *
   * Bookkeeping, not report content: no renderer serializes this field. The report shows `triggeredBy`
   * instead — the protocol entries populate it, the connection entries leave it empty and therefore print
   * `triggered by: —` — and `codex-compat fixes` is the only surface that prints these fact names.
   *
   * Declared as plain strings so `types.ts` stays free of an import cycle with
   * `verdict.ts`; the values are `HttpFactKind`s, and they are type-checked where
   * the entries are written.
   */
  triggeredByFacts?: readonly string[];
}

export interface VerdictRefusal {
  kind: 'credential-rejected';
  /** The status the endpoint answered (401 or 403). */
  status: number;
  /** One sentence a reader can act on, in the report's own voice. */
  note: string;
}

export interface Verdict {
  level: VerdictLevel;
  /**
   * Whether the ladder reached a judgement at all (B1).
   *
   * `adjudicated` is the normal case. `refused` means the run stopped on a configuration-level
   * problem — at present a rejected credential — before the endpoint could be judged, so the report
   * must not present a `NOT-READY` finding and no "verified route" advice may travel with it: there
   * is no verdict to read, only a reason the run stopped. Terminal and JSON report the same
   * `finalState`, which is what keeps a consumer from reading one as a finding and the other as an
   * error.
   */
  finalState: 'adjudicated' | 'refused';
  /** Why no judgement was reached, when `finalState` is `refused`; otherwise `null`. */
  refusal: VerdictRefusal | null;
  reasons: string[];
  criticalFailures: string[];
  warnings: number;
  /** Whether a real `codex-smoke` run contributed to this verdict. */
  realCliTested: boolean;
  /** Highest level the protocol-only evidence can justify. */
  protocolCeiling: VerdictLevel;
  /**
   * Highest level the evidence *in this run* can justify, before the ladder is
   * read off the assertion rows (0.1.6, four-way audit).
   *
   * `protocolCeiling` says what wire-format checks can ever establish; this says
   * what this particular run's evidence can. They differ whenever the evidence
   * itself is capped: a mock run, a restricted (`--only`) or partial run, or one
   * that left a declared critical check with no record at all. `level` is always
   * clamped to this value.
   */
  evidenceCeiling: VerdictLevel;
  /**
   * Which layer blocked this run (0.2): `connection` when no failure reached a
   * graded response, `protocol` when at least one fact was read from a response,
   * `none` when no failure was recorded at all.
   *
   * Published as a field so a reader — or a consuming pipeline — can tell
   * "the address is wrong" apart from "the payload is wrong" without parsing
   * prose, and so a connection-layer fix can never be printed for a run that
   * never reached HTTP.
   */
  failureLayer?: FailureLayer;
  /**
   * How much of the surface this verdict actually speaks about:
   * `complete` (every scenario ran and every declared check left a record),
   * `restricted` (`--only` asked for part of it on purpose), `partial` (some
   * scenario, budget or record is missing), `withheld` (the run emitted ids
   * outside the registry, so nothing is published as a claim).
   */
  scope: VerdictScope;
  /**
   * Whether the run's own request budget stopped it (A1).
   *
   * Reported as a field rather than left inside `reasons` prose: `scope` and
   * `incomplete` already depend on it, and a consumer that wants the budget fact
   * should not have to read sentences to find it.
   */
  budgetExhausted: boolean;
  /**
   * Where the evidence in this report came from: the bundled fake server or an
   * endpoint somebody actually pointed the tool at. A `mock` run says the
   * checker and its own fixture agree; it is never evidence about a real
   * gateway, and consumers must not read it as if it were.
   */
  source: EvidenceSource;
  /**
   * The CLI half of the verdict, kept apart from the protocol half.
   *
   * `protocolCeiling` answers "what does the wire format support"; this answers
   * "did a real Codex CLI session finish". They are different claims backed by
   * different evidence, so they are reported as two numbers rather than folded
   * into one ladder position.
   */
  cliVerified: boolean;
  /** `CODEX-SMOKE-TESTED`/`CODEX-READY` when the CLI ran, `null` when it did not. */
  cliLevel: VerdictLevel | null;
  /** Which capability groups this run actually established (see `CapabilityTier`). */
  tiers: TierResult[];
  /**
   * Critical checks this run was meant to grade and could not (`unverified`
   * skips). Zero is the only value that supports a claim about the whole
   * surface; anything else is a hole in what this run established.
   */
  criticalUnverified: number;
  /**
   * Critical checks this run never exercised because they did not apply to it
   * (BUGHUNT B2). Not applicable is not verified: these are gaps in what the run
   * established, stated as a number rather than left to be added up from the
   * skip reasons.
   */
  criticalNotApplicable: number;
  /**
   * Rows that shared an assertion id with another row and were collapsed by the
   * worst-status rule. Counts in this verdict are taken over ids, so a consumer
   * keyed by id can never read a pass while a warn for the same id sits beside
   * it (BUGHUNT B6); this number says how much collapsing that took.
   */
  duplicateIdRows: number;
  /**
   * Ids the registry declares that produced no row at all in this run (BUGHUNT
   * R2). A check that never ran used to leave no trace: it was neither a failure
   * nor an `unverified` skip nor a `not-applicable` skip, so a reader could not
   * tell "never measured" from "measured and fine".
   *
   * Ids are listed rather than counted, so a consumer can name what is missing.
   * Declaration decides the exceptions, never convenience: scenario `e`'s generic
   * transport id is emitted only when no response arrives at all and scenario
   * `e` grades the concrete statuses it needs by itself, so a completed run
   * cannot produce that id — it is exempt here, by that declaration.
   */
  unrecordedIds: string[];
  /** How many of `unrecordedIds` the registry declares `critical`. */
  criticalUnrecorded: number;
  /**
   * True when this run does not describe the whole surface: a scenario did not
   * execute (skipped for the budget, or aborted), the run was restricted with
   * `--only`, the report was withheld, or a declared critical check produced no
   * record at all (0.1.6, four-way audit: an unrecorded critical check must
   * block the upper rungs, not merely be mentioned). Machine-readable form of
   * "this verdict is a floor rather than a finding", so a CI job can refuse to
   * publish it without parsing prose out of `reasons`.
   */
  incomplete: boolean;
  /** One sentence saying how much of the surface this run actually covered. */
  completenessNote: string;
}

/** The bundled fake server versus a real endpoint. */
export type EvidenceSource = 'mock' | 'live';

/** How much of the surface a verdict speaks about. See `Verdict.scope`. */
export type VerdictScope = 'complete' | 'restricted' | 'partial' | 'withheld';

/**
 * The three capability groups a gateway has to support for a Codex session to
 * work, in the order a session needs them.
 *
 * They exist because "RESPONSES-COMPATIBLE" alone hides which half of the
 * protocol held: a gateway that streams text but cannot hand over a tool call
 * fails a session, and a summary that only quotes the ladder position cannot
 * say so.
 */
export type CapabilityTier = 'basic' | 'tool' | 'session';

/**
 * One capability group, lit from the assertions of the scenarios that exercise
 * it. `verified` means every critical check that applies to this group passed;
 * `unverified` means the run could not grade one it was meant to grade; `failed`
 * means a critical check failed.
 */
export interface TierResult {
  tier: CapabilityTier;
  /** Display name: `Basic`, `Tool`, `Session`. */
  name: string;
  status: 'verified' | 'unverified' | 'failed';
  /** The scenarios that carry this group's checks. */
  scenarios: string[];
  /** Where the evidence behind this group came from. */
  evidence: EvidenceSource;
  /** What this group does and does not establish, in one sentence. */
  note: string;
  /** Ids that keep this group from being `verified`, possibly empty. */
  blockingIds: string[];
  /** Critical checks of this group whose condition never occurred. */
  notApplicableCritical: number;
}

/** How one assertion moved between a baseline run and the current one. */
export type BaselineChangeKind = 'regression' | 'improvement' | 'neutral';

export interface BaselineAssertionChange {
  id: string;
  name: string;
  level: Level;
  /** `absent` means the run did not evaluate this assertion at all. */
  from: Status | 'absent';
  to: Status | 'absent';
  kind: BaselineChangeKind;
}

export interface BaselineComparison {
  /** When the report this run is compared against was produced. */
  baselineGeneratedAt: string;
  baselineToolVersion: string;
  baselineLevel: VerdictLevel;
  currentLevel: VerdictLevel;
  /** The mode each run was recorded in: a mock baseline and a live run describe different endpoints. */
  baselineMode: 'mock' | 'live';
  currentMode: 'mock' | 'live';
  modeComparable: boolean;
  /** Whether the two runs are even on the same rung (see `compareVerdicts`). */
  comparable: boolean;
  note: string;
  /**
   * `mixed` means something got worse and something got better at the same verdict level; it is never
   * rounded to `unchanged`. An incomparable pair reports `unchanged`: the diff is still listed, but no
   * direction word is claimed for two runs that measured different things.
   */
  direction: 'regressed' | 'improved' | 'unchanged' | 'mixed';
  summary: string;
  changed: BaselineAssertionChange[];
}

export interface ReportScope {
  tested: string[];
  notTested: string[];
  endpointType: string;
  cliSmoke: {
    attempted: boolean;
    ok: boolean;
    cliVersion: string | null;
    model: string | null;
    configDir: string | null;
    configDirKept: boolean;
    notes: string[];
  } | null;
}

export interface ReportEnvelope {
  schemaVersion: string;
  tool: { name: string; version: string };
  generatedAt: string;
  model: string;
  endpoint: {
    /** Redacted, safe to publish. */
    display: string;
    normalized: string;
    class: UrlClass;
    notes: string[];
  };
  mode: 'mock' | 'live';
  verdict: Verdict;
  scenarios: ScenarioResult[];
  assertions: AssertionResult[];
  fixes: FixRecommendation[];
  scope: ReportScope;
  /** Present only when the run was given `--baseline`. */
  baseline?: BaselineComparison;
  counters: {
    requests: number;
    maxRequests: number;
    timeouts: number;
    skippedScenarios: number;
  };
  /** Present only when --include-raw-snippets was explicitly requested. */
  rawSnippets?: Array<{ id: string; snippet: RawSnippet; warning: string }>;
}
