import type { AppliesTo, Confidence, FixLayer, FixRecommendation } from './types.js';
import { CONNECTION_FACT_KINDS } from './verdict.js';
import type { HttpFact, HttpFactKind } from './verdict.js';

/**
 * The remediation library.
 *
 * Rules that keep this useful instead of misleading:
 *
 *  - Every entry carries a confidence. `verified` means "we have seen this
 *    failure on this stack", `likely` means "this is the usual cause of this
 *    symptom", `unverified` means "possible, not confirmed". A hint is never
 *    presented as a confirmed defect in someone else's platform.
 *  - Entries describe *observable* symptoms. "404 on /v1/responses" is a
 *    measurement; "your gateway is broken" is not.
 *  - No entry names a vendor as defective, and none of them assert that a
 *    product *does* or *does not* implement something. Compatibility moves;
 *    a report written today must not read as a permanent verdict.
 *
 * Confidence calibration note: every stack listed in `appliesTo` can be made
 * Responses-compatible. The symptoms below were reproduced against the mock
 * endpoint in this repository (see docs/how-it-works.md), so the *symptom ->
 * cause* mapping is `verified` for the mock; the vendor association is
 * `likely` at best and is labelled as such in the action text.
 */

const FIXES: FixRecommendation[] = [
  {
    id: 'F-V1-RESPONSES-ROUTE',
    title: 'The /v1/responses route is not mounted',
    action:
      'Requests reach a base URL that does not expose the Responses route: the gateway accepted the host but did not recognise the path. ' +
      'Point the CLI at the URL prefix the gateway actually mounts (usually the host root, not .../v1), and on the gateway side confirm that the ' +
      'Responses route is enabled and not shadowed by a catch-all handler. If the gateway forwards to an upstream that only speaks Chat Completions, ' +
      'fix that at the gateway rather than at the client.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'LiteLLM', 'one-api', 'new-api', 'self-hosted gateway'],
    triggeredBy: ['A-HTTP-STATUS', 'E-BAD-REQUEST-STATUS', 'E-MODEL-NOT-FOUND-ERROR-CLASS'],
  },
  {
    id: 'F-CHAT-COMPLETIONS-ONLY',
    title: 'The endpoint speaks Chat Completions, not Responses',
    action:
      'The response body is a Chat-Completions envelope (`choices[0].message`, `object: "chat.completion"`) rather than a Responses envelope ' +
      '(`output[]`, `object: "response"`). The gateway needs a Responses-compatible layer in front of the upstream, or has to route to an upstream ' +
      'that exposes the Responses API. A client cannot paper over this: the two protocols have different item types, different continuation ' +
      'semantics and different streaming events.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'LiteLLM', 'one-api', 'new-api', 'self-hosted gateway'],
    triggeredBy: ['A-JSON-ENVELOPE', 'A-OUTPUT-ITEM-TYPE', 'B-CREATED-EVENT-MISSING'],
  },
  {
    id: 'F-SSE-BUFFERED',
    title: 'The stream is buffered or reassembled before it is forwarded',
    action:
      'Streaming was requested but the response did not arrive as an SSE stream (no `text/event-stream`, no frames, or frames that only appear once ' +
      'the upstream finished). Typical causes: a proxy that buffers the upstream body before rewriting headers, an HTTP/2-to-HTTP/1 hop that coalesces ' +
      'writes, compression middleware that needs a full body, or "response middleware" that JSON-parses the stream. Forward the upstream body ' +
      'incrementally and never parse-then-reserialise a stream. Set `X-Accel-Buffering: no` when an nginx layer sits in front.',
    confidence: 'likely',
    appliesTo: ['self-hosted gateway', 'LiteLLM', 'one-api', 'new-api', 'SGLang', 'vLLM'],
    triggeredBy: ['B-CONTENT-TYPE', 'B-FIRST-EVENT-CREATED', 'B-DELTA-ASSEMBLY', 'B-MULTI-BYTE-UTF8', 'B-EMPTY-STREAM'],
  },
  {
    id: 'F-TERMINAL-EVENT-MISSING',
    title: 'The stream never reaches a terminal event',
    action:
      'Frames arrived but the stream stopped without `response.completed` (or `response.failed` / `response.incomplete`). A client waiting for a ' +
      'terminal event cannot tell success from a dropped connection, so this looks identical to a hang. In practice this is either a relay that ' +
      'drops the final frame, a gateway timeout shorter than the model latency, or a stream that is closed when the upstream socket closes.',
    confidence: 'verified',
    appliesTo: ['self-hosted gateway', 'LiteLLM', 'one-api', 'new-api'],
    triggeredBy: ['B-TERMINAL-SUCCESS', 'B-TRUNCATED-STREAM', 'B-EMPTY-STREAM'],
  },
  {
    id: 'F-FAILED-TREATED-AS-SUCCESS',
    title: 'Only the happy terminal event is understood',
    action:
      'The stream carried `response.failed`, `response.incomplete` or an `error` event, and it was not recognised as a failure. Everything except ' +
      '`response.completed` is an unsuccessful end of turn; treat it as an error, surface the payload to the caller, and do not treat a closed ' +
      'socket after an error event as a completed answer.',
    confidence: 'verified',
    appliesTo: ['self-hosted gateway', 'any Responses-compatible server'],
    triggeredBy: ['B-TERMINAL-FAILED-SHAPE', 'B-TERMINAL-INCOMPLETE-SHAPE', 'B-ERROR-EVENT-SHAPE'],
  },
  {
    id: 'F-OUTPUT-ITEM-DROPPED',
    title: 'Output items are not forwarded during streaming',
    action:
      'Deltas or text arrived but no `response.output_item.added` / `response.output_item.done` event did. Some relays forward only the text delta ' +
      'events and drop the item lifecycle events. Item events are what tell a client whether it is looking at a message, a reasoning summary, or a ' +
      'tool call, so dropping them makes tool-using sessions fail even though plain chat appears to work.',
    confidence: 'likely',
    appliesTo: ['self-hosted gateway', 'one-api', 'new-api'],
    triggeredBy: ['B-AT-LEAST-ONE-OUTPUT-ITEM', 'F-ITEM-TYPES-REWRITTEN'],
  },
  {
    id: 'F-ITEM-TYPES-REWRITTEN',
    title: 'Output item types are renamed or flattened',
    action:
      'Items in `output[]` do not carry a recognised `type` (for example a Chat-Completions-shaped `message` object, or `function` instead of ' +
      '`function_call`), or a message exposes its text outside an `output_text` content part. The item type is the contract: clients dispatch on it. ' +
      'Keep the upstream item shape intact when relaying.',
    confidence: 'likely',
    appliesTo: ['self-hosted gateway', 'LiteLLM', 'one-api', 'new-api'],
    triggeredBy: ['A-OUTPUT-ITEM-TYPE', 'A-TEXT-CONTENT-TYPE'],
  },
  {
    id: 'F-TOOL-PARSER-DISABLED',
    title: 'Tool calls are not produced',
    action:
      'A tool definition was sent and the tool was forced, yet no `function_call` item came back. The upstream call may simply not support tools, ' +
      'or the gateway stripped `tools` / `tool_choice` on the way through, or it downgraded the request to a plain completion. Check the request ' +
      'that actually leaves the gateway (not the one your client sent) and confirm `tools` survives.',
    confidence: 'likely',
    appliesTo: ['vLLM', 'SGLang', 'LiteLLM', 'one-api', 'new-api', 'self-hosted gateway'],
    triggeredBy: ['C-FUNCTION-CALL-ITEM', 'C-TOOL-NAME', 'C-MISSING-TOOL-NAME'],
  },
  {
    id: 'F-CALL-ID-LOST',
    title: 'call_id is dropped, so tool results cannot be linked',
    action:
      'A `function_call` item arrived without `call_id` (or the `call_id` did not survive the round trip). The client must send back a ' +
      '`function_call_output` carrying the same `call_id`; without it the follow-up turn has nothing to bind the tool result to, so multi-step ' +
      'tool use dies at the second turn even though the first turn looked perfect.',
    confidence: 'verified',
    appliesTo: ['self-hosted gateway', 'LiteLLM', 'one-api', 'new-api'],
    triggeredBy: ['C-CALL-ID-PRESENT', 'C-MISSING-CALL-ID', 'D-STATELESS-INPUT-ECHO'],
  },
  {
    id: 'F-ARGUMENTS-NOT-ASSEMBLED',
    title: 'Argument deltas are overwritten instead of concatenated',
    action:
      'Tool arguments arrive as `response.function_call_arguments.delta` events, and the assembled string did not equal the concatenation of those ' +
      'deltas (or it is not valid JSON). The usual bug is an implementation that assigns `arguments = delta` per event instead of appending, which ' +
      'only shows up for multi-chunk arguments — exactly the case a single short argument hides.',
    confidence: 'verified',
    appliesTo: ['self-hosted gateway', 'LiteLLM', 'one-api', 'new-api'],
    triggeredBy: ['C-ARGUMENTS-INCREMENTAL', 'C-ARGUMENTS-JSON', 'C-INVALID-JSON-ARGS'],
  },
  {
    id: 'F-PREVIOUS-RESPONSE-ID-UNAVAILABLE',
    title: 'previous_response_id is not supported',
    action:
      'The continuation turn that referenced a previous response id was rejected or could not be understood. A stateless replay of the full ' +
      '`input` array is the portable fallback: send the original `function_call` item plus its `function_call_output` again. Clients that hard-require ' +
      'server-side state will not work against a gateway that does not keep responses.',
    confidence: 'likely',
    appliesTo: ['vLLM', 'SGLang', 'LiteLLM', 'one-api', 'new-api', 'self-hosted gateway'],
    triggeredBy: ['D-STATEFUL-CONTINUE'],
  },
  {
    id: 'F-FUNCTION-CALL-OUTPUT-DROPPED',
    title: 'function_call_output is not forwarded to the upstream',
    action:
      'The continuation request carried a `function_call_output` item, the gateway accepted it, and the resulting answer shows no sign of the tool ' +
      'output being used. This is the "200 OK but the answer is irrelevant" failure: the request was acknowledged, the payload was dropped. Log the ' +
      'body the gateway sends upstream and compare it against the body it received.',
    confidence: 'verified',
    appliesTo: ['self-hosted gateway', 'LiteLLM', 'one-api', 'new-api'],
    triggeredBy: ['D-STATEFUL-CONSUMES-TOOL-OUTPUT', 'D-STATELESS-CONTINUE', 'D-AT-LEAST-ONE-CONTINUATION'],
  },
  {
    id: 'F-USAGE-MISSING',
    title: 'The usage block is missing',
    action:
      'No `usage` block was returned. This is a warning rather than a failure: Codex itself keeps working, but token accounting and cost reporting ' +
      'silently read zero. Pass the upstream `usage` through, and do not synthesise a count locally — a wrong number is worse than no number.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'self-hosted gateway', 'LiteLLM'],
    triggeredBy: ['A-USAGE-PRESENT', 'A-RESPONSE-FIELDS'],
  },
  {
    id: 'F-ERROR-SHAPE-INCONSISTENT',
    title: 'Error responses are not JSON envelopes',
    action:
      'A rejected request came back with a non-JSON body, an HTML error page, or an empty body. Automation cannot classify what it cannot parse, ' +
      'so a bad request becomes indistinguishable from an outage. Return `{"error": {"message": ..., "type": ..., "code": ...}}` with the status ' +
      'code carried through from the upstream.',
    confidence: 'likely',
    appliesTo: ['self-hosted gateway', 'one-api', 'new-api', 'LiteLLM'],
    triggeredBy: ['E-BAD-REQUEST-STATUS', 'E-BAD-REQUEST-JSON-ERROR', 'E-ERROR-OBJECT-SHAPE'],
  },
  {
    id: 'F-AUTH-CLASSIFICATION',
    title: 'Auth and rate-limit failures are not classified separately',
    action:
      'A 401/403 or a 429 was reported as a protocol failure. These are operational conditions, not incompatibilities: a run that fails this way ' +
      'has not tested the protocol at all, and the verdict should say "not ready to judge" rather than "NOT-READY". Distinguish them before any ' +
      'compatibility conclusion is drawn, and make sure a 401 body does not echo the rejected credential.',
    confidence: 'likely',
    appliesTo: ['any Responses-compatible server', 'self-hosted gateway'],
    triggeredBy: ['E-AUTH-ERROR-CLASS', 'E-RATE-LIMIT-ERROR-CLASS'],
  },
  {
    id: 'F-ERROR-LEAKS-KEY',
    title: 'An error body echoed the credential back',
    action:
      'The error response contained the API key (or the Authorization header value) that the client sent. Rotate the key: assume it is compromised, ' +
      'because it is now sitting in a log file, a bug report, or a CI transcript. Then remove the code path that reflects request headers or the ' +
      'request body verbatim into error messages.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'self-hosted gateway', 'LiteLLM', 'one-api', 'new-api'],
    triggeredBy: ['E-ERROR-NOT-LEAKING-SECRETS'],
  },
  {
    id: 'F-MODEL-ROUTING',
    title: 'The model name is not routed',
    action:
      'The gateway recognised the route but could not map the requested model to an upstream. Fix the model alias table, or pass the upstream model ' +
      'name. Codex sends its own model identifiers, so a gateway that only knows vendor names will reject every real Codex request while passing ' +
      'every hand-written test.',
    confidence: 'verified',
    appliesTo: ['LiteLLM', 'one-api', 'new-api', 'self-hosted gateway', 'vLLM', 'SGLang'],
    triggeredBy: ['E-MODEL-NOT-FOUND-ERROR-CLASS'],
  },
  {
    id: 'F-ENDPOINT-BASE-URL',
    title: 'Base URL path normalisation differs from the gateway',
    action:
      'The tool appends `/responses` to a base URL that ends in `/v1`, or leaves a `/responses` suffix alone. If the gateway mounts the route at a ' +
      'different prefix (a per-provider path, an `/openai` shim, a load-balancer rewrite), pass the exact prefix. The report prints the final URL it ' +
      'used, so compare that against the gateway routing table before changing anything else.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'LiteLLM', 'one-api', 'new-api', 'self-hosted gateway'],
    triggeredBy: ['A-HTTP-STATUS', 'E-BAD-REQUEST-STATUS'],
  },
];

