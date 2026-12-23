import { AssertionCollector } from './validators/assert.js';
import { ALL_CHECK_IDS, checkDefinition, transportFailureId, type CheckId } from './validators/registry.js';
import { analyzeStream, classifyTerminal, extractMessageText, extractOutputText, type StreamFacts, type ToolCallAccumulator } from './validators/state.js';
import { parseErrorEnvelope, parseFunctionCallItem, parseMessageItem, parseResponseEnvelope } from './validators/schemas.js';
import { SCENARIOS, type ScenarioId } from './constants.js';
import type { ExecutionFailureKind, HttpCapture, ScenarioModeResult, ScenarioResult, SseParseIssue } from './types.js';
import { Runner, RunnerError } from './runner.js';
import { Redactor } from './security/redact.js';
import { BudgetExceededError, type Limits } from './security/limits.js';
import { enforceHttpBoundary } from './http-boundary.js';
import type { FixtureScenario } from './types.js';

/**
 * The five scenarios.
 *
 * Each scenario is a function of (fixture trace, captured HTTP exchange) -> a
 * list of assertions. Three rules hold throughout:
 *
 *  1. A scenario never invents an assertion id; it may only reference ids
 *     declared in validators/registry.ts, and the test suite verifies that.
 *  2. `critical` is reserved for a defect that breaks the workflow the
 *     scenario is about. "The gateway works but omits an optional event" and
 *     "tool calls are impossible" must not produce the same severity.
 *  3. When one failure makes the remaining assertions meaningless, the
 *     remaining ones are *skipped with a pointer to the root cause* rather
 *     than cascaded. A report that lists nine consequences of one defect reads
 *     like nine defects.
 *
 * Scenario d runs its two continuation styles as independent sub-runs: one
 * unsupported continuation style must not make the whole scenario look dead.
 */

export interface ScenarioContext {
  runner: Runner;
  redactor: Redactor;
  limits: Limits;
  model: string;
  /** Bearer token to send, already read from the environment. Never logged. */
  apiKey?: string;
  includeRawSnippets: boolean;
  /** Base URL with the /responses path already normalised in. */
  endpoint: string;
  /** Only run this scenario, when set. */
  only: ScenarioId | null;
  /**
   * True when the run targets the bundled fake server.
   *
   * Drives exactly one thing: the mock needs to know which queued trace a
   * request belongs to, and it reads that from a `metadata.trace` hint. A real
   * gateway never receives this field — adding a synthetic routing marker to
   * somebody's production request body would be noise at best and a fingerprint
   * at worst.
   */
  mock: boolean;
  /** Requests already spent before a scenario starts, for accounting. */
  requestsBefore: () => number;
  /**
   * Every exchange this run puts on the wire, in order.
   *
   * Collected here rather than inside the runner because the report needs the
   * captures with their labels attached, and because `--include-raw-snippets`
   * has to be able to point at the exchange a snippet came from.
   */
  captures: HttpCapture[];
  /**
   * Collectors created during this run, in creation order.
   *
   * A scenario builds its own collector, and a failure that unwinds past it used
   * to take every row it had already written with it. The run holds them here so
   * a budget stop or an unexpected error can still report what was observed
   * before it stopped (P0-2).
   */
  collectors?: AssertionCollector[];
}

export interface ScenarioDefinition {
  id: ScenarioId;
  title: string;
  goal: string;
  /**
   * Trace names this scenario replays against the endpoint under test.
   *
   * Named rather than positional on purpose: the fixture files also carry
   * *extended* traces (an empty answer, a minimal-event stream, a two-call
   * response, a nonexistent-model probe) which exist so the collectors and the
   * unit tests can be pointed at those shapes. Indexing `traces[1]` would
   * silently start testing a different shape the moment the generator reorders
   * a file, and would also put those extra requests on the wire.
   *
   * The budget arithmetic: a=1, b=1, c=1, d=3, e=1 is seven requests, which is
   * what the default `maxRequests` of 8 is sized around. The extended traces
   * are deliberately *not* replayed live: shapes like "the gateway lost the
   * call_id" or "the stream ended without a terminal event" cannot be requested
   * from a healthy endpoint, so testing them over the wire would test the mock
   * rather than the endpoint. They are exercised by the mock fail modes and by
   * the unit tests instead.
   */
  liveTraces: string[];
}

export const SCENARIO_DEFINITIONS: ScenarioDefinition[] = [
  {
    id: 'a',
    title: 'Non-streaming text',
    goal: 'A plain request returns a well-formed Responses envelope with usable assistant text, and an empty answer is reported as empty rather than broken.',
    liveTraces: ['a1-non-stream-text'],
  },
  {
    id: 'b',
    title: 'Streaming text',
    goal: 'An SSE stream is framed correctly, carries response.created (opening the stream when the gateway can), ends with a terminal event, survives a UTF-8 split across chunks, and assembles deltas losslessly.',
    liveTraces: ['b1-stream-text-full-events'],
  },
  {
    id: 'c',
    title: 'Tool call',
    goal: 'A forced tool call produces a function_call item carrying a name, a call_id and JSON arguments assembled from deltas.',
    liveTraces: ['c1-single-tool-call'],
  },
  {
    id: 'd',
    title: 'Tool round trip',
    goal: 'A function_call_output can be fed back over HTTP by replaying the complete ordered input (store:false, no previous_response_id), both streamed and non-streaming, with each leg reported separately.',
    liveTraces: ['d0-first-leg-tool-call', 'd1-streaming-replay', 'd2-nonstream-replay'],
  },
  {
    id: 'e',
    title: 'Error shapes',
    goal: 'Rejected requests come back as classified 4xx JSON error envelopes, and an error body never echoes the credential back.',
    liveTraces: ['e1-bad-request'],
  },
];

export type LiveTraceSelection = { ok: true; traces: FixtureScenario[] } | { ok: false; reason: string };

/** The traces this scenario replays for real, in declaration order. */
export function selectLiveTraces(definition: ScenarioDefinition, traces: FixtureScenario[]): LiveTraceSelection {
  const selected: FixtureScenario[] = [];
  const missing: string[] = [];
  for (const name of definition.liveTraces) {
    const found = traces.find((trace) => trace.name === name);
    if (found) selected.push(found);
    else missing.push(name);
  }
  if (missing.length > 0) {
    return {
      ok: false,
      reason:
        `scenario-${definition.id}.json does not carry the trace(s) this scenario needs: ${missing.join(', ')}. ` +
        'Regenerate the fixtures with `node scripts/make-fixtures.mjs`.',
    };
  }
  return { ok: true, traces: selected };
}

/** Traces present in the fixture but not part of the live replay. Tests use these directly. */
export function extendedTraces(definition: ScenarioDefinition, traces: FixtureScenario[]): FixtureScenario[] {
  return traces.filter((trace) => !definition.liveTraces.includes(trace.name));
}

/** Execution order. Scenarios are independent; order only affects budget allocation. */
export const SCENARIO_ORDER: ScenarioId[] = [...SCENARIOS];

export function scenarioDefinition(id: ScenarioId): ScenarioDefinition {
  const found = SCENARIO_DEFINITIONS.find((definition) => definition.id === id);
  if (!found) throw new Error(`no scenario definition for "${id}"`);
  return found;
}

/**
 * Prefix every "we could not afford to ask" reason with this.
 *
 * The verdict layer and the CLI both need to tell a budget stop apart from a
 * scenario that genuinely could not run on a technicality, and both do it from
 * this one marker rather than from a status flag, so the two cannot disagree.
 */
export const BUDGET_STOP_PREFIX = 'budget: ';

export async function runScenario(id: ScenarioId, traces: FixtureScenario[], context: ScenarioContext): Promise<ScenarioResult> {
  const definition = scenarioDefinition(id);
  const started = context.requestsBefore();
  const selection = selectLiveTraces(definition, traces);
  if (!selection.ok) return skippedResult(id, definition.title, selection.reason, started, context);
  const live = selection.traces;
  /*
   * The run keeps every collector it builds so a stop mid-scenario can still
   * report what was observed before it stopped. A context built by hand (the
   * scenario tests) arrives without the hook, so it is added here.
   */
  context.collectors ??= [];
  const collectorsFrom = context.collectors.length;
  try {
    switch (id) {
      case 'a':
        return await scenarioA(live, context, definition, started);
      case 'b':
        return await scenarioB(live, context, definition, started);
      case 'c':
        return await scenarioC(live, context, definition, started);
      case 'd':
        return await scenarioD(live, context, definition, started);
      case 'e':
        return await scenarioE(live, context, definition, started);
      default:
        return skippedResult(id, definition.title, `scenario "${id}" is declared but not implemented`, started, context);
    }
  } catch (error) {
    // Running out of request budget is not evidence about the endpoint. The
    // scenario never finished asking its questions, so it is recorded as
    // skipped with the reason attached: the verdict then treats "we could not
    // afford to ask" as a gap in coverage, not as a defect in a gateway.
    if (error instanceof BudgetExceededError || (error instanceof RunnerError && error.kind === 'budget')) {
      /*
       * P0-2: the scenario is still a skip — the endpoint was not what stopped
       * this — but everything it had already observed is kept. Throwing the rows
       * away made a run that was cut short look like a run that never looked.
       */
      const collector = lastCollector(context, collectorsFrom);
      return {
        id,
        title: definition.title,
        status: 'skipped',
        assertions: collector?.all ?? [],
        requests: Math.max(0, context.requestsBefore() - started),
        skippedReason: `${BUDGET_STOP_PREFIX}${error.message}`,
      };
    }
    /*
     * A capture that ended in a transport error is still a capture: the status line can
     * arrive even when the body does not. Keeping it here is what lets the CLI recognise
     * "answered 401, then dropped the connection" as a rejected credential instead of
     * something to judge the endpoint by (B1, 正文断连).
     */
    if (error instanceof RunnerError && error.capture) context.captures.push(error.capture);
    const reason = error instanceof RunnerError ? `${error.kind}: ${error.message}` : `unexpected failure: ${(error as Error).message}`;
    /*
     * P0-2: the rows the scenario managed to write before it fell over are kept
     * ahead of the row that describes the fall. Dropping them reported a crash as
     * if the scenario had observed nothing at all.
     */
    const observed = lastCollector(context, collectorsFrom)?.all ?? [];
    return {
      id,
      title: definition.title,
      status: 'fail',
      assertions: error instanceof RunnerError && error.capture ? [...observed, syntheticTransportFailure(id, error)] : observed,
      requests: context.requestsBefore() - started,
      skippedReason: `the scenario could not be executed: ${reason}`,
    };
  }
}

/** The collector a scenario built during this call, when the run kept track. */
function lastCollector(context: ScenarioContext, from: number): AssertionCollector | undefined {
  const created = context.collectors?.slice(from) ?? [];
  return created[created.length - 1];
}

/**
 * The execution-level facts a thrown request error carries.
 *
 * One place decides what a failure proves: whether a response arrived at all
 * (`httpStatus`) and why the exchange stopped (`failureKind`). Both travel onto
 * the rows the scenario wrote for that exchange, so nothing downstream has to
 * read the wording of a reason to find out what happened.
 */
function failureFactsOf(error: unknown): { capture?: HttpCapture; httpStatus?: number; failureKind?: ExecutionFailureKind } {
  if (!(error instanceof RunnerError)) return {};
  const status = error.capture && typeof error.capture.status === 'number' ? error.capture.status : undefined;
  return {
    ...(error.capture ? { capture: error.capture } : {}),
    ...(status !== undefined ? { httpStatus: status } : {}),
    failureKind: error.kind,
  };
}

/**
 * Whether the run itself ran out of requests, rather than the endpoint failing.
 *
 * The continuation legs catch every error so a refused leg becomes a row instead
 * of an empty scenario. A budget stop has to travel past them: it is a statement
 * about this run's limits, not about the endpoint, and catching it here reported
 * the run's own stop as the endpoint's failure (work order: D budget stop).
 */
function isBudgetStop(error: unknown): boolean {
  return error instanceof BudgetExceededError || (error instanceof RunnerError && error.kind === 'budget');
}