export const FIXES_BY_ID: Record<string, FixRecommendation> = Object.fromEntries(FIXES.map((fix) => [fix.id, fix]));

export function allFixes(): FixRecommendation[] {
  return [...FIXES];
}

export function fixById(id: string): FixRecommendation | undefined {
  return FIXES_BY_ID[id];
}

/**
 * Select the hints that apply to a set of failed assertion ids, in a stable
 * order (most-triggered first, then by id) so two runs of the same failure
 * produce byte-identical reports.
 */
export function fixesForFailures(failedIds: string[], extra: string[] = [], suppressIds: string[] = []): FixRecommendation[] {
  const hits = new Map<string, { fix: FixRecommendation; matched: string[] }>();
  const considered = [...failedIds, ...extra];
  for (const id of considered) {
    for (const fix of FIXES) {
      if (suppressIds.includes(fix.id)) continue;
      if (!fix.triggeredBy.includes(id)) continue;
      const entry = hits.get(fix.id) ?? { fix, matched: [] };
      if (!entry.matched.includes(id)) entry.matched.push(id);
      hits.set(fix.id, entry);
    }
    const direct = FIXES_BY_ID[id];
    if (direct) {
      const entry = hits.get(direct.id) ?? { fix: direct, matched: [] };
      if (!entry.matched.includes(id)) entry.matched.push(id);
      hits.set(direct.id, entry);
    }
  }
  return [...hits.values()]
    .sort((a, b) => (b.matched.length - a.matched.length) || a.fix.id.localeCompare(b.fix.id))
    .map((entry) => entry.fix);
}

/** Machine-readable index, used by docs tests to keep the two in sync. */
export function fixIndex(): Array<{ id: string; title: string; confidence: Confidence; appliesTo: AppliesTo[]; triggeredBy: string[] }> {
  return FIXES.map((fix) => ({
    id: fix.id,
    title: fix.title,
    confidence: fix.confidence,
    appliesTo: fix.appliesTo,
    triggeredBy: fix.triggeredBy,
  }));
}

/** Which layer a recommendation speaks about; absent means `protocol` (0.2). */
export function fixLayer(fix: FixRecommendation): FixLayer {
  return fix.layer ?? 'protocol';
}

interface ConnectionFix extends FixRecommendation {
  layer: 'connection';
  triggeredByFacts: readonly HttpFactKind[];
}

/**
 * The connection-layer library (0.2).
 *
 * Same contract as `FIXES`, one layer down. A run whose failures all happened
 * below HTTP has established nothing about routes, payloads or streams, and the
 * report must not hand a reader routing advice for a wrong port — that is a
 * confident answer to a question the run never asked (DB-005). These entries are
 * therefore triggered by *facts* (`HttpFact` in `verdict.ts`) rather than by
 * assertion ids, and they are deliberately kept out of `FIXES`/`allFixes()`:
 * nothing in `CHECK_REGISTRY` can point at them, and the id-triggered library
 * promises that every entry there is reachable from a registry id
 * (tests/registry.test.ts). `connectionAdvice()` is the only way they reach a
 * report.
 *
 * Confidence calibration follows the entries above: `verified` means the symptom
 * is reproducible (here: against refusing, stalling and silent stubs in
 * tests/), and the causes are named as possibilities rather than as findings
 * about someone else's platform.
 */