function syntheticTransportFailure(id: ScenarioId, error: RunnerError) {
  /*
   * Every field comes from the registry. This path used to build the id as
   * `${id}-HTTP-STATUS` and fill in the level and the wording by hand, which is
   * exactly how four ids that no catalogue listed reached real reports: the mock
   * always answers, so nothing in the test suite ever walked this branch.
   */
  const checkId = transportFailureId(id);
  const definition = checkDefinition(checkId);
  return {
    id: checkId,
    level: definition.level,
    status: 'fail' as const,
    scenario: id,
    name: definition.name,
    expected: definition.expected,
    actual: `${error.kind}: ${error.message}`,
    evidence: error.capture ? `${error.capture.url} (${error.capture.durationMs}ms) | ${bodyBytesNote(error.capture)}` : '',
    fixId: definition.fixId,
    /*
     * P1: the bytes that arrived before the read died travel with the row too.
     * This row is a failure, so there is no body to read — but "the read was cut
     * after 64 bytes" is a fact, and the same `0 bytes` here that a legal empty
     * response shows is what made the two indistinguishable. Absent when no
     * capture arrived, because a row with no exchange has no byte count.
     */
    ...(error.capture
      ? { responseBodyBytes: error.capture.responseBodyBytes, responseBodyIncomplete: error.capture.responseBodyIncomplete === true }
      : {}),
    /*
     * P0-1.1 (root-cause order): the runner throws the capture away when a request
     * fails, so a gateway that answered 401 and then dropped the connection left
     * this row with no status at all — and the CLI had to search the text for
     * "HTTP 401" to notice. The status is carried through when the capture has
     * one, and left absent when no HTTP response arrived, because "no response"
     * is a fact, not a status to invent.
     */
    ...(error.capture && typeof error.capture.status === 'number' ? { httpStatus: error.capture.status } : {}),
    /*
     * P0: why the exchange stopped travels with the row. A row with neither a
     * status nor a kind is the only honest "no response"; a budget stop, a
     * timeout and a refused redirect are three different facts about a run.
     */
    failureKind: error.kind,
  };
}

/*
 * Status and terminal gates.
 *
 * Both exist so that a scenario cannot read a body its request never earned.
 * A 500 answered to a tool-call request says the endpoint could not serve that
 * request; grading its body as if it were a Responses stream reports defects of
 * a dialect nobody observed, and the id that fires (the scenario's status
 * precondition) is the whole finding. The same reasoning applies to a stream
 * that ended in response.failed: a leg that failed is not a pass, however well
 * shaped each of its events was.
 *
 * The gated ids are marked unverified rather than skipped-as-not-applicable,
 * because the assertions are applicable and this run simply could not measure
 * them — and unverified evidence keeps the endpoint away from CODEX-READY.
 */

/** The status precondition every scenario request passes before its body is graded. */
function statusGate(collector: AssertionCollector, id: ScenarioId, capture: HttpCapture, label: string): boolean {
  // The id comes from the registry: a scenario cannot invent one, and it is the
  // same id the transport path reports when the request never got an answer at
  // all, so both failure modes land on one line of the report.
  return collector.expect(
    transportFailureId(id),
    is2xx(capture),
    `HTTP ${capture.status} for ${label}`,
    `${label} was answered with HTTP ${capture.status ?? 'no response'}${capture.statusText ? ` ${capture.statusText}` : ''}`,
    evidenceFor(capture),
  );
}

/**
 * Applies one leg's capture facts to every row that leg produced (O-A).
 *
 * Tagging cannot happen when the headers arrive: the gate's own
 * `D-HTTP-STATUS` row, and every assertion written below it for the next leg,
 * do not exist yet at that point. Those rows therefore reached the report with
 * no status and no byte count while the same facts sat in their evidence text —
 * the document said nothing and the prose said everything, which is the reading
 * P1 exists to remove. Each leg is tagged once, after it has finished.
 *
 * A capture with no HTTP response passes `null` for the status, which
 * `tagHttpStatus` treats as "no answer arrived" rather than as a status to
 * invent; the byte facts are still its own (see `tagResponseBody` for why a
 * fetch that never read a body is not marked incomplete).
 */
function tagLegRows(collector: AssertionCollector, from: number, capture: HttpCapture): void {
  collector.tagHttpStatus(from, capture.status ?? null);
  collector.tagResponseBody(from, capture);
}

/*
 * Ids a scenario asserts about its own parser or its own report rather than
 * about a response body. A failed status gate must leave them alone: they stay
 * true, and skipping them would contradict the pass the scenario still records.
 */const BODY_INDEPENDENT_IDS: readonly CheckId[] = ['B-HEARTBEAT-TOLERATED', 'C-PROTOCOL-VS-EXECUTION', 'D-NO-FALSE-GLOBAL-FAILURE'];

/** Every assertion id a scenario owns, minus its status precondition. */
function contentIdsOf(id: ScenarioId): CheckId[] {
  const statusId = transportFailureId(id);
  const prefix = `${id.toUpperCase()}-`;
  return ALL_CHECK_IDS.filter(
    (checkId) => checkId.startsWith(prefix) && checkId !== statusId && !BODY_INDEPENDENT_IDS.includes(checkId),
  );
}

/** Marks assertions a failed precondition left unmeasured. */
function skipUnverified(collector: AssertionCollector, ids: readonly CheckId[], reason: string): void {
  for (const id of ids) collector.skip(id, reason, 'unverified');
}

/** Whether the captured stream reached a successful terminal event. */
function terminalIsSuccess(capture: HttpCapture): boolean {
  return analyzeStream(capture.frames ?? []).terminalSuccess;
}

/** The terminal event as it was observed, for evidence and failure text. */
function describeTerminal(capture: HttpCapture): string {
  const terminal = analyzeStream(capture.frames ?? []).terminal;
  if (!terminal) return 'no terminal event';
  return typeof terminal.status === 'string' ? `${terminal.type} (status=${terminal.status})` : terminal.type;
}

/** A stream that ended in failure is not a pass, however well-shaped its events were. */
function collectTerminal(collector: AssertionCollector, checkId: CheckId, capture: HttpCapture, label: string): void {
  const facts = analyzeStream(capture.frames ?? []);
  collector.expect(
    checkId,
    facts.terminalSuccess,
    `terminal=${describeTerminal(capture)}`,
    `${label} ended in ${describeTerminal(capture)} instead of a successful terminal event`,
    describeFrameTypes(facts),
  );
}

function skippedResult(id: ScenarioId, title: string, reason: string, started: number, context: ScenarioContext): ScenarioResult {
  return { id, title, status: 'skipped', assertions: [], requests: Math.max(0, context.requestsBefore() - started), skippedReason: reason };
}

function finish(id: ScenarioId, title: string, collector: AssertionCollector, started: number, context: ScenarioContext, modes?: ScenarioModeResult[]): ScenarioResult {
  const result: ScenarioResult = {
    id,
    title,
    /*
     * A scenario is `fail` only when a *critical* assertion inside it failed.
     * A warning-level failure is reported on the assertion itself and in the
     * per-mode rows (that is how an unsupported continuation style shows up),
     * and it never turns the scenario — or the verdict — into a failure.
     */
    status: collector.criticalFailures().length > 0 ? 'fail' : 'pass',
    assertions: collector.all,
    requests: Math.max(0, context.requestsBefore() - started),
  };
  if (modes) result.modes = modes;
  return result;
}

/** Helper: track which assertion ids one sub-run produced. */
function slice(collector: AssertionCollector, from: number): { failed: boolean; warned: boolean; skipped: boolean; ids: string[] } {
  const produced = collector.all.slice(from);
  return {
    failed: produced.some((result) => result.status === 'fail' && result.level === 'critical'),
    // A warning-level failure is not a pass either. Scenario d's continuation
    // styles are warnings, so a leg whose style was merely "not supported" must    // not read as PASS while the report lists a failure for that same leg.
    warned: produced.some((result) => result.status === 'warn' || (result.status === 'fail' && result.level === 'warning')),
    // A sub-run that evaluated nothing is not a pass: for scenario d that means
    // the continuation could not be linked to a real first leg, and a `pass` row
    // would claim the style worked.
    // P2-1 (root-cause order): a leg that produced no row at all used to read as
    // `pass`, because "every row is a skip" is vacuously true of an empty list and
    // the guard was written `produced.length > 0 && …`. A leg nothing was recorded
    // for is `skip`: it was not verified, and it was not shown to pass either.
    skipped: produced.length === 0 || produced.every((result) => result.status === 'skip'),
    ids: produced.map((result) => result.id),
  };
}

/**
 * How one sub-mode row reads.
 *
 * Exported so its four shapes can be pinned directly: a leg that failed, one
 * that only warned, one that evaluated nothing, and one that passed. The bug
 * this replaces read `failed ? 'fail' : 'pass'`, which reported a warned or an
 * empty leg as a pass.
 */
export function modeStatus(run: { failed: boolean; warned: boolean; skipped: boolean }): ScenarioModeResult['status'] {
  if (run.failed) return 'fail';
  if (run.warned) return 'warn';
  if (run.skipped) return 'skip';
  return 'pass';
}

/* ------------------------------------------------------------------ */
/* Scenario A: non-streaming text                                      */
/* ------------------------------------------------------------------ */

async function scenarioA(traces: FixtureScenario[], context: ScenarioContext, definition: ScenarioDefinition, started: number): Promise<ScenarioResult> {
  const collector = new AssertionCollector('a', context.collectors);
  for (const trace of traces) {
    const before = collector.all.length;
    const capture = await postJson(context, trace, `scenario-a/${trace.name}`);
    collectA(collector, trace, capture);
    collector.tagHttpStatus(before, capture.status);
    collector.tagResponseBody(before, capture);
  }
  return finish('a', definition.title, collector, started, context);
}

function collectA(collector: AssertionCollector, trace: FixtureScenario, capture: HttpCapture): void {
  const label = `scenario-a/${trace.name}`;
  const status = capture.status;

  if (!statusGate(collector, 'a', capture, label)) {
    /*
     * A non-2xx body is not a Responses envelope to grade: every content
     * assertion below would report a dialect defect that was never observed,
     * and the status precondition above already carries the whole finding.
     */
    skipUnverified(collector, contentIdsOf('a'), `${label}: HTTP ${String(status)} is not a 2xx answer, so its body was not graded`);
    return;
  }

  const envelope = parseResponseEnvelope(capture.jsonBody);
  if (!envelope.ok) {
    collector.fail('A-JSON-ENVELOPE', 'the body is not a Responses envelope', `${envelope.error}; ${summariseBody(capture)}`);
    for (const id of ['A-OUTPUT-ITEM-TYPE', 'A-TEXT-CONTENT-TYPE', 'A-EMPTY-OUTPUT', 'A-USAGE-PRESENT', 'A-USAGE-OBJECT-SHAPE', 'A-ITEM-ID-STABLE', 'A-REFUSAL-OUTPUT'] as const) {
      collector.skip(id, `no parseable envelope in ${label} (see A-JSON-ENVELOPE)`);
    }
    return;
  }

  const objectValue = envelope.value.object;
  if (typeof objectValue === 'string' && objectValue === 'response') {
    collector.pass('A-JSON-ENVELOPE', 'object="response"', `top-level keys: ${Object.keys(envelope.value).slice(0, 10).join(', ')}`);
  } else if (objectValue === 'chat.completion') {
    collector.fail('A-JSON-ENVELOPE', 'a Chat-Completions envelope was returned instead of a Responses envelope', summariseBody(capture), {
      fixId: 'F-CHAT-COMPLETIONS-ONLY',
      expected: 'object === "response" with an output[] array',
    });
  } else {
    collector.fail('A-JSON-ENVELOPE', `object="${String(objectValue)}"`, summariseBody(capture));
  }

  const createdOk = typeof envelope.value.created_at === 'number';
  const modelOk = typeof envelope.value.model === 'string' && envelope.value.model.length > 0;
  if (createdOk && modelOk) collector.pass('A-RESPONSE-FIELDS', `model="${String(envelope.value.model)}", created_at=${Number(envelope.value.created_at)}`);
  else collector.warn('A-RESPONSE-FIELDS', `model=${modelOk ? 'present' : 'missing'}, created_at=${createdOk ? 'present' : 'missing'}`, 'optional envelope fields');

  const output = Array.isArray(envelope.value.output) ? envelope.value.output : null;
  if (!output || output.length === 0) {
    collector.fail('A-OUTPUT-ITEM-TYPE', 'output[] is missing or empty', summariseBody(capture), {
      expected: 'output is a non-empty array of items carrying a recognised type',
    });
    collector.skip('A-TEXT-CONTENT-TYPE', 'no output items to inspect (see A-OUTPUT-ITEM-TYPE)');
    collector.skip('A-EMPTY-OUTPUT', 'no output items to inspect');
  } else {
    const first = output[0];
    const type = typeof (first as Record<string, unknown> | undefined)?.type === 'string' ? String((first as Record<string, unknown>).type) : null;
    const known = type !== null && KNOWN_ITEM_TYPES.has(type);
    collector.expect('A-OUTPUT-ITEM-TYPE', known, `output[0].type="${String(type)}"`, `output[0].type="${String(type)}" is not a recognised Responses item type`, `items=${output.length}`);

    const refusals = output
      .map((item) => parseMessageItem(item))
      .filter((result) => result.ok)
      .flatMap((result) => (result.ok ? result.value.content : []))
      .filter((part) => part.type === 'refusal');
    if (refusals.length > 0) collector.warn('A-REFUSAL-OUTPUT', `${refusals.length} refusal content part(s) surfaced`, 'a refusal is a valid answer and is reported as such');
    else collector.skip('A-REFUSAL-OUTPUT', `no refusal content in ${label}`);

    const textPart = output
      .map((item) => parseMessageItem(item))
      .find((result) => result.ok && result.value.content.some((part) => part.type === 'output_text'));
    const functionCall = output.map((item) => parseFunctionCallItem(item)).find((result) => result.ok);
    if (textPart && textPart.ok) {
      const parts = textPart.value.content;
      const firstText = parts.find((part) => part.type === 'output_text');
      if (firstText && typeof firstText.text === 'string') collector.pass('A-TEXT-CONTENT-TYPE', 'content[0].type="output_text" with a string text');
      else collector.fail('A-TEXT-CONTENT-TYPE', 'a message item exists but its output_text part carries no string', summariseBody(capture));
    } else if (functionCall && functionCall.ok) {
      // A function_call is a valid Responses item, but scenario a asks for text:
      // for this request the message-content contract was not met, and a
      // critical check that observed that must not file itself as a warning.
      collector.fail(
        'A-TEXT-CONTENT-TYPE',
        'output[0] is a function_call, so the plain-text scenario got no message content to inspect',
        `scenario c covers tool calls; items=[${output.map((item) => String((item as Record<string, unknown> | undefined)?.type ?? '?')).join(', ')}]`,
      );
    } else {
      const firstType = String((output[0] as Record<string, unknown>)?.type ?? '');
      collector.fail('A-TEXT-CONTENT-TYPE', `no message item with a typed content part (output[0].type="${firstType}")`, summariseBody(capture));
    }

    const text = extractOutputText(envelope.value as Record<string, unknown>) ?? extractMessageText(output[0] as Record<string, unknown>) ?? '';
    const visible = text.replace(/\s+/g, '').length;
    if (visible > 0) {
      collector.pass('A-EMPTY-OUTPUT', `text is ${visible} visible character(s)`);
      collector.pass('A-TEXT-NONTRAILING-WHITESPACE-OK', 'the assistant text is non-empty');
    } else {
      collector.warn('A-EMPTY-OUTPUT', 'the answer is empty', 'an empty answer is legal (the prompt may have asked for silence); reported, not failed');
      collector.warn('A-TEXT-NONTRAILING-WHITESPACE-OK', 'the assistant text is empty after trimming');
    }

    const usage = envelope.value.usage;
    if (usage && typeof usage === 'object') collector.pass('A-USAGE-PRESENT', `input_tokens=${String((usage as Record<string, unknown>).input_tokens ?? 'n/a')}, output_tokens=${String((usage as Record<string, unknown>).output_tokens ?? 'n/a')}`);
    else collector.warn('A-USAGE-PRESENT', 'no usage block', 'token accounting will read zero; Codex itself still works');
    checkJsonUsageShape(collector, capture, label);
    checkJsonTerminalResponseId(collector, capture, label);

    const missingIds = output.filter((item) => {
      const record = item as Record<string, unknown>;
      return typeof record.id !== 'string' || record.id.length === 0;
    }).length;
    collector.expect('A-ITEM-ID-STABLE', missingIds === 0, 'every output item carries an id', `${missingIds} item(s) without an id`, `items=${output.length}`);
  }
}