const CONNECTION_FIXES: ConnectionFix[] = [
  {
    id: 'F-CONNECTION-REFUSED',
    title: 'The connection never reached HTTP',
    action:
      'No HTTP response arrived for any exchange: the connection, or the TLS handshake, did not complete. Check the host and port in the base URL, whether the ' +
      'gateway process is listening on that port, whether a firewall or the container network blocks this client, and whether a proxy is terminating TLS in ' +
      'between. A base URL naming a host that is not the gateway looks exactly like this. Because nothing answered, no routing or payload advice is offered: ' +
      'reachability is not a compatibility finding.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'self-hosted gateway'],
    triggeredBy: [],
    layer: 'connection',
    triggeredByFacts: ['transport'],
  },
  {
    id: 'F-CONNECTION-NO-ANSWER',
    title: 'The connection opened but nothing came back',
    action:
      'The request was sent and no HTTP response arrived at all, which is not the same as a refusal or a timeout: the usual causes are a proxy that accepts the ' +
      'connection and then drops the request, a gateway that closes before it writes headers, a scheme that does not match the port (http against a TLS ' +
      'listener, or the reverse), or a load balancer with no listener behind it. Compare this base URL with the address the gateway itself logs requests for, ' +
      'and re-run with a larger --timeout to tell silence apart from slowness.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'self-hosted gateway'],
    triggeredBy: [],
    layer: 'connection',
    triggeredByFacts: ['no-response'],
  },
  {
    id: 'F-CONNECTION-DEADLINE',
    title: 'The deadline expired before the endpoint answered',
    action:
      'The exchange ran out of time: --timeout bounds the whole run and --idle-timeout bounds a gap between stream frames. A gateway waiting on its upstream ' +
      'model, a proxy buffering a body before it flushes, and a network hop slower than the deadline all look like this, so the first move is to raise the ' +
      'deadline and re-run. Running one scenario at a time (--only) shows whether the time is spent in one scenario or spread across all of them.',
    confidence: 'verified',
    appliesTo: ['any Responses-compatible server', 'self-hosted gateway'],
    triggeredBy: [],
    layer: 'connection',
    triggeredByFacts: ['timeout'],
  },
];