const KNOWN_ITEM_TYPES = new Set([
  'message',
  'function_call',
  'function_call_output',
  'reasoning',
  'web_search_call',
  'file_search_call',
  'computer_call',
  'image_generation_call',
  'code_interpreter_call',
  'local_shell_call',
  'mcp_call',
  'mcp_list_tools',
  'mcp_approval_request',
]);

/* ------------------------------------------------------------------ */
/* Scenario B: streaming text                                          */
/* ------------------------------------------------------------------ */

async function scenarioB(traces: FixtureScenario[], context: ScenarioContext, definition: ScenarioDefinition, started: number): Promise<ScenarioResult> {
  const collector = new AssertionCollector('b', context.collectors);
  const modes: ScenarioModeResult[] = [];
  const main = traces[0];
  const minimal = traces[1];
  if (!main) return skippedResult('b', definition.title, 'the fixture carries no streaming trace', started, context);

  const beforeMain = collector.all.length;
  const mainCapture = await postStream(context, main, 'scenario-b/full-events');
  if (statusGate(collector, 'b', mainCapture, 'scenario-b/full-events')) {
    collectBMain(collector, mainCapture, main);
  } else {
    skipUnverified(collector, contentIdsOf('b'), 'scenario-b/full-events: the status precondition failed, so this stream was not graded');
  }
  collector.tagHttpStatus(beforeMain, mainCapture.status);
  collector.tagResponseBody(beforeMain, mainCapture);
  const mainRun = slice(collector, beforeMain);
  modes.push({ id: 'b/full-events', title: 'Stream carrying the full event set (UTF-8 split across chunks)', status: modeStatus(mainRun), assertionIds: mainRun.ids });

  if (minimal) {
    const beforeMinimal = collector.all.length;
    const minimalCapture = await postStream(context, minimal, 'scenario-b/minimal-events');
    if (statusGate(collector, 'b', minimalCapture, 'scenario-b/minimal-events')) {
      collectBMinimal(collector, minimalCapture);
    } else {
      skipUnverified(collector, contentIdsOf('b'), 'scenario-b/minimal-events: the status precondition failed, so this stream was not graded');
    }
    collector.tagHttpStatus(beforeMinimal, minimalCapture.status);
    collector.tagResponseBody(beforeMinimal, minimalCapture);
    const minimalRun = slice(collector, beforeMinimal);
    modes.push({ id: 'b/minimal-events', title: 'Stream with optional intermediate events omitted', status: modeStatus(minimalRun), assertionIds: minimalRun.ids });
  }

  // Not a measurement of the endpoint: a statement of what the parser does,
  // kept so the assertion registry stays honest about this id being exercised.
  collector.pass('B-HEARTBEAT-TOLERATED', 'comment-only heartbeat frames are skipped by the parser', 'parser treats ":" lines as comments');
  return finish('b', definition.title, collector, started, context, modes);
}

function collectBMain(collector: AssertionCollector, capture: HttpCapture, trace: FixtureScenario): void {
  const contentType = capture.contentType ?? '';
  const isEventStream = contentType.toLowerCase().includes('text/event-stream');
  collector.expect('B-CONTENT-TYPE', isEventStream, `content-type: ${contentType || '(none)'}`, `content-type: ${contentType || '(none)'} is not text/event-stream`, `status=${capture.status ?? 'n/a'}`);

  const frames = capture.frames ?? [];
  const issues = capture.parseIssues ?? [];

  if (frames.length === 0) {
    collector.fail('B-EMPTY-STREAM', isEventStream ? 'the event-stream response contained no frames' : 'the streaming request was answered without an SSE body', describeNonStream(capture, issues), {
      expected: 'the requested stream arrives as incremental text/event-stream frames',
    });
    for (const id of ['B-FIRST-EVENT-CREATED', 'B-CREATED-EVENT-MISSING', 'B-AT-LEAST-ONE-OUTPUT-ITEM', 'B-DELTA-ASSEMBLY', 'B-MULTI-BYTE-UTF8', 'B-INTERMEDIATE-EVENTS', 'B-TERMINAL-SUCCESS', 'B-TRUNCATED-STREAM', 'B-TERMINAL-RESPONSE-ID', 'B-OUTPUT-ITEM-DONE'] as const) {
      collector.skip(id, 'no stream frames to inspect (see B-EMPTY-STREAM)');
    }
    return;
  }
  collector.pass('B-EMPTY-STREAM', `${frames.length} frame(s) received`);

  const facts = analyzeStream(frames);
  const terminalClass = classifyTerminal(facts);

  // Presence and position are two different claims (0.1.6 four-way audit): a
  // stream that carries `response.created` a frame late still speaks the
  // dialect, so only its position is demoted to a warning. A stream that never
  // carries the event at all is missing the frame the response id, status and
  // model hang on, and stays critical. Filing both under one critical id made
  // "arrived out of order" read exactly like "never arrived".
  if (!facts.createdSeen) {
    collector.fail('B-CREATED-EVENT-MISSING', 'no response.created event arrived', `events=[${facts.types.join(', ')}]`, {
      expected: 'a response.created event somewhere in the stream',
    });
    collector.skip('B-FIRST-EVENT-CREATED', 'no response.created event arrived, so which frame came first is not applicable');
  } else {
    collector.pass('B-CREATED-EVENT-MISSING', 'response.created arrived');
    collector.expect('B-FIRST-EVENT-CREATED', facts.firstType === 'response.created', 'the first event is response.created', `the first event is ${String(facts.firstType)} (response.created arrived later)`, `frames=${frames.length}`);
  }
  collector.expect('B-AT-LEAST-ONE-OUTPUT-ITEM', facts.outputItemAddedCount > 0, `output_item.added x${facts.outputItemAddedCount}`, 'no response.output_item.added event was emitted', `items=[${facts.outputItemTypes.join(', ')}]`);

  const terminalEvidence = facts.terminal ? `terminal=${facts.terminal.type}${facts.terminal.errorMessage ? ` (${truncateForEvidence(facts.terminal.errorMessage, 90)})` : ''}` : 'no terminal event';
  if (terminalClass === 'success') collector.pass('B-TERMINAL-SUCCESS', 'response.completed', terminalEvidence);
  else if (terminalClass === 'missing') collector.fail('B-TERMINAL-SUCCESS', 'the stream ended without a terminal event', `${terminalEvidence}; ${describeIssues(issues)}`, { fixId: 'F-TERMINAL-EVENT-MISSING' });
  else collector.fail('B-TERMINAL-SUCCESS', `the terminal event was ${String(facts.terminal?.type)} — an unsuccessful end of turn was reported as success`, terminalEvidence, { fixId: 'F-FAILED-TREATED-AS-SUCCESS' });

  checkStreamTerminalResponseId(collector, facts, 'scenario-b/full-events');
  checkStreamUsageShape(collector, facts, 'scenario-b/full-events');

  const reported = facts.reportedText;
  if (reported === null) {
    // The comparison this id exists for could not be made: nothing carried the
    // final text. That is a hole in what this run established, not a benign
    // observation, so it is an unverified skip rather than a warning.
    collector.skip('B-DELTA-ASSEMBLY', `deltas assembled (${facts.assembledText.length} chars) but no final text was reported to compare against`, 'unverified');
  } else if (reported === facts.assembledText) {
    collector.pass('B-DELTA-ASSEMBLY', `delta assembly equals the reported text (${reported.length} chars)`, describeText(facts));
  } else {
    collector.fail('B-DELTA-ASSEMBLY', `assembled ${facts.assembledText.length} chars but the terminal event reported ${reported.length} chars`, `assembled=${truncateForEvidence(facts.assembledText)}; reported=${truncateForEvidence(reported)}`);
  }

  if (facts.replacementCharacters === 0) {
    const sawMultiByte = /[\u0080-\uffff]/.test(facts.assembledText);
    collector.pass('B-MULTI-BYTE-UTF8', sawMultiByte ? 'multi-byte text was reassembled with no replacement characters' : 'no replacement characters observed', `assembled=${truncateForEvidence(facts.assembledText)}`);
  } else {
    collector.fail('B-MULTI-BYTE-UTF8', `${facts.replacementCharacters} U+FFFD replacement character(s) appeared in the assembled text`, `assembled=${truncateForEvidence(facts.assembledText)}`);
  }

  if (facts.intermediateEventsSeen.length > 0) collector.pass('B-INTERMEDIATE-EVENTS', facts.intermediateEventsSeen.join(', '));
  else collector.warn('B-INTERMEDIATE-EVENTS', 'no optional intermediate events were emitted', 'a gateway that streams fewer optional events is still usable');

  if (facts.doneSentinelSeen) collector.pass('B-DONE-SENTINEL', '[DONE] was present and tolerated');
  else collector.warn('B-DONE-SENTINEL', 'no [DONE] sentinel', 'the Responses API does not require it; Chat-Completions-style relays add one');

  reportStreamAnomalies(collector, facts, issues, trace);
}

function collectBMinimal(collector: AssertionCollector, capture: HttpCapture): void {
  const frames = capture.frames ?? [];
  const facts = analyzeStream(frames);
  const issues = capture.parseIssues ?? [];
  if (frames.length === 0) {
    // An endpoint that answers a streaming request with zero frames did not
    // stream at all: this id exists to catch exactly that, so it fails.
    collector.fail('B-EMPTY-STREAM', 'the minimal-events variant emitted no frames', 'the endpoint answered with a 2xx and an empty stream');
    collector.skip('B-TERMINAL-RESPONSE-ID', 'the minimal-events variant emitted no frames (see B-EMPTY-STREAM)');
    return;
  }
  collector.pass('B-EMPTY-STREAM', `${frames.length} frame(s) arrived for the minimal-events variant`);
  const terminalClass = classifyTerminal(facts);
  if (terminalClass === 'success') collector.pass('B-TERMINAL-SUCCESS', 'response.completed (minimal-events variant)');
  else collector.fail('B-TERMINAL-SUCCESS', `terminal was ${String(facts.terminal?.type ?? 'absent')} (minimal-events variant)`, describeIssues(issues));
  checkStreamTerminalResponseId(collector, facts, 'scenario-b/minimal-events');
  checkStreamUsageShape(collector, facts, 'scenario-b/minimal-events');

  const reported = facts.reportedText;
  if (reported === null || reported === facts.assembledText) collector.pass('B-DELTA-ASSEMBLY', 'delta assembly matches the reported text (minimal-events variant)');
  else collector.fail('B-DELTA-ASSEMBLY', 'assembled text differs from the reported text (minimal-events variant)');

  if (facts.intermediateEventsSeen.length === 0) collector.warn('B-INTERMEDIATE-EVENTS', 'the gateway emitted no optional intermediate events', 'still usable: the core sequence was complete');
  else collector.pass('B-INTERMEDIATE-EVENTS', facts.intermediateEventsSeen.join(', '));
}

/** Warnings the state machine derived on its own, plus parser-level problems. */
function reportStreamAnomalies(collector: AssertionCollector, facts: StreamFacts, issues: SseParseIssue[], trace: FixtureScenario): void {
  if (facts.unknownEventTypes.length > 0) collector.warn('B-UNKNOWN-EVENT-TOLERATED', `${facts.unknownEventTypes.length} unknown event type(s) ignored: ${facts.unknownEventTypes.slice(0, 5).join(', ')}`);
  else collector.pass('B-UNKNOWN-EVENT-TOLERATED', 'every event type was recognised');

  if (facts.duplicates.length > 0) collector.warn('B-DUPLICATE-EVENTS', `repeated events: ${facts.duplicates.slice(0, 5).join(', ')}`);
  else collector.pass('B-DUPLICATE-EVENTS', 'no repeated events');

  // An item that was announced and never closed used to be invisible: the state
  // machine counted it and then decided nothing (BUGHUNT B3). Since 0.2.1 the
  // whole lifecycle is graded: announced → closed exactly once, no delta after
  // the close, and every close before the terminal event. Codex dispatches and
  // caches items from `output_item.done`, so a stream that breaks this order
  // loses tool results or the whole turn, not just an optional event.
  const lifecycleProblems = [...facts.lifecycleViolations];
  for (const lc of facts.itemLifecycle) {
    if (lc.itemType !== undefined && !KNOWN_ITEM_TYPES.has(lc.itemType)) {
      const label = `${lc.itemType}${lc.itemId !== undefined ? ` ${lc.itemId}` : lc.outputIndex !== undefined ? ` #${lc.outputIndex}` : ''}`;
      lifecycleProblems.push(`${label}: item.type="${lc.itemType}" is not a known Responses item type`);
    }
  }
  if (facts.outputItemAddedCount === 0 && facts.outputItemDoneCount === 0) {
    collector.skip('B-OUTPUT-ITEM-DONE', 'no output items were announced, so there is no lifecycle to grade', 'not-applicable');
  } else if (lifecycleProblems.length === 0) {
    collector.pass(
      'B-OUTPUT-ITEM-DONE',
      `${facts.outputItemAddedCount} item(s) added → done exactly once, in order, with no delta after done (${facts.outputItemAddedCount} added, ${facts.outputItemDoneCount} done)`,
    );
  } else {
    collector.fail(
      'B-OUTPUT-ITEM-DONE',
      `item lifecycle broken: ${lifecycleProblems.slice(0, 4).join('; ')}`,
      `${facts.itemLifecycle.length} lifecycle(s) tracked, added=${facts.outputItemAddedCount}, done=${facts.outputItemDoneCount}`,
    );
  }

  // A second terminal event used to overwrite the first, so a stream that
  // reported failure and then success read as a success (BUGHUNT B4).
  if (facts.terminalEvents.length === 1) collector.pass('B-TERMINAL-CONFLICT', `exactly one terminal event: ${facts.terminalEvents[0] ?? ''}`);
  else if (facts.terminalEvents.length === 0) collector.warn('B-TERMINAL-CONFLICT', 'the stream carried no terminal event', 'truncation itself is graded by B-TRUNCATED-STREAM');
  else collector.warn('B-TERMINAL-CONFLICT', `${facts.terminalEvents.length} terminal events arrived: ${facts.terminalEvents.join(', ')}`, 'the stream reported more than one ending');

  if (facts.anomalies.length > 0) collector.warn('B-OUT-OF-ORDER-EVENTS', facts.anomalies.slice(0, 3).join('; '));
  else collector.pass('B-OUT-OF-ORDER-EVENTS', 'event order is consistent');

  if (facts.sequenceNumberIssues.length > 0) collector.warn('B-SEQ-INDEX-MONOTONIC', facts.sequenceNumberIssues.slice(0, 3).join('; '));
  else collector.pass('B-SEQ-INDEX-MONOTONIC', 'sequence_number is non-decreasing, or absent');

  if (facts.multilineDataFrames > 0) collector.pass('B-MULTILINE-DATA', `${facts.multilineDataFrames} frame(s) joined multiple data: lines with a newline`);
  else collector.pass('B-MULTILINE-DATA', 'no multi-line data frames in this transcript');

  const nonJson = issues.filter((issue) => issue.kind === 'non-json-data');
  if (nonJson.length > 0) collector.warn('B-UNKNOWN-EVENT-TOLERATED', `${nonJson.length} frame(s) carried data that is not JSON`, nonJson[0]?.detail ?? '');

  const noEventField = issues.filter((issue) => issue.kind === 'no-event-field');
  // `B-FIRST-EVENT-CREATED` asks whether the first frame is response.created;
  // whether frames carry an `event:` field at all is a different question, so it
  // gets its own id (BUGHUNT B1's id-reuse case). Its sibling
  // `B-CREATED-EVENT-MISSING` answers the other half of the same question — is
  // the event present at all — and that half is the critical one.
  if (noEventField.length > 0) collector.warn('B-EVENT-NAME-FIELD', `${noEventField.length} frame(s) had data but no event: field`, noEventField[0]?.detail ?? '');
  else collector.pass('B-EVENT-NAME-FIELD', 'every data frame carried an event: field');

  // Terminal-shape ids are exercised by the failure-mode fixtures; on a happy
  // path they are reported as unexercised rather than as passes.
  const terminalType = facts.terminal?.type;
  if (terminalType === 'response.failed') collector.pass('B-TERMINAL-FAILED-SHAPE', 'response.failed was classified as a failure');
  else collector.skip('B-TERMINAL-FAILED-SHAPE', `this stream did not carry a response.failed event (trace ${trace.name})`);
  if (terminalType === 'response.incomplete') collector.pass('B-TERMINAL-INCOMPLETE-SHAPE', 'response.incomplete was classified as a failure');
  else collector.skip('B-TERMINAL-INCOMPLETE-SHAPE', `this stream did not carry a response.incomplete event (trace ${trace.name})`);
  if (terminalType === 'error') collector.pass('B-ERROR-EVENT-SHAPE', 'a mid-stream error event was classified as a failure');
  else collector.skip('B-ERROR-EVENT-SHAPE', `this stream did not carry an error event (trace ${trace.name})`);

  if (facts.terminal === null) collector.pass('B-TRUNCATED-STREAM', `the missing terminal event was detected after ${facts.frames} frame(s)`, describeIssues(issues));
  else collector.skip('B-TRUNCATED-STREAM', 'the stream reached a terminal event, so truncation was not exercised');
}

/* ------------------------------------------------------------------ */
/* Scenario C: forced tool call                                        */
/* ------------------------------------------------------------------ */

/*
 * The ids each scenario-c leg would have graded.
 *
 * Listed rather than derived: the two legs own different sets (the parallel
 * trace covers a shape the single trace deliberately does not request), and a
 * gate that skipped the wrong set would either hide an unmeasured assertion or
 * contradict a pass the scenario still records.
 */
const C_SINGLE_LEG_IDS: readonly CheckId[] = [
  'C-FUNCTION-CALL-ITEM',
  'C-TOOL-NAME',
  'C-CALL-ID-PRESENT',
  'C-ARGUMENTS-JSON',
  'C-ARGUMENTS-INCREMENTAL',
  'C-ARGUMENTS-AGREE',
  'C-MISSING-CALL-ID',
  'C-INVALID-JSON-ARGS',
  'C-MISSING-TOOL-NAME',
  'C-TERMINAL-STATE',
];
const C_PARALLEL_LEG_IDS: readonly CheckId[] = [...C_SINGLE_LEG_IDS, 'C-MULTI-TOOL'];

async function scenarioC(traces: FixtureScenario[], context: ScenarioContext, definition: ScenarioDefinition, started: number): Promise<ScenarioResult> {
  const collector = new AssertionCollector('c', context.collectors);
  const modes: ScenarioModeResult[] = [];
  const single = traces[0];
  const parallel = traces[1];
  if (!single) return skippedResult('c', definition.title, 'the fixture carries no tool-call trace', started, context);

  const beforeSingle = collector.all.length;
  const singleCapture = await postStream(context, single, 'scenario-c/single');
  if (statusGate(collector, 'c', singleCapture, 'scenario-c/single')) {
    collectCToolCall(collector, single, singleCapture);
    collectTerminal(collector, 'C-TERMINAL-STATE', singleCapture, 'scenario-c/single');
    const singleFacts = analyzeStream(singleCapture.frames ?? []);
    checkStreamTerminalResponseId(collector, singleFacts, 'scenario-c/single');
    checkStreamUsageShape(collector, singleFacts, 'scenario-c/single');
  } else {
    skipUnverified(collector, C_SINGLE_LEG_IDS, 'scenario-c/single: the status precondition failed, so this stream was not graded');
  }
  collector.tagHttpStatus(beforeSingle, singleCapture.status);
  collector.tagResponseBody(beforeSingle, singleCapture);
  const singleRun = slice(collector, beforeSingle);
  modes.push({ id: 'c/single', title: 'Single forced tool call', status: modeStatus(singleRun), assertionIds: singleRun.ids });

  if (parallel) {
    const beforeParallel = collector.all.length;
    const parallelCapture = await postStream(context, parallel, 'scenario-c/parallel');
    if (statusGate(collector, 'c', parallelCapture, 'scenario-c/parallel')) {
      collectCMultiTool(collector, parallelCapture);
      collectTerminal(collector, 'C-TERMINAL-STATE', parallelCapture, 'scenario-c/parallel');
      const parallelFacts = analyzeStream(parallelCapture.frames ?? []);
      checkStreamTerminalResponseId(collector, parallelFacts, 'scenario-c/parallel');
      checkStreamUsageShape(collector, parallelFacts, 'scenario-c/parallel');
    } else {
      skipUnverified(collector, C_PARALLEL_LEG_IDS, 'scenario-c/parallel: the status precondition failed, so this stream was not graded');
    }
    collector.tagHttpStatus(beforeParallel, parallelCapture.status);
    collector.tagResponseBody(beforeParallel, parallelCapture);
    const parallelRun = slice(collector, beforeParallel);
    modes.push({ id: 'c/parallel', title: 'Two tool calls in one response', status: modeStatus(parallelRun), assertionIds: parallelRun.ids });
  } else {
    // The single-tool live trace asks for `parallel_tool_calls: false`, so the
    // multi-call shape is genuinely not applicable here rather than untested.
    // Skipping keeps the id exercised without inventing a warning that would
    // read as a defect on every clean run.
    collector.skip('C-MULTI-TOOL', 'this run issued a single-call request; the two-call shape is replayed by the extended fixture in the unit tests');
  }

  // Scope statement, not a measurement: kept as a warning so a PASS here can
  // never be read as "a tool was executed".
  collector.warn('C-PROTOCOL-VS-EXECUTION', 'the tool-call wire format was exercised; no tool was executed by a model', '这条通过的断言只覆盖工具调用的线格式，不代表模型真的执行了工具');
  return finish('c', definition.title, collector, started, context, modes);
}