/**
 * The connection-layer advice a set of facts justifies (0.2).
 *
 * Filtered by fact, never by wording, and returned in a stable order so two runs
 * of the same failure produce byte-identical reports. Nothing is returned when
 * nothing on the connection layer failed — the caller decides how to say that,
 * because "no connection-layer advice" is only meaningful next to the protocol
 * findings it is standing in for.
 */
export function connectionAdvice(facts: HttpFact[]): FixRecommendation[] {
  const kinds = new Set(facts.map((fact) => fact.kind));
  return [...CONNECTION_FIXES].filter((fix) => fix.triggeredByFacts.some((kind) => kinds.has(kind))).sort((a, b) => a.id.localeCompare(b.id));
}

/** The connection-layer entries, for docs, tests and `codex-compat fixes`. */
export function connectionFixIndex(): Array<{
  id: string;
  title: string;
  confidence: Confidence;
  appliesTo: AppliesTo[];
  layer: 'connection';
  triggeredByFacts: readonly HttpFactKind[];
}> {
  return CONNECTION_FIXES.map((fix) => ({
    id: fix.id,
    title: fix.title,
    confidence: fix.confidence,
    appliesTo: fix.appliesTo,
    layer: fix.layer,
    triggeredByFacts: fix.triggeredByFacts,
  }));
}

/** Whether a fact kind belongs to the connection layer (0.2). */
export function isConnectionFact(kind: HttpFactKind): boolean {
  return CONNECTION_FACT_KINDS.has(kind);
}