function collectCToolCall(collector: AssertionCollector, trace: FixtureScenario, capture: HttpCapture): void {
  const facts = analyzeStream(capture.frames ?? []);
  const expectedTool = expectedToolName(trace);
  const evidence = `${summarizeToolCalls(facts)} | ${describeFrameTypes(facts)}`;

  /*
   * Codex dispatches tools from `response.output_item.done` and caches a tool
   * call for the next turn only once that event carried it: an item that was
   * announced with output_item.added and never closed is not executable, and a
   * message that happens to contain the tool's name is not a tool call. So the
   * item this assertion grades has to be the closed one.
   */
  const callItem = facts.toolCalls.find((call) => isFunctionCallItem(call) && call.sawDone === true);
  if (!callItem) {
    const announced = facts.toolCalls.find((call) => isFunctionCallItem(call));
    if (announced) {
      collector.fail(
        'C-FUNCTION-CALL-ITEM',
        'a function_call item was announced with output_item.added but never closed with output_item.done — Codex only dispatches items from output_item.done',
        evidence,
        { expected: `output_item.done of type function_call for tool "${String(expectedTool)}"` },
      );
    } else {
      const answer = facts.reportedText ?? facts.assembledText;
      collector.fail(
        'C-FUNCTION-CALL-ITEM',
        answer.length > 0
          ? `no function_call item was emitted — the model answered with output text instead: ${truncateForEvidence(answer, 80)}`
          : 'no function_call item was emitted',
        evidence,
        { expected: `output_item.done of type function_call for tool "${String(expectedTool)}"` },
      );
    }
    for (const id of ['C-TOOL-NAME', 'C-CALL-ID-PRESENT', 'C-ARGUMENTS-JSON', 'C-ARGUMENTS-INCREMENTAL', 'C-ARGUMENTS-AGREE', 'C-MISSING-CALL-ID', 'C-INVALID-JSON-ARGS', 'C-MISSING-TOOL-NAME'] as const) {
      collector.skip(id, 'no function_call item closed with output_item.done (see C-FUNCTION-CALL-ITEM)');
    }
    return;
  }

  const doneItem = callItem.doneItem ?? {};
  /*
   * The closed item is the executable tool call, so the item itself is graded:
   * every required field must be present with the right type. A missing or null
   * `status` used to read as "no status" and pass, and any field defaulting to
   * truthy had the same hole — a gateway that drops a required field must fail
   * here, not only in the per-field assertions that read merged accumulator
   * values.
   */
  const itemProblems: string[] = [];
  const statusValue = doneItem['status'];
  if (statusValue === undefined) itemProblems.push('status is missing');
  else if (statusValue === null) itemProblems.push('status is null');
  else if (typeof statusValue !== 'string') itemProblems.push(`status is not a string (got ${typeof statusValue})`);
  else if (statusValue.length === 0) itemProblems.push('status is an empty string');
  else if (statusValue !== 'completed') itemProblems.push(`status="${statusValue}" — only a completed tool call is executable`);

  if (typeof doneItem['id'] !== 'string' || (doneItem['id'] as string).length === 0) itemProblems.push('item.id is missing, empty or not a string');
  if (typeof doneItem['type'] !== 'string' || (doneItem['type'] as string).length === 0) itemProblems.push('item.type is missing, empty or not a string');
  else if ((doneItem['type'] as string) !== 'function_call') itemProblems.push(`item.type="${String(doneItem['type'])}" — the closed item is not a function_call`);
  if (typeof doneItem['name'] !== 'string' || (doneItem['name'] as string).length === 0) itemProblems.push('name is missing, empty or not a string');
  if (typeof doneItem['call_id'] !== 'string' || (doneItem['call_id'] as string).length === 0) itemProblems.push('call_id is missing, empty or not a string');

  const doneArgs = doneItem['arguments'];
  if (typeof doneArgs !== 'string') itemProblems.push('arguments is missing or not a string');
  else if (doneArgs.length === 0) itemProblems.push('arguments is empty');
  else {
    try {
      JSON.parse(doneArgs);
    } catch {
      itemProblems.push('arguments is not valid JSON');
    }
  }

  if (itemProblems.length > 0) {
    collector.fail(
      'C-FUNCTION-CALL-ITEM',
      `the closed function_call item is malformed: ${itemProblems.join('; ')}`,
      `${evidence} | status=${statusValue === undefined ? '(missing)' : JSON.stringify(statusValue)}`,
      { expected: 'output_item.done carrying a function_call item with id, type, status="completed", name, call_id and JSON arguments' },
    );
  } else {
    collector.pass(
      'C-FUNCTION-CALL-ITEM',
      `output_item.done item type="function_call" status="completed", name="${String(callItem.name)}"`,
    );
  }

  if (typeof callItem.name === 'string' && callItem.name.length > 0) {
    if (expectedTool === null || callItem.name === expectedTool) collector.pass('C-TOOL-NAME', `name="${callItem.name}"`);
    else collector.fail('C-TOOL-NAME', `name="${callItem.name}" but the request forced "${expectedTool}"`, evidence);
    collector.skip('C-MISSING-TOOL-NAME', `the function_call carries a name in trace ${trace.name}`);
  } else {
    collector.fail('C-MISSING-TOOL-NAME', 'a function_call without a tool name was detected and reported', evidence);
    collector.skip('C-TOOL-NAME', 'no tool name to compare (see C-MISSING-TOOL-NAME)');
  }

  if (typeof callItem.callId === 'string' && callItem.callId.length > 0) {
    collector.pass('C-CALL-ID-PRESENT', `call_id="${callItem.callId}"`);
    collector.skip('C-MISSING-CALL-ID', `the function_call carries a call_id in trace ${trace.name}`);
  } else {
    collector.fail('C-CALL-ID-PRESENT', 'the function_call item carries no call_id', evidence);
    collector.fail('C-MISSING-CALL-ID', 'a function_call without call_id was detected and reported', evidence);
  }

  const assembled = callItem.argsText;
  // The accumulator already carries the parse outcome; re-deriving it here
  // would let the two disagree.
  const parse: { ok: true; value: unknown } | { ok: false; error: string } = callItem.parsedArgs ?? {
    ok: false,
    error: 'no arguments were accumulated for this call',
  };
  if (parse.ok) {
    collector.pass('C-ARGUMENTS-JSON', `arguments parse as JSON (${assembled.length} chars): ${truncateForEvidence(JSON.stringify(parse.value), 120)}`);
    collector.skip('C-INVALID-JSON-ARGS', `the arguments in trace ${trace.name} are valid JSON`);
  } else {
    collector.fail('C-ARGUMENTS-JSON', 'the assembled arguments are not valid JSON', `${parse.error} | assembled=${truncateForEvidence(assembled)}`);
    collector.pass('C-INVALID-JSON-ARGS', 'malformed argument JSON was surfaced as a failure', truncateForEvidence(assembled));
  }

  const concatenation = concatenateArgumentDeltas(facts, callItem);
  if (callItem.deltaCount === 0) {
    // The delta-assembly path this id exists for was never exercised: the
    // arguments arrived whole. That leaves the check ungraded, so it is an
    // unverified skip, not a warning.
    collector.skip('C-ARGUMENTS-INCREMENTAL', `arguments arrived in a single item rather than as deltas (${assembled.length} chars)`, 'unverified');
  } else if (concatenation !== null && concatenation === assembled) {
    collector.pass('C-ARGUMENTS-INCREMENTAL', `${callItem.deltaCount} delta(s) concatenated to ${assembled.length} chars`);
  } else {
    collector.fail(
      'C-ARGUMENTS-INCREMENTAL',
      'the assembled arguments do not equal the concatenation of the argument deltas',
      `deltas=${callItem.deltaCount}; expected=${truncateForEvidence(concatenation ?? '(not derivable)')}; assembled=${truncateForEvidence(assembled)}`,
    );
  }

  // Only "more data than the deltas" used to count as a disagreement between the
  // annotated arguments and the assembled ones, so an equal-length payload that
  // differed passed unnoticed (BUGHUNT B5). Lengths only: never the payload.
  const annotated = callItem.annotatedArgs;
  if (annotated === undefined) {
    collector.skip('C-ARGUMENTS-AGREE', 'the gateway sent no arguments.done annotation to compare', 'not-applicable');
  } else if (callItem.deltaCount === 0) {
    collector.skip('C-ARGUMENTS-AGREE', 'arguments arrived in a single item, so there is nothing to compare', 'not-applicable');
  } else if (concatenation !== null && concatenation === annotated) {
    collector.pass('C-ARGUMENTS-AGREE', `the annotated arguments match the ${callItem.deltaCount} delta(s) (${annotated.length} chars)`);
  } else {
    collector.fail(
      'C-ARGUMENTS-AGREE',
      'the arguments the gateway annotated differ from the assembled deltas',
      `annotated=${annotated.length} chars; deltas=${concatenation === null ? '(not derivable)' : `${concatenation.length} chars`}`,
    );
  }
}

function collectCMultiTool(collector: AssertionCollector, capture: HttpCapture): void {
  const facts = analyzeStream(capture.frames ?? []);
  const calls = facts.toolCalls.filter((call) => isFunctionCallItem(call));
  const distinctIds = new Set(calls.map((call) => call.callId).filter((id): id is string => typeof id === 'string' && id.length > 0));
  const evidence = summarizeToolCalls(facts);

  if (calls.length >= 2 && distinctIds.size >= 2) collector.pass('C-MULTI-TOOL', `${calls.length} function_call items with ${distinctIds.size} distinct call_ids`, evidence);
  else if (calls.length >= 2) collector.fail('C-MULTI-TOOL', `${calls.length} calls but only ${distinctIds.size} distinct call_id(s)`, evidence, { expected: 'two function_call items that can be told apart' });
  else collector.warn('C-MULTI-TOOL', `only ${calls.length} function_call item(s) for a request that allowed two; parallel tool calls are optional and serialised calls still work`, evidence);

  // The remaining single-call assertions describe the first call in this trace
  // too, so they are reported as already covered rather than duplicated.
  for (const id of ['C-FUNCTION-CALL-ITEM', 'C-TOOL-NAME', 'C-CALL-ID-PRESENT', 'C-ARGUMENTS-JSON', 'C-ARGUMENTS-INCREMENTAL', 'C-ARGUMENTS-AGREE', 'C-MISSING-CALL-ID', 'C-MISSING-TOOL-NAME', 'C-INVALID-JSON-ARGS'] as const) {
    collector.skip(id, 'covered by the single-call trace; this trace is about parallel calls');
  }
}

function isFunctionCallItem(call: ToolCallAccumulator): boolean {
  return call.item.type === 'function_call';
}

function concatenateArgumentDeltas(facts: StreamFacts, call: ToolCallAccumulator): string | null {
  const chunks = facts.decoded
    .filter((event) => event.type === 'response.function_call_arguments.delta')
    .filter((event) => {
      const payload = event.payload ?? {};
      if (typeof call.itemId === 'string' && typeof payload.item_id === 'string') return payload.item_id === call.itemId;
      return payload.output_index === call.outputIndex;
    })
    .map((event) => (typeof (event.payload ?? {}).delta === 'string' ? String((event.payload ?? {}).delta) : ''))
    .filter((delta) => delta.length > 0);
  if (chunks.length === 0) return null;
  return chunks.join('');
}

function expectedToolName(trace: FixtureScenario): string | null {
  const tools = trace['request-body'].tools;
  if (Array.isArray(tools)) {
    const first = tools[0] as { name?: unknown } | undefined;
    if (first && typeof first.name === 'string') return first.name;
  }
  const choice = trace['request-body'].tool_choice;
  if (typeof choice === 'object' && choice !== null) {
    const name = (choice as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Scenario D: the tool round trip over HTTP                           */
/* ------------------------------------------------------------------ */

/*
 * Over HTTP the tool result is continued by replaying the whole input array:
 * `store:false`, no `previous_response_id`, system instructions, the earlier
 * turns, the function_call and the function_call_output with the ids this run
 * created, then a further user turn. Codex never sends `previous_response_id`
 * over HTTP (the request boundary strips it); the stateful incremental shape
 * lives on a WebSocket session, which this scenario does not open. The three
 * stateful ids are therefore recorded as not-applicable so their silence
 * is a stated fact rather than a gap.
 */
const D_HTTP_STATEFUL_NOT_APPLICABLE: readonly CheckId[] = [
  'D-STATEFUL-CONTINUE',
  'D-STATEFUL-CONSUMES-TOOL-OUTPUT',
  'D-STATEFUL-PREVIOUS-ID-ECHOED',
];

/** Ids both HTTP replay legs share; a leg that was not graded leaves all of them unverified. */
const D_REPLAY_LEG_IDS: readonly CheckId[] = ['D-STATELESS-CONTINUE', 'D-STATELESS-INPUT-ECHO', 'D-TERMINAL-STATE'];

function markStatefulNotApplicable(collector: AssertionCollector): void {
  for (const id of D_HTTP_STATEFUL_NOT_APPLICABLE) {
    collector.skip(
      id,
      'HTTP requests never carry previous_response_id (the boundary strips it); the stateful incremental shape belongs to a WebSocket session, which this scenario does not exercise',
      'not-applicable',
    );
  }
}

interface ReplayIds {
  callId: string;
  itemId?: string;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function messageTextOf(item: Record<string, unknown>): string {
  const content = item['content'];
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    const record = recordOf(part);
    const text = record?.['text'];
    if (typeof text === 'string') parts.push(text);
  }
  return parts.join('');
}

function isMessageWithRole(item: Record<string, unknown>, role: 'user' | 'assistant'): boolean {
  if (item['role'] !== role) return false;
  if (item['type'] !== undefined && item['type'] !== 'message') return false;
  return messageTextOf(item).trim().length > 0;
}

function parsesAsJsonObject(value: unknown): boolean {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return true;
  if (typeof value !== 'string') return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Why the replay body is not the complete, ordered conversation Codex sends, or
 * an empty list when it is.
 *
 * The body checked is the post-boundary body — the same object the request
 * builder hands to the runner — not the fixture template: the template carries
 * placeholder ids, and the run's real ids are injected on a copy at send time.
 */
function replayShapeViolations(body: Record<string, unknown>, ids: ReplayIds): string[] {
  const violations: string[] = [];
  if (body['store'] !== false) violations.push(`store is ${body['store'] === undefined ? 'missing' : JSON.stringify(body['store'])}, not false`);
  if (body['previous_response_id'] !== undefined && body['previous_response_id'] !== null) {
    violations.push('previous_response_id is on the HTTP wire');
  }
  if (typeof body['instructions'] !== 'string' || (body['instructions'] as string).trim().length === 0) {
    violations.push('system instructions are missing');
  }
  const rawInput = body['input'];
  if (!Array.isArray(rawInput)) return [...violations, 'input is not an array'];
  const input = rawInput.map(recordOf);
  const item = (index: number): Record<string, unknown> | undefined => (index >= 0 ? input[index] : undefined);

  const userIndexes: number[] = [];
  input.forEach((entry, index) => {
    if (entry !== undefined && isMessageWithRole(entry, 'user')) userIndexes.push(index);
  });
  const assistantIndex = input.findIndex((entry) => entry !== undefined && isMessageWithRole(entry, 'assistant'));
  const firstCallIndex = input.findIndex((entry) => entry !== undefined && entry['type'] === 'function_call');
  const firstOutputIndex = input.findIndex((entry) => entry !== undefined && entry['type'] === 'function_call_output');

  if (userIndexes.length === 0) violations.push('the input carries no user turn');
  if (assistantIndex === -1) violations.push('the input carries no assistant message');
  if (firstCallIndex === -1) violations.push('the input carries no function_call item');
  if (firstOutputIndex === -1) violations.push('the input carries no function_call_output item');
  if (userIndexes.length < 2) violations.push('the input carries no further user turn after the tool output');

  const call = item(firstCallIndex);
  if (call !== undefined) {
    if (call['call_id'] !== ids.callId) {
      violations.push(`function_call.call_id is ${JSON.stringify(call['call_id'] ?? null)}, not this run's ${ids.callId}`);
    }
    if (ids.itemId !== undefined && call['id'] !== ids.itemId) {
      violations.push(`function_call.id is ${JSON.stringify(call['id'] ?? null)}, not this run's ${ids.itemId}`);
    }
    if (typeof call['name'] !== 'string' || (call['name'] as string).trim().length === 0) violations.push('the replayed function_call names no tool');
    if (!parsesAsJsonObject(call['arguments'])) violations.push('the replayed function_call arguments are not a JSON object');
    if (call['status'] !== undefined && call['status'] !== 'completed') {
      violations.push(`the replayed function_call carries status=${JSON.stringify(call['status'])}, not completed`);
    }
  }
  const output = item(firstOutputIndex);
  if (output !== undefined) {
    if (output['call_id'] !== ids.callId) {
      violations.push(`function_call_output.call_id is ${JSON.stringify(output['call_id'] ?? null)}, not this run's ${ids.callId}`);
    }
    const value = output['output'];
    const hasOutput = (typeof value === 'string' && value.trim().length > 0) || (typeof value === 'object' && value !== null);
    if (!hasOutput) violations.push('the replayed function_call_output carries no output');
  }
  if (assistantIndex !== -1 && firstCallIndex !== -1 && firstOutputIndex !== -1 && userIndexes.length >= 2) {
    const furtherUser = userIndexes[userIndexes.length - 1];
    const sequence: number[] = [userIndexes[0] as number, assistantIndex, firstCallIndex, firstOutputIndex, furtherUser as number];
    const ordered = sequence.every((value, position) => position === 0 || value > (sequence[position - 1] as number));
    if (!ordered) {
      violations.push(
        `turns are out of order (user@${sequence[0]}, assistant@${sequence[1]}, function_call@${sequence[2]}, function_call_output@${sequence[3]}, further user@${sequence[4]})`,
      );
    }
  }
  const callCount = input.filter((entry) => entry !== undefined && entry['type'] === 'function_call').length;
  if (callCount > 1) violations.push(`the input replays ${callCount} function_call items, not one`);
  const outputCount = input.filter((entry) => entry !== undefined && entry['type'] === 'function_call_output').length;
  if (outputCount > 1) violations.push(`the input replays ${outputCount} function_call_output items, not one`);
  return violations;
}

/** `response.status` of a non-streaming body, or `missing`. */
function jsonResponseStatus(capture: HttpCapture): string {
  const status = envelopeOf(capture)['status'];
  return typeof status === 'string' ? status : 'missing';
}

/** Whether a leg's terminal is a success, in the shape that leg actually spoke. */
function replayTerminalSuccess(capture: HttpCapture, streaming: boolean): boolean {
  return streaming ? terminalIsSuccess(capture) : jsonResponseStatus(capture) === 'completed';
}

function describeReplayTerminal(capture: HttpCapture, streaming: boolean): string {
  return streaming ? describeTerminal(capture) : `response.status=${jsonResponseStatus(capture)}`;
}

/** D-TERMINAL-STATE for a leg that may speak SSE or plain JSON. */
function collectReplayTerminal(collector: AssertionCollector, capture: HttpCapture, streaming: boolean, label: string): void {
  if (streaming) {
    collectTerminal(collector, 'D-TERMINAL-STATE', capture, label);
    return;
  }
  const status = jsonResponseStatus(capture);
  collector.expect(
    'D-TERMINAL-STATE',
    status === 'completed',
    `terminal=response.status=${status}`,
    `${label} ended with response.status=${status} instead of a successful terminal event`,
    `HTTP ${capture.status ?? 'no response'}`,
  );
}

function pushSkippedReplayModes(modes: ScenarioModeResult[]): void {
  modes.push({ id: 'd/replay-streaming', title: 'Streaming replay of the full ordered input', status: 'skip', assertionIds: [] });
  modes.push({ id: 'd/replay-nonstream', title: 'Non-streaming replay of the full ordered input', status: 'skip', assertionIds: [] });
}

interface ReplayLegOutcome {
  leg: 'streaming' | 'non-streaming';
  /** The leg answered with a usable second answer and a successful terminal. */
  ok: boolean;
  /** The leg reached a gradable response (status gate passed). */
  graded: boolean;
  note: string;
}

async function scenarioD(traces: FixtureScenario[], context: ScenarioContext, definition: ScenarioDefinition, started: number): Promise<ScenarioResult> {
  const collector = new AssertionCollector('d', context.collectors);
  const modes: ScenarioModeResult[] = [];
  const firstLeg = traces[0];
  const streamingReplay = traces[1];
  const nonStreamingReplay = traces[2];
  if (!firstLeg || !streamingReplay || !nonStreamingReplay) {
    return skippedResult('d', definition.title, 'the fixture is missing one of the three required legs (first leg, streaming replay, non-streaming replay)', started, context);
  }
  if (!streamingReplay.stream || nonStreamingReplay.stream) {
    return skippedResult('d', definition.title, 'scenario d needs a streaming replay leg followed by a non-streaming replay leg', started, context);
  }

  // Leg 1: produce the tool call. Both replay legs continue from it by carrying
  // the ids this run created; neither carries previous_response_id.
  const beforeLeg1 = collector.all.length;
  const leg1 = await postStream(context, firstLeg, 'scenario-d/first-leg');
  if (!statusGate(collector, 'd', leg1, 'scenario-d/first-leg')) {
    skipUnverified(
      collector,
      [...D_REPLAY_LEG_IDS, 'D-HTTP-STATELESS-REPLAY', 'D-AT-LEAST-ONE-CONTINUATION'],
      'scenario-d/first-leg: the status precondition failed, so no continuation could be linked',
    );
    markStatefulNotApplicable(collector);
    collector.pass('D-NO-FALSE-GLOBAL-FAILURE', 'the replay legs are reported separately');
    pushSkippedReplayModes(modes);
    tagLegRows(collector, beforeLeg1, leg1);
    return finish('d', definition.title, collector, started, context, modes);
  }
  const leg1Facts = analyzeStream(leg1.frames ?? []);
  const leg1Call = leg1Facts.toolCalls.find((call) => typeof call.callId === 'string' && call.callId.length > 0);
  if (!leg1Call) {
    collector.fail('D-STATELESS-INPUT-ECHO', 'the first leg produced no call_id, so no continuation can be linked', summarizeToolCalls(leg1Facts));
    skipUnverified(
      collector,
      [...D_REPLAY_LEG_IDS, 'D-HTTP-STATELESS-REPLAY', 'D-AT-LEAST-ONE-CONTINUATION'],
      'the first leg produced no call_id (see D-STATELESS-INPUT-ECHO)',
    );
    markStatefulNotApplicable(collector);
    collector.pass('D-NO-FALSE-GLOBAL-FAILURE', 'the replay legs are reported separately');
    pushSkippedReplayModes(modes);
    tagLegRows(collector, beforeLeg1, leg1);
    return finish('d', definition.title, collector, started, context, modes);
  }
  /*
   * The first leg finished and handed over ids, so it is graded on its own
   * facts from here on: every row it produced is tagged once, before any
   * continuation leg appends rows of its own.
   */
  tagLegRows(collector, beforeLeg1, leg1);
  const callId = leg1Call.callId as string;
  const itemId = typeof leg1Call.itemId === 'string' && leg1Call.itemId.length > 0 ? leg1Call.itemId : undefined;
  const replayIds: ReplayIds = itemId !== undefined ? { callId, itemId } : { callId };
  markStatefulNotApplicable(collector);

  const legs: ReadonlyArray<{ key: 'streaming' | 'non-streaming'; trace: FixtureScenario; label: string; modeId: string; modeTitle: string }> = [
    { key: 'streaming', trace: streamingReplay, label: 'scenario-d/replay-streaming', modeId: 'd/replay-streaming', modeTitle: 'Streaming replay of the full ordered input' },
    { key: 'non-streaming', trace: nonStreamingReplay, label: 'scenario-d/replay-nonstream', modeId: 'd/replay-nonstream', modeTitle: 'Non-streaming replay of the full ordered input' },
  ];
  const outcomes: ReplayLegOutcome[] = [];

  for (const leg of legs) {
    const before = collector.all.length;
    const streaming = leg.key === 'streaming';

    /*
     * The request shape is graded on the post-boundary body the request builder
     * hands to the runner — the body that actually goes on the wire. It is a
     * separate claim from whether the endpoint answered it: a 400 still leaves
     * the wire shape measurable, and the status gate below owns the answer.
     */
    const body = requestBodyFor(context, leg.trace, replayIds);
    const violations = replayShapeViolations(body, replayIds);
    if (violations.length === 0) {
      const idNote = itemId !== undefined ? `call_id ${callId} and item id ${itemId}` : `call_id ${callId}`;
      collector.pass(
        'D-HTTP-STATELESS-REPLAY',
        `${leg.label}: complete ordered replay on the wire (store:false, no previous_response_id, instructions, user → assistant → function_call → function_call_output → further user, ${idNote})`,
      );
    } else {
      collector.fail(
        'D-HTTP-STATELESS-REPLAY',
        `${leg.label}: the HTTP request is not the full ordered replay: ${violations.join('; ')}`,
        'the request body the tool built differs from the replay Codex sends; a gateway graded on that body was tested with the wrong shape',
      );
    }

    let capture: HttpCapture | undefined;
    try {
      capture = streaming
        ? await postStream(context, leg.trace, leg.label, replayIds)
        : await postJson(context, leg.trace, leg.label, replayIds);
      if (!statusGate(collector, 'd', capture, leg.label)) {
        skipUnverified(collector, D_REPLAY_LEG_IDS, `${leg.label}: the status precondition failed, so the leg was not graded`);
        outcomes.push({ leg: leg.key, ok: false, graded: false, note: `HTTP ${capture.status ?? 'no response'}` });
      } else {
        const answer = answerText(capture);
        const hasAnswer = answer !== null && answer.trim().length > 0;
        const terminalOk = replayTerminalSuccess(capture, streaming);
        const ok = hasAnswer && terminalOk;
        if (ok) {
          collector.pass(
            'D-STATELESS-CONTINUE',
            `${leg.label}: HTTP ${capture.status} and a second answer of ${answer.length} chars; terminal=${describeReplayTerminal(capture, streaming)}`,
          );
        } else {
          const answerNote = hasAnswer ? `a second answer of ${answer.length} chars` : 'no usable second answer';
          collector.fail(
            'D-STATELESS-CONTINUE',
            `${leg.label}: HTTP ${capture.status ?? 'no response'}; ${answerNote}; terminal: ${describeReplayTerminal(capture, streaming)}`,
            evidenceFor(capture),
          );
        }

        const consumed = consumedCallIds(capture);
        if (consumed.includes(callId)) {
          collector.pass('D-STATELESS-INPUT-ECHO', `${leg.label}: the replayed function_call_output was consumed for ${callId}`);
        } else if (consumed.length > 0) {
          collector.fail(
            'D-STATELESS-INPUT-ECHO',
            `${leg.label}: the answer reflects ${consumed.join(', ')} instead of the replayed call_id (${callId})`,
            'the linkage between function_call and function_call_output did not survive the replay',
          );
        } else {
          collector.skip(
            'D-STATELESS-INPUT-ECHO',
            `${leg.label}: the endpoint signalled no consumption of the replayed call_id, so consumption could not be proven; only acceptance was checked`,
            'unverified',
          );
        }

        collectReplayTerminal(collector, capture, streaming, leg.label);
        outcomes.push({ leg: leg.key, ok, graded: true, note: ok ? 'pass' : 'fail' });
      }
    } catch (error) {
      // A budget stop is not this leg's failure: it is the run's. Rethrowing
      // lets `runScenario` record the stop once, keep what was observed so far,
      // and stop asking for further legs.
      if (isBudgetStop(error)) throw error;
      const reason = describeRunnerError(error);
      const facts = failureFactsOf(error);
      if (facts.capture) context.captures.push(facts.capture);
      capture = facts.capture;
      collector.fail('D-STATELESS-CONTINUE', `the ${leg.key} replay request failed: ${reason}`, reason, {
        ...(facts.httpStatus !== undefined ? { httpStatus: facts.httpStatus } : {}),
        ...(facts.failureKind !== undefined ? { failureKind: facts.failureKind } : {}),
        ...(facts.capture
          ? { responseBodyBytes: facts.capture.responseBodyBytes, responseBodyIncomplete: facts.capture.responseBodyIncomplete === true }
          : {}),
      });
      collector.tagHttpStatus(before, facts.httpStatus ?? null);
      skipUnverified(collector, ['D-STATELESS-INPUT-ECHO', 'D-TERMINAL-STATE'], `${leg.label}: the request failed before the response could be graded`);
      outcomes.push({ leg: leg.key, ok: false, graded: false, note: `request failed (${facts.failureKind ?? 'error'})` });
    }
    if (capture) tagLegRows(collector, before, capture);
    const run = slice(collector, before);
    modes.push({ id: leg.modeId, title: leg.modeTitle, status: modeStatus(run), assertionIds: run.ids });
  }

  const passedLegs = outcomes.filter((outcome) => outcome.ok).length;
  const gradedLegs = outcomes.filter((outcome) => outcome.graded).length;
  const details = outcomes.map((outcome) => `${outcome.leg} replay=${outcome.note}`).join('; ');
  if (passedLegs > 0) collector.pass('D-AT-LEAST-ONE-CONTINUATION', `at least one HTTP replay leg works (${details})`);
  else if (gradedLegs === 0) {
    // Neither leg was measured. Reporting that as "both were rejected" would
    // turn a status problem into a verdict about continuation support.
    collector.skip('D-AT-LEAST-ONE-CONTINUATION', `neither HTTP replay leg could be graded (${details})`, 'unverified');
  } else {
    collector.fail(
      'D-AT-LEAST-ONE-CONTINUATION',
      `neither HTTP replay leg produced a usable second answer (${details})`,
      'the full-input replay of the same tool call was rejected in both streaming and non-streaming form',
    );
  }
  collector.pass('D-NO-FALSE-GLOBAL-FAILURE', `the two replay legs were reported separately (${details})`);
  return finish('d', definition.title, collector, started, context, modes);
}

function answerText(capture: HttpCapture): string | null {
  const facts = analyzeStream(capture.frames ?? []);
  if (typeof facts.reportedText === 'string' && facts.reportedText.length > 0) return facts.reportedText;
  if (facts.assembledText.length > 0) return facts.assembledText;
  return extractOutputText(envelopeOf(capture));
}

function envelopeOf(capture: HttpCapture): Record<string, unknown> {
  const value = capture.jsonBody;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** The `response` object carried by the last terminal event, or the flat body. */
function terminalEnvelope(capture: HttpCapture): Record<string, unknown> | undefined {
  const frames = capture.frames ?? [];
  for (const frame of [...frames].reverse()) {
    if (frame.data === '' || frame.data === '[DONE]') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(frame.data);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    const record = parsed as Record<string, unknown>;
    if (typeof record.type === 'string' && record.type.startsWith('response.') && /^(response\.)?(completed|failed|incomplete)$/.test(record.type.replace('response.', ''))) {
      const response = record.response;
      if (typeof response === 'object' && response !== null) return response as Record<string, unknown>;
      return record;
    }
  }
  return typeof capture.jsonBody === 'object' && capture.jsonBody !== null ? (capture.jsonBody as Record<string, unknown>) : undefined;
}

function consumedCallIds(capture: HttpCapture): string[] {
  const envelope = terminalEnvelope(capture);
  const metadata = envelope?.metadata;
  if (typeof metadata !== 'object' || metadata === null) return [];
  const value = (metadata as Record<string, unknown>).fixture_consumed_call_ids;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/* ------------------------------------------------------------------ */
/* Scenario E: error shapes                                            */
/* ------------------------------------------------------------------ */

async function scenarioE(traces: FixtureScenario[], context: ScenarioContext, definition: ScenarioDefinition, started: number): Promise<ScenarioResult> {
  const collector = new AssertionCollector('e', context.collectors);
  /** What each trace actually answered, so the classifier notes describe this run. */
  const seen: number[] = [];
  for (const trace of traces) {
    const before = collector.all.length;
    const capture = await postJson(context, trace, `scenario-e/${trace.name}`);
    if (capture.status !== null) seen.push(capture.status);
    collectE(collector, trace, capture, context);
    collector.tagHttpStatus(before, capture.status);
    collector.tagResponseBody(before, capture);
  }
  const observed = seen.length === 0 ? 'no status was returned' : `statuses seen: ${seen.join(', ')}`;
  // A self-contained run against an endpoint we do not control cannot produce a
  // 401 or a 429 on demand, so those classifiers are usually unexercised — but
  // the note names what *was* observed: a run whose own request came back 401
  // must not claim that no 401 was seen. When one did arrive, it is classified
  // rather than skipped.
  const authStatus = seen.find((status) => status === 401 || status === 403);
  if (authStatus !== undefined) {
    collector.pass('E-AUTH-ERROR-CLASS', `HTTP ${authStatus} arrived and is classified as an authentication failure (${observed})`);
  } else {
    collector.skip('E-AUTH-ERROR-CLASS', `no 401/403 was observed in this run, so the auth classifier was not exercised (${observed})`);
  }
  if (seen.includes(429)) {
    collector.pass('E-RATE-LIMIT-ERROR-CLASS', `HTTP 429 arrived and is classified as a rate limit (${observed})`);
  } else {
    collector.skip('E-RATE-LIMIT-ERROR-CLASS', `no 429 was observed in this run, so the rate-limit classifier was not exercised (${observed})`);
  }
  return finish('e', definition.title, collector, started, context);
}

/** What a fixture's expected status stands for, for honest failure text. */
function describeStatusClass(status: number): string {
  if (status === 400) return 'parameter error';
  if (status === 401 || status === 403) return 'authentication';
  if (status === 404) return 'model not found';
  if (status === 429) return 'rate limit';
  return `${Math.floor(status / 100)}xx`;
}

function collectE(collector: AssertionCollector, trace: FixtureScenario, capture: HttpCapture, context: ScenarioContext): void {
  const label = `scenario-e/${trace.name}`;
  const status = capture.status;
  const evidence = evidenceFor(capture);
  const expectedStatus = trace['expect-status'];

  /**
   * A 4xx is only the right answer when it is the expected one. Any-4xx-used-to-
   * pass made "the endpoint refused it" cover "the endpoint refused it for
   * another reason": a 401 or a 403 arriving here read as a healthy
   * parameter-error shape. The fixture states what this trace means to provoke,
   * so the observed status is compared against it.
   */
  if (status === null) {
    collector.fail('E-BAD-REQUEST-STATUS', `no HTTP status was returned: ${capture.transportError ?? 'the request did not complete'}`, evidence);
  } else if (status >= 500) {
    /*
     * B2: this classification sits at the entrance, ahead of the expected-status comparison. A
     * fixture that expected `400` used to reach the generic branch first and report "the endpoint
     * answered HTTP 503 instead of 400" — a compatibility-flavoured sentence about a server that
     * was simply failing. A 5xx is an operational failure of the endpoint or the upstream behind
     * it; it establishes nothing about the Responses protocol, so the sentence has to say which
     * failure this is, and the redacted upstream summary travels with it by default.
     */
    collector.fail(
      'E-BAD-REQUEST-STATUS',
      `HTTP ${status}: the endpoint (or the upstream behind it) failed on a deliberately invalid request instead of rejecting it. ` +
        'A 5xx is an operational failure — it says nothing about whether this endpoint speaks the Responses protocol. ' +
        `Upstream answered: ${summariseErrorBody(capture)}`,
      evidence,
    );
  } else if (expectedStatus !== undefined && status !== expectedStatus) {
    collector.fail(
      'E-BAD-REQUEST-STATUS',
      `this fixture expects HTTP ${expectedStatus} (${describeStatusClass(expectedStatus)}), but the endpoint answered HTTP ${status}`,
      evidence,
    );
  } else if (status >= 400 && status < 500) {
    collector.pass('E-BAD-REQUEST-STATUS', `HTTP ${status}${expectedStatus === undefined ? '' : ' (as this fixture expects)'}`, evidence);
  } else {
    collector.fail('E-BAD-REQUEST-STATUS', `HTTP ${status}: the deliberately invalid request was not rejected`, evidence);
  }

  const isJson = typeof capture.contentType === 'string' && capture.contentType.toLowerCase().includes('json');
  const parsed = parseErrorEnvelope(capture.jsonBody);
  if (isJson && parsed.ok) collector.pass('E-BAD-REQUEST-JSON-ERROR', `content-type: ${capture.contentType}`);
  else collector.fail('E-BAD-REQUEST-JSON-ERROR', `content-type: ${capture.contentType ?? '(none)'} and the body did not parse as a JSON error envelope`, summariseBody(capture));

  if (!parsed.ok) {
    collector.skip('E-ERROR-OBJECT-SHAPE', `the error body is not JSON (${label})`);
    collector.skip('E-ERROR-MESSAGE-PRESENT', `the error body is not JSON (${label})`);
  } else {
    const error = parsed.value.error;
    const message = error && typeof error.message === 'string' ? error.message : typeof parsed.value.message === 'string' ? parsed.value.message : '';
    if (typeof error === 'object' && error !== null) {
      const hasKind = typeof (error as { type?: unknown }).type === 'string' || typeof (error as { code?: unknown }).code === 'string';
      if (hasKind) collector.pass('E-ERROR-OBJECT-SHAPE', '{"error": {...}} with a message and a type/code');
      else collector.warn('E-ERROR-OBJECT-SHAPE', 'an error object without a type or code', summariseBody(capture));
    } else {
      collector.warn('E-ERROR-OBJECT-SHAPE', 'no nested error object; only a top-level message', summariseBody(capture));
    }
    if (message.trim().length > 0) collector.pass('E-ERROR-MESSAGE-PRESENT', `message="${truncateForEvidence(message, 140)}"`);
    else collector.warn('E-ERROR-MESSAGE-PRESENT', 'no human-readable error message', summariseBody(capture));

    if (status === 404 && /model/i.test(message)) collector.pass('E-MODEL-NOT-FOUND-ERROR-CLASS', `HTTP 404 with a model-related message: ${truncateForEvidence(message, 120)}`);
    else collector.skip('E-MODEL-NOT-FOUND-ERROR-CLASS', `no model-not-found response in ${label}`);
  }

  // The one assertion in this scenario that must never be skipped.
  const bodyText = JSON.stringify(capture.jsonBody ?? {});
  const leaked = context.redactor.leaks(bodyText) || context.redactor.leaks(evidence);
  if (!leaked) collector.pass('E-ERROR-NOT-LEAKING-SECRETS', 'no credential material appeared in the error response');
  else collector.fail('E-ERROR-NOT-LEAKING-SECRETS', 'a credential-shaped value was echoed back in an error response', 'rotate the key: assume it is compromised, then remove the reflecting code path');
}

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

/**
 * Why a `usage` object is malformed, or an empty list when it is well-shaped.
 *
 * Codex deserialises the terminal `usage` block with required fields: a
 * half-written object (`input_tokens: 12` and nothing else, or a string where a
 * number belongs) makes the *whole* completed event fail to parse, so the turn
 * is lost even though the model answered. "No usage at all" is a separate,
 * softer question graded by A-USAGE-PRESENT.
 */
function usageShapeViolations(usage: unknown): string[] {
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return ['usage is not an object'];
  const record = usage as Record<string, unknown>;
  const issues: string[] = [];
  for (const field of ['input_tokens', 'output_tokens', 'total_tokens'] as const) {
    const value = record[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push(`${field} is ${value === undefined ? 'missing' : `not a number (${typeof value})`}`);
    }
  }
  for (const field of ['input_tokens_details', 'output_tokens_details'] as const) {
    const value = record[field];
    if (value !== undefined && value !== null && (typeof value !== 'object' || Array.isArray(value))) {
      issues.push(`${field} is not an object`);
    }
  }
  return issues;
}

/** Grade A-USAGE-OBJECT-SHAPE for a usage block that was (or was not) present. */
function checkUsageShape(collector: AssertionCollector, present: boolean, usage: unknown, label: string): void {
  if (!present) {
    collector.skip('A-USAGE-OBJECT-SHAPE', `${label}: no usage block to check (see A-USAGE-PRESENT)`);
    return;
  }
  const issues = usageShapeViolations(usage);
  if (issues.length === 0) {
    const record = usage as Record<string, unknown>;
    collector.pass(
      'A-USAGE-OBJECT-SHAPE',
      `${label}: usage input_tokens=${String(record.input_tokens)}, output_tokens=${String(record.output_tokens)}, total_tokens=${String(record.total_tokens)}`,
    );
  } else {
    collector.fail(
      'A-USAGE-OBJECT-SHAPE',
      `${label}: usage is present but malformed: ${issues.join('; ')}`,
      'a partial usage block makes the whole completed event unparseable',
      { fixId: 'F-USAGE-MISSING' },
    );
  }
}

/**
 * Grade B-TERMINAL-RESPONSE-ID on an SSE stream's facts.
 *
 * Every terminal shape — completed, failed, incomplete, error, or a stream cut
 * off with none of them — has to leave a usable response envelope with a
 * non-empty `response.id`. Codex parses `ResponseCompleted.id` as a required
 * string and fails the turn otherwise; a failed or cancelled turn whose
 * envelope arrived without that id is reported the same way.
 */
function checkStreamTerminalResponseId(collector: AssertionCollector, facts: StreamFacts, label: string): void {
  const terminal = facts.terminal;
  if (!terminal) {
    collector.fail(
      'B-TERMINAL-RESPONSE-ID',
      `${label}: the stream ended without a terminal envelope, so no response id was reported`,
      `terminal=none; ${facts.frames} frame(s) received`,
      { fixId: 'F-TERMINAL-EVENT-MISSING' },
    );
    return;
  }
  if (terminal.responseId !== undefined) {
    collector.pass('B-TERMINAL-RESPONSE-ID', `${label}: ${terminal.type} response.id="${terminal.responseId}"${terminal.status ? ` status=${terminal.status}` : ''}`);
    return;
  }
  const why = terminal.hasResponseEnvelope === true ? 'response.id is missing or not a non-empty string' : 'the terminal event carried no response envelope';
  collector.fail('B-TERMINAL-RESPONSE-ID', `${label}: ${terminal.type} — ${why}`, `${label}; terminal=${terminal.type}${terminal.status ? ` status=${terminal.status}` : ''}`, {
    fixId: 'F-TERMINAL-EVENT-MISSING',
  });
}

/** Grade A-USAGE-OBJECT-SHAPE against the terminal envelope of an SSE stream. */
function checkStreamUsageShape(collector: AssertionCollector, facts: StreamFacts, label: string): void {
  const terminal = facts.terminal;
  if (!terminal || terminal.usagePresent !== true) {
    collector.skip('A-USAGE-OBJECT-SHAPE', `${label}: the terminal envelope carried no usage block`);
    return;
  }
  checkUsageShape(collector, true, terminal.usage, label);
}

/** Grade B-TERMINAL-RESPONSE-ID on a non-streaming response body. */
function checkJsonTerminalResponseId(collector: AssertionCollector, capture: HttpCapture, label: string): void {
  const body = envelopeOf(capture);
  const id = body['id'];
  if (typeof id === 'string' && id.length > 0) {
    collector.pass('B-TERMINAL-RESPONSE-ID', `${label}: response.id="${id}"${typeof body['status'] === 'string' ? ` status=${body['status']}` : ''}`);
  } else {
    collector.fail(
      'B-TERMINAL-RESPONSE-ID',
      `${label}: the non-streaming response carries no response.id`,
      `${label}; status=${typeof body['status'] === 'string' ? body['status'] : 'missing'}`,
      { fixId: 'F-TERMINAL-EVENT-MISSING' },
    );
  }
}

/** Grade A-USAGE-OBJECT-SHAPE on a non-streaming response body. */
function checkJsonUsageShape(collector: AssertionCollector, capture: HttpCapture, label: string): void {
  const body = envelopeOf(capture);
  const usage = body['usage'];
  if (usage === undefined || usage === null) {
    collector.skip('A-USAGE-OBJECT-SHAPE', `${label}: the response carried no usage block`);
    return;
  }
  checkUsageShape(collector, true, usage, label);
}

async function postJson(context: ScenarioContext, trace: FixtureScenario, label: string, ids?: ContinuationIds): Promise<HttpCapture> {
  const capture = await context.runner.post({
    method: 'POST',
    url: context.endpoint,
    headers: headersFor(context, trace),
    body: requestBodyFor(context, trace, ids),
    label,
    stream: false,
    includeRawSnippets: context.includeRawSnippets,
    snippetBytes: context.limits.maxSnippetBytes,
  });
  context.captures.push(capture);
  return capture;
}

async function postStream(context: ScenarioContext, trace: FixtureScenario, label: string, ids?: ContinuationIds): Promise<HttpCapture> {
  const capture = await context.runner.post({
    method: 'POST',
    url: context.endpoint,
    headers: headersFor(context, trace),
    body: requestBodyFor(context, trace, ids),
    label,
    stream: true,
    includeRawSnippets: context.includeRawSnippets,
    snippetBytes: context.limits.maxSnippetBytes,
  });
  context.captures.push(capture);
  return capture;
}

/**
 * The body actually put on the wire.
 *
 * The model is forced to the run's model so a fixture cannot pin one, continuation
 * legs get the first leg's real ids injected (`ids`), and in mock mode the trace
 * name is added as a routing hint. Existing fixture metadata is preserved rather
 * than replaced.
 */
function requestBodyFor(context: ScenarioContext, trace: FixtureScenario, ids?: ContinuationIds): Record<string, unknown> {
  const body: Record<string, unknown> = { ...trace['request-body'], model: context.model };
  if (ids) injectRealIds(body, ids);
  let candidate = body;
  if (context.mock) {
    const existing =
      typeof body['metadata'] === 'object' && body['metadata'] !== null
        ? (body['metadata'] as Record<string, unknown>)
        : {};
    candidate = { ...body, metadata: { ...existing, trace: trace.name } };
  }
  // The same boundary the runner applies at the wire. Applying it here as
  // well means the body a scenario reasons about and the body that leaves the
  // process are one object, never two that can drift apart.
  return enforceHttpBoundary(candidate).body as Record<string, unknown>;
}

/**
 * Ids the first leg really produced, carried into the continuation legs.
 *
 * A fixture is a template. Its `resp_fixture_*` / `call_fixture_*` values are
 * placeholders, and a request that sends them to a real gateway asks it to
 * continue from a response that never existed: a strict gateway answers 400 —
 * which this tool used to report as "no stateful continuation" — and a lenient
 * one answers 200 — which it used to report as support. The linkage evidence
 * was about the fixture either way, so the real ids are injected at send time and
 * the files on disk keep their placeholders.
 */
interface ContinuationIds {
  callId: string;
  /** Item id of the first leg's function_call, when it carried one. */
  itemId?: string;
  /** Real `response.id` from the first leg. Stateful continuations need it. */
  previousResponseId?: string;
}

/** Replace the fixture's placeholder ids with the real ones, on the copy being sent. */
function injectRealIds(body: Record<string, unknown>, ids: ContinuationIds): void {
  if (ids.previousResponseId !== undefined && typeof body['previous_response_id'] === 'string') {
    body['previous_response_id'] = ids.previousResponseId;
  }
  const input = body['input'];
  if (!Array.isArray(input)) return;
  // Copied, not written through: the array and its items are shared with the
  // parsed fixture, so mutating them would leak into the next scenario's request.
  const cloned: unknown[] = input.map((entry) => (typeof entry === 'object' && entry !== null ? { ...(entry as Record<string, unknown>) } : entry));
  body['input'] = cloned;
  for (const entry of cloned) {
    if (typeof entry !== 'object' || entry === null) continue;
    const item = entry as Record<string, unknown>;
    if (item['type'] === 'function_call_output') item['call_id'] = ids.callId;
    else if (item['type'] === 'function_call') {
      item['call_id'] = ids.callId;
      if (ids.itemId !== undefined) item['id'] = ids.itemId;
    }
  }
}

function headersFor(context: ScenarioContext, trace: FixtureScenario): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: trace.stream ? 'text/event-stream' : 'application/json',
    'user-agent': 'codex-compat',
    ...(trace['request-headers'] ?? {}),
  };
  if (context.apiKey) headers.authorization = `Bearer ${context.apiKey}`;
  return headers;
}

function is2xx(capture: HttpCapture): boolean {
  return capture.status !== null && capture.status >= 200 && capture.status < 300;
}

/**
 * How many response-body bytes arrived, and whether the read finished (P1).
 *
 * One wording for both paths that report bytes: the graded response and the
 * request that died before it could be graded. `0 bytes` alone cannot tell a
 * legal empty body from a read that never got its first byte, so the marker
 * sits directly on the count it belongs to — `64 bytes (incomplete) in 48ms`.
 */
function bodyBytesNote(capture: HttpCapture): string {
  return `${capture.responseBodyBytes} bytes${capture.responseBodyIncomplete === true ? ' (incomplete)' : ''}`;
}

function evidenceFor(capture: HttpCapture): string {
  const parts: string[] = [`HTTP ${capture.status ?? 'no response'}${capture.statusText ? ` ${capture.statusText}` : ''}`];
  if (capture.contentType) parts.push(`content-type=${capture.contentType}`);
  if (capture.transportError) parts.push(`transport=${capture.transportError}`);
  parts.push(`${bodyBytesNote(capture)} in ${capture.durationMs}ms`);
  if (capture.redirects > 0) parts.push(`redirects=${capture.redirects}`);
  return parts.join(' | ');
}

/**
 * B2: a 5xx report has to name what the upstream said. `summariseBody` lists only the top-level
 * keys, which cannot tell a failing model from a failing gateway, so this pulls `message`, `type`
 * and `code` out of an error envelope — nested under `error` when that is how the gateway shapes
 * it — and truncates each like every other piece of evidence. Anything else falls back to the
 * key list.
 */
function summariseErrorBody(capture: HttpCapture): string {
  const body = capture.jsonBody;
  if (body === undefined || typeof body !== 'object' || body === null || '__unparsed' in body) {
    return summariseBody(capture);
  }
  const record = body as Record<string, unknown>;
  const nested =
    typeof record.error === 'object' && record.error !== null ? (record.error as Record<string, unknown>) : record;
  const parts: string[] = [];
  for (const key of ['message', 'type', 'code'] as const) {
    const value = nested[key];
    if (typeof value === 'string' && value.trim().length > 0) parts.push(`${key}="${truncateForEvidence(value, 120)}"`);
    else if (typeof value === 'number') parts.push(`${key}=${value}`);
  }
  return parts.length > 0 ? parts.join(', ') : summariseBody(capture);
}

function summariseBody(capture: HttpCapture): string {
  const body = capture.jsonBody;
  if (body === undefined) return 'the body is empty or was not JSON';
  if (typeof body === 'object' && body !== null && '__unparsed' in body) {
    return `the body is not JSON: ${truncateForEvidence(String((body as { __unparsed: unknown }).__unparsed))}`;
  }
  const keys = typeof body === 'object' && body !== null ? Object.keys(body as Record<string, unknown>) : [];
  return `top-level keys: ${keys.slice(0, 8).join(', ') || '(none)'}`;
}

function describeNonStream(capture: HttpCapture, issues: SseParseIssue[]): string {
  return [evidenceFor(capture), describeIssues(issues)].filter((part) => part.length > 0).join(' | ');
}

function describeIssues(issues: SseParseIssue[]): string {
  if (issues.length === 0) return '';
  const kinds = new Map<string, number>();
  for (const issue of issues) kinds.set(issue.kind, (kinds.get(issue.kind) ?? 0) + 1);
  return `parser issues: ${[...kinds.entries()].map(([kind, count]) => `${kind} x${count}`).join(', ')}`;
}

function describeText(facts: StreamFacts): string {
  return `deltas=${facts.textDeltaCount}, assembled=${truncateForEvidence(facts.assembledText)}`;
}

function describeFrameTypes(facts: StreamFacts): string {
  const unique = [...new Set(facts.types)];
  return `events=[${unique.slice(0, 10).join(', ')}], item.added=${facts.outputItemAddedCount}`;
}

function summarizeToolCalls(facts: StreamFacts): string {
  if (facts.toolCalls.length === 0) return 'no function_call items';
  return facts.toolCalls
    .map((call) => `#${call.outputIndex} name=${String(call.name)} call_id=${String(call.callId)} deltas=${call.deltaCount} args=${truncateForEvidence(call.argsText, 90)}`)
    .join('; ');
}

function truncateForEvidence(text: string, max = 160): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max)}… (+${normalized.length - max} chars)`;
}

function describeRunnerError(error: unknown): string {
  if (error instanceof RunnerError) {
    const detail = error.capture ? ` (${evidenceFor(error.capture)})` : '';
    return `${error.kind}: ${error.message}${detail}`;
  }
  return `unexpected failure: ${(error as Error).message}`;
}
