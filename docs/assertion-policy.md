# Assertion policy

Every judgement this tool makes is an assertion. An assertion has exactly one id, one level
(`critical` or `warning`), one expectation, one actual value and one evidence summary; several also
carry a fix id pointing into the remediation library.

The ids are declared once, in `CHECK_REGISTRY` in `src/validators/registry.ts`. Scenarios refer to
those ids and never construct one inline, and `AssertionCollector.resolve` throws
`unknown assertion id "<id>" used by scenario "<scenario>"` for anything that is not declared
(`src/validators/assert.ts:20-24`). That is what makes this document checkable rather than
aspirational. The registry holds 68 ids: 36 `critical` and 32 `warning`. The two tables at the end of
this page are generated from the registry and pinned by `tests/docs.test.ts`, so a level change that
this page does not reflect fails the suite.

## Protocol baseline

Everything on this page is written against one snapshot of the dialect: the Responses API as the Codex
CLI drives it when a provider is configured with `wire_api = "responses"`, exercised through the model
name `gpt-5-codex`. The fixtures in `fixtures/` and the registry were written on 2026-12-17 and
2026-12-18 from that snapshot. **No assertion has been calibrated against a real gateway yet.** That
calibration is the one open external acceptance step; until it happens the levels below are opinions
backed by fixtures rather than by field data.

The event vocabulary is declared once, in `src/validators/schemas.ts`:

| Group | Members | Policy |
| --- | --- | --- |
| Known | the 21 names in `RESPONSE_EVENT_TYPES` (`src/validators/schemas.ts:103-125`) | recognised, classified, counted |
| Terminal | `response.completed`, `response.failed`, `response.incomplete`, `error` (`src/validators/schemas.ts:135`) | ends a stream; a stream that never reaches one fails `B-TRUNCATED-STREAM` |
| Optional intermediate | the nine `content_part` / `output_text.done` / `refusal` / `reasoning_summary` events (`src/validators/schemas.ts:137-147`) | may be missing; `B-INTERMEDIATE-EVENTS` records how event-light the stream was |
| Unknown | anything else | ignored, never counted as terminal, recorded by `B-UNKNOWN-EVENT-TOLERATED` |

**Required** — fatal when absent, because a Codex session cannot proceed without them: a
`text/event-stream` content type, a `response.created` event (and — as a warning rather than a requirement — that the stream opens with it), at least one
`response.output_item.added`, a terminal event, delta assembly that equals the final text, UTF-8
integrity, and — for the tool-call scenario — a `function_call` item that carries a tool name and a
`call_id` with parseable argument JSON.

**Optional** — everything else in the known list. A missing optional event costs a warning at most.

**Unknown** — never an error on its own. The policy is forward-compatible on purpose: a gateway that
invents an event this tool has never seen must not be failed for it. Two consequences follow, and the
second is why the policy is written down at all: unknown frames are counted and ignored, and a stream
made *only* of unknown frames reaches no terminal state, so it fails `B-TRUNCATED-STREAM`. Silence is
not compatibility.

## The two levels

`critical` means the failure breaks a core Codex workflow, not merely that something looks unusual. A
single failing critical assertion ends the run at `NOT-READY`, whatever else passed
(`src/verdict.ts:129-134`). The examples that define the level:

- `A-TEXT-CONTENT-TYPE`: a message item that does not expose `output_text` content parts. A client
  cannot read the answer.
- `B-TERMINAL-SUCCESS`: a stream that never reaches `response.completed`.
- `C-FUNCTION-CALL-ITEM`: a forced tool call that produces no `function_call` item. A gateway that
  cannot hand over a tool call breaks the workflow the Codex CLI depends on (`src/verdict.ts:19-22`).
- `D-AT-LEAST-ONE-CONTINUATION`: neither way of continuing a tool call works. The two continuation
  styles have `warning` assertions of their own: a gateway that supports only one of them still runs
  tool-using sessions, so an unsupported style must not end the verdict
  (`src/validators/registry.ts:390-435`).

`warning` means the difference is real but not fatal on its own. A warning is reported, counted in
`verdict.warnings`, and never decides the verdict (`src/verdict.ts:107-109`). The examples that define
the level:

- `A-RESPONSE-FIELDS`: optional envelope fields (`model`, `created_at`, `usage`) are missing.
- `B-INTERMEDIATE-EVENTS`: the stream is event-light.
- `E-ERROR-OBJECT-SHAPE`: an error body whose `error` object lacks `type`/`code`.
- `C-PROTOCOL-VS-EXECUTION`: the wire format was exercised but no tool was executed.

The bundled passing run demonstrates the split exactly: 47 pass, 4 warnings, 12 skipped, 0 critical
failures, verdict `RESPONSES-COMPATIBLE`. Warnings and skips did not move the verdict; they are listed
in the report under their own heading.

**A critical check is never a warning.** The two levels are not a slider: `warn` means "observed and
not decision-relevant", which is not a state a `critical` check may be in — the top rungs are claims
about every critical check, so a critical result filed as a warning would let a run that never
established the check read as a clean pass. Three things hold the line: `AssertionCollector.warn`
files such a call as an `unverified` skip instead of a warning (the observation moves into the
evidence, and the id then blocks the top rung); `computeVerdict` counts a critical warning arriving
from an older report or a baseline as a critical failure; and `tests/severity-guard.test.ts` scans
`src/scenarios.ts` so a new call site cannot reintroduce the pattern. A scenario that observed a real
deviation calls `fail`; one whose precondition never occurred calls `skip` with `not-applicable`.

## The four statuses

| Status | Meaning | Effect on the verdict |
| --- | --- | --- |
| `pass` | the expectation held, with the measured value as evidence | none |
| `warn` | real difference, not fatal on its own | counted, never decides |
| `fail` | the expectation did not hold | fatal when the level is `critical` |
| `skip` | the assertion did not apply to this run, with the reason recorded | none; the count is reported as "could not be evaluated" |

A skip is not a pass. Scenario e makes this explicit: a self-contained run against an endpoint we do
not control cannot produce a 401 or a 429 on demand, so `E-AUTH-ERROR-CLASS` and
`E-RATE-LIMIT-ERROR-CLASS` are skipped with that reason instead of being reported as passes. The
verdict then states how many assertions could not be evaluated (`src/verdict.ts:183-185`).

## The two rules that matter most

**(a) A missing `usage` object is a warning, never fatal.** `A-USAGE-PRESENT` is level `warning`
(`src/validators/registry.ts:150-157`) and its fix, `F-USAGE-MISSING`, says so in the action text:
"This is a warning rather than a failure: Codex itself keeps working, but token accounting and cost
reporting silently read zero" (`src/fixes.ts:162-170`). Reporting it as fatal would reject working
gateways over bookkeeping.

**(b) Missing optional intermediate events is usually a warning.** `B-INTERMEDIATE-EVENTS` is level
`warning`: the optional `response.content_part.*` and `response.output_text.done` events are nice to
have, and a gateway that streams fewer of them is still usable
(`src/validators/registry.ts:235-241`). The same reasoning covers `B-DONE-SENTINEL`,
`B-MULTILINE-DATA`, `B-HEARTBEAT-TOLERATED`, `B-DUPLICATE-EVENTS`, `B-OUT-OF-ORDER-EVENTS`,
`B-UNKNOWN-EVENT-TOLERATED` and `B-SEQ-INDEX-MONOTONIC`. None of them kills a gateway that runs and is
merely event-light. What is fatal in the streaming path is the framing and the lifecycle: the
content-type, the opening event, at least one output item, a terminal event, delta assembly and UTF-8
integrity.

## Forced tool calls: the `C-` group

`C-...` assertions are the forced-tool-call checks: they cover the `function_call` item, its tool name
and `call_id`, the assembled argument JSON, incremental argument deltas, and the optional parallel
case. Three of them intentionally describe a negative path (`negative: true` in the registry) and are
reported when the defect is present rather than when it is absent: `C-MISSING-CALL-ID`,
`C-MISSING-TOOL-NAME` and `C-INVALID-JSON-ARGS`. Their expectation is "detected as a protocol failure",
so they pass when the tool correctly reports the bad case.

`C-PROTOCOL-VS-EXECUTION` is a standing warning emitted by scenario c: "the tool-call wire format was
exercised; no tool was executed by a model". It exists so a PASS here can never be read as "a tool ran"
(`src/scenarios.ts:545-552`).

## Tool round trip: the `D-` group

`D-...` assertions describe how a client feeds a tool result back. In 0.2.1 the HTTP probe sends two
**complete replay** legs — one streaming, one non-streaming — and both are graded on the wire shape
and the answer:

- `D-HTTP-STATELESS-REPLAY` (**critical**): every HTTP replay leg is a complete, ordered replay of the
  conversation with `store: false` and no `previous_response_id` on the wire: system instructions, the
  user turn, the assistant message, the `function_call` and the `function_call_output` with the real
  ids this run created, plus a further user turn, in that order. The request boundary enforces this
  for every HTTP exit (`src/http-boundary.ts`), so a hand-written fixture body cannot smuggle the
  field onto the wire.
- `D-STATELESS-CONTINUE`, `D-STATELESS-INPUT-ECHO` (each **warning**): one leg's answer — a 2xx, a
  second assistant answer and a successful terminal event; and the replayed `call_id` preserved end to
  end. Every other leg's row stays separate, so the report shows streaming and non-streaming side by
  side.
- `D-STATEFUL-CONTINUE` (**warning**), `D-STATEFUL-CONSUMES-TOOL-OUTPUT`,
  `D-STATEFUL-PREVIOUS-ID-ECHOED`: the stateful `previous_response_id` shape. HTTP requests from Codex
  never carry the field — it is stripped at the request boundary — so these three ids are recorded as
  `skip` / `not-applicable` in the HTTP scenario; the stateful shape is the WebSocket continuation,
  not the HTTP one.
- `D-AT-LEAST-ONE-CONTINUATION` (**critical**): "at least one continuation style works", expected as
  "stateful OR stateless continuation passes". It carries the critical weight for the continuation
  path as a whole, so it fails only when neither HTTP replay leg works.
- `D-NO-FALSE-GLOBAL-FAILURE`: the self-check assertion, critical, statement "A failure of one
  continuation mode is not generalised into 'all tool workflows are broken'", expected "per-mode
  results reported separately".

A continuation leg that was attempted with real ids and answered with a non-2xx status is graded as a
**rejection** of that leg: `D-HTTP-STATUS` fails, and the leg's own rows stay `unverified` skips
because a status problem in front of them is not evidence about continuation support. The two replay
legs are alternative paths: a gateway that serves one of them keeps `D-AT-LEAST-ONE-CONTINUATION`,
and the per-leg assertions stay `warning`s.

`D-NO-FALSE-GLOBAL-FAILURE` is also listed in `SELF_CHECK_IDS` in `src/verdict.ts`. If it ever
fails, the verdict fails closed with "the checker itself reported a self-consistency failure, so no
verdict about this endpoint can be trusted", and the failure is attributed to the tool rather than to
the endpoint. A verdict must never be published from an inconsistent checker.

The critical weight sits on the replay contract itself (`D-HTTP-STATELESS-REPLAY`), the aggregate
(`D-AT-LEAST-ONE-CONTINUATION`), the self-check, and the reach-the-dialect ids; each leg's own
answer assertions are `warning`s, so one unsupported style is reported inside its own mode instead of
ending the verdict.

### WebSocket continuation matrix (not exercised by this tool)

The stateful `previous_response_id` shape belongs to Codex's WebSocket continuation, which this HTTP
probe does not open. The matrix the `D-STATEFUL-*` ids guard is:

| Case | `previous_response_id` on the wire |
| --- | --- |
| first request of a session | not sent |
| later request on the same session | sent, with the incremental items of that session |
| another session, or an id from another conversation | never reused — ids do not cross sessions |
| custom provider | off by default (`supports_websockets` defaults to false) |

Because none of these cases is a plain HTTP request, the three stateful ids are recorded as
`skip` / `not-applicable` in scenario d, and the HTTP boundary strips any non-null
`previous_response_id` before a request leaves the process.

## "We could not even reach the dialect"

A scenario that never received a response at all cannot run any of its own checks, so it reports exactly one
assertion in place of its usual set: `B-HTTP-STATUS`, `C-HTTP-STATUS`, `D-HTTP-STATUS` or `E-HTTP-STATUS`,
"the scenario can send its request", level `critical`. Scenario a needs no synthetic id of its own — it has
the real `A-HTTP-STATUS` check. The mapping from scenario to id lives in `transportFailureId()` in
`src/validators/registry.ts`, so these ids are values the catalogue declares rather than strings the
scenario builds for itself; before that was true, four of them reached real reports without appearing in
this table, and nothing in an all-mock test suite could notice.

Two assertion ids are the only ones that mean the tool could not reach the Responses dialect at all:
`A-HTTP-STATUS` (a plain non-streaming request that does not return 2xx) and `B-CONTENT-TYPE` (a
streaming response that does not advertise `text/event-stream`). Both are `critical`, and they are the
two ids in `UNREACHABLE_IDS` (`src/verdict.ts:70`). When one of them fails, the verdict's headline
becomes "the endpoint did not return a usable Responses response to the basic request" instead of a
protocol-gap headline. Both cases still end at `NOT-READY`; the ids decide which explanation is led
with, so that a transport problem is not reported as a dialect problem
(`src/verdict.ts:63-69`, `135-145`).

## Remediation library: confidence and scope

`src/fixes.ts` holds 18 fixes; each carries a `confidence` and an `appliesTo` list, and the report
prints both next to the suggestion.

- **`verified` (11)** — the defect shape was observed while the fixtures were built, and the check that
  detects it was written against that observation. It says the check is grounded in something real, not
  that the reader's gateway has the bug.
- **`likely` (7)** — the defect is characteristic of the named stack's transport, but this tool has not
  watched it happen. Reported in the same wording, so the label is what tells the two apart.
- **`unverified` (0)** — currently unused. The level exists so a fix written from documentation alone
  can be marked honestly instead of being promoted to `likely`; nothing has needed it yet.

`appliesTo` is a scope statement, not an accusation: naming LiteLLM means the fix fits the transport
shape LiteLLM is built on, not that LiteLLM is broken. The lists come from the shape of each stack — a
buffering reverse proxy, a chat-completions shim, a vLLM tool parser — and they sort the advice so a
reader starts with the fixes that match the setup they named.

No fix has been confirmed against a real deployment. The first real-endpoint run should replace this
paragraph with evidence: date, versions, and which fixes actually fired.

| Fix | Defect | Confidence | Applies to |
| --- | --- | --- | --- |
| `F-V1-RESPONSES-ROUTE` | The `/v1/responses` route is not mounted | verified | any Responses-compatible server, LiteLLM, one-api, new-api, self-hosted gateway |
| `F-CHAT-COMPLETIONS-ONLY` | The endpoint speaks Chat Completions, not Responses | verified | any Responses-compatible server, LiteLLM, one-api, new-api, self-hosted gateway |
| `F-SSE-BUFFERED` | The stream is buffered or reassembled before it is forwarded | likely | self-hosted gateway, LiteLLM, one-api, new-api, SGLang, vLLM |
| `F-TERMINAL-EVENT-MISSING` | The stream never reaches a terminal event | verified | self-hosted gateway, LiteLLM, one-api, new-api |
| `F-FAILED-TREATED-AS-SUCCESS` | Only the happy terminal event is understood | verified | self-hosted gateway, any Responses-compatible server |
| `F-OUTPUT-ITEM-DROPPED` | Output items are not forwarded during streaming | likely | self-hosted gateway, one-api, new-api |
| `F-ITEM-TYPES-REWRITTEN` | Output item types are renamed or flattened | likely | self-hosted gateway, LiteLLM, one-api, new-api |
| `F-TOOL-PARSER-DISABLED` | Tool calls are not produced | likely | vLLM, SGLang, LiteLLM, one-api, new-api, self-hosted gateway |
| `F-CALL-ID-LOST` | `call_id` is dropped, so tool results cannot be linked | verified | self-hosted gateway, LiteLLM, one-api, new-api |
| `F-ARGUMENTS-NOT-ASSEMBLED` | Argument deltas are overwritten instead of concatenated | verified | self-hosted gateway, LiteLLM, one-api, new-api |
| `F-PREVIOUS-RESPONSE-ID-UNAVAILABLE` | `previous_response_id` is not supported | likely | vLLM, SGLang, LiteLLM, one-api, new-api, self-hosted gateway |
| `F-FUNCTION-CALL-OUTPUT-DROPPED` | `function_call_output` is not forwarded to the upstream | verified | self-hosted gateway, LiteLLM, one-api, new-api |
| `F-USAGE-MISSING` | The `usage` block is missing | verified | any Responses-compatible server, self-hosted gateway, LiteLLM |
| `F-ERROR-SHAPE-INCONSISTENT` | Error responses are not JSON envelopes | likely | self-hosted gateway, one-api, new-api, LiteLLM |
| `F-AUTH-CLASSIFICATION` | Auth and rate-limit failures are not classified separately | likely | any Responses-compatible server, self-hosted gateway |
| `F-ERROR-LEAKS-KEY` | An error body echoed the credential back | verified | any Responses-compatible server, self-hosted gateway, LiteLLM, one-api, new-api |
| `F-MODEL-ROUTING` | The model name is not routed | verified | LiteLLM, one-api, new-api, self-hosted gateway, vLLM, SGLang |
| `F-ENDPOINT-BASE-URL` | Base URL path normalisation differs from the gateway | verified | any Responses-compatible server, LiteLLM, one-api, new-api, self-hosted gateway |

## Registry

`critical` (36):

| Id | Expected | Fix |
| --- | --- | --- |
| `A-HTTP-STATUS` | `HTTP 200` | `F-V1-RESPONSES-ROUTE` |
| `A-JSON-ENVELOPE` | JSON object with id/object/status | `F-CHAT-COMPLETIONS-ONLY` |
| `A-OUTPUT-ITEM-TYPE` | `output[0].type` is a known Responses item type | `F-ITEM-TYPES-REWRITTEN` |
| `A-TEXT-CONTENT-TYPE` | `content[0].type === "output_text"` | `F-ITEM-TYPES-REWRITTEN` |
| `A-USAGE-OBJECT-SHAPE` | usage is an object, input_tokens/output_tokens/total_tokens are numbers, details are objects or absent | - |
| `B-CONTENT-TYPE` | `content-type: text/event-stream` | `F-SSE-BUFFERED` |
| `B-CREATED-EVENT-MISSING` | `response.created` observed somewhere in the stream | `F-CHAT-COMPLETIONS-ONLY` |
| `B-AT-LEAST-ONE-OUTPUT-ITEM` | `response.output_item.added` observed | `F-OUTPUT-ITEM-DROPPED` |
| `B-TERMINAL-SUCCESS` | `response.completed` after at least one output item | `F-TERMINAL-EVENT-MISSING` |
| `B-DELTA-ASSEMBLY` | delta assembly equals the final output text | `F-SSE-BUFFERED` |
| `B-OUTPUT-ITEM-DONE` | added → (deltas) → done exactly once → no later deltas → completed last; one `item.id` ↔ one `output_index` per response; a known `item.type` on both sides and unchanged between them | `F-OUTPUT-ITEM-DROPPED` |
| `B-MULTI-BYTE-UTF8` | no U+FFFD replacement characters | `F-SSE-BUFFERED` |
| `B-TERMINAL-FAILED-SHAPE` | failed terminal detected with an error payload | `F-FAILED-TREATED-AS-SUCCESS` |
| `B-TERMINAL-INCOMPLETE-SHAPE` | incomplete terminal detected | `F-FAILED-TREATED-AS-SUCCESS` |
| `B-ERROR-EVENT-SHAPE` | error event detected | `F-FAILED-TREATED-AS-SUCCESS` |
| `B-TRUNCATED-STREAM` | missing terminal classified as failure | `F-TERMINAL-EVENT-MISSING` |
| `B-EMPTY-STREAM` | empty stream classified as failure | `F-TERMINAL-EVENT-MISSING` |
| `B-TERMINAL-RESPONSE-ID` | terminal event response.id is a non-empty string | `F-TERMINAL-EVENT-MISSING` |
| `C-FUNCTION-CALL-ITEM` | output_item.done item of type function_call, status completed, name/call_id/arguments present; not an output_text message | `F-TOOL-PARSER-DISABLED` |
| `C-TOOL-NAME` | name equals the tool forced by the fixture | `F-TOOL-PARSER-DISABLED` |
| `C-CALL-ID-PRESENT` | non-empty `call_id` string | `F-CALL-ID-LOST` |
| `C-ARGUMENTS-JSON` | `JSON.parse(arguments)` succeeds | `F-ARGUMENTS-NOT-ASSEMBLED` |
| `C-ARGUMENTS-INCREMENTAL` | assembled equals the concatenation of deltas | `F-ARGUMENTS-NOT-ASSEMBLED` |
| `C-MISSING-CALL-ID` | detected as protocol failure | `F-CALL-ID-LOST` |
| `C-INVALID-JSON-ARGS` | JSON parse error surfaced | `F-ARGUMENTS-NOT-ASSEMBLED` |
| `C-MISSING-TOOL-NAME` | detected as protocol failure | `F-TOOL-PARSER-DISABLED` |
| `C-TERMINAL-STATE` | the stream ends in `response.completed` | `F-FAILED-TREATED-AS-SUCCESS` |
| `D-AT-LEAST-ONE-CONTINUATION` | at least one HTTP replay leg works | - |
| `D-NO-FALSE-GLOBAL-FAILURE` | per-mode results reported separately | - |
| `D-TERMINAL-STATE` | the stream ends in `response.completed` | `F-FAILED-TREATED-AS-SUCCESS` |
| `D-HTTP-STATELESS-REPLAY` | store:false, previous_response_id absent, instructions before input, user → assistant → function_call → function_call_output → user, real ids | `F-PREVIOUS-RESPONSE-ID-UNAVAILABLE` |
| `E-ERROR-NOT-LEAKING-SECRETS` | no key material in the error body | `F-ERROR-LEAKS-KEY` |
| `B-HTTP-STATUS` | the scenario can send its request | `F-ENDPOINT-BASE-URL` |
| `C-HTTP-STATUS` | the scenario can send its request | `F-ENDPOINT-BASE-URL` |
| `D-HTTP-STATUS` | the scenario can send its request | `F-ENDPOINT-BASE-URL` |
| `E-HTTP-STATUS` | the scenario can send its request | `F-ENDPOINT-BASE-URL` |

`warning` (32):

| Id | Expected |
| --- | --- |
| `D-STATEFUL-CONTINUE` | 2xx on a stateful streaming continuation, and a second assistant answer |
| `A-RESPONSE-FIELDS` | `model` and `created_at` present |
| `A-TEXT-NONTRAILING-WHITESPACE-OK` | at least one non-whitespace character |
| `A-EMPTY-OUTPUT` | empty output produces a warning, not a critical failure |
| `A-REFUSAL-OUTPUT` | refusal detected and surfaced |
| `A-USAGE-PRESENT` | `usage.input_tokens`/`output_tokens` present |
| `A-ITEM-ID-STABLE` | `item.id` is a non-empty string |
| `B-DONE-SENTINEL` | sentinel recognised and not treated as an error |
| `B-FIRST-EVENT-CREATED` | first parsed frame is `response.created` (position only) |
| `B-MULTILINE-DATA` | `data:` lines joined with a newline |
| `B-HEARTBEAT-TOLERATED` | comment frames produce no event |
| `B-INTERMEDIATE-EVENTS` | at least one optional intermediate event |
| `B-DUPLICATE-EVENTS` | duplicates counted and reported |
| `B-OUT-OF-ORDER-EVENTS` | ordering anomaly reported |
| `B-UNKNOWN-EVENT-TOLERATED` | unknown event types do not break the stream |
| `B-SEQ-INDEX-MONOTONIC` | monotonic `sequence_number` |
| `B-EVENT-NAME-FIELD` | every data frame carries an `event:` field |
| `B-TERMINAL-CONFLICT` | exactly one terminal event, not two different endings |
| `C-MULTI-TOOL` | two `function_call` items with distinct `call_id`s |
| `C-PROTOCOL-VS-EXECUTION` | report states that tool execution was not performed |
| `C-ARGUMENTS-AGREE` | `arguments.done` matches the assembled deltas (lengths only, never the payload) |
| `D-STATEFUL-CONSUMES-TOOL-OUTPUT` | the request echoes the tool output and the response answers it |
| `D-STATEFUL-PREVIOUS-ID-ECHOED` | `previous_response_id` reflected in the response |
| `D-STATELESS-CONTINUE` | 2xx, a second assistant answer, and a successful terminal event |
| `D-STATELESS-INPUT-ECHO` | `call_id` preserved end to end |
| `E-BAD-REQUEST-STATUS` | `HTTP 400-499` |
| `E-BAD-REQUEST-JSON-ERROR` | JSON content-type and a parseable body |
| `E-ERROR-OBJECT-SHAPE` | `{"error":{"message":...,"type":...}}` |
| `E-ERROR-MESSAGE-PRESENT` | non-empty `error.message` |
| `E-AUTH-ERROR-CLASS` | 401/403 classified as auth |
| `E-RATE-LIMIT-ERROR-CLASS` | 429 classified as rate-limit |
| `E-MODEL-NOT-FOUND-ERROR-CLASS` | 404 with a model-related message classified as model-not-found |

## Adding or changing an assertion

Add the id to the `CheckId` union and to `CHECK_REGISTRY` in `src/validators/registry.ts`, then use it
from a scenario. `checkRegistryIntegrity(usedIds)` reports both directions of drift: an id used but not
declared, and an id declared but never used (`src/validators/assert.ts:98-105`). A run that emits an id the
registry does not declare **fails closed**: the CLI warns that it is doing so, the verdict becomes
`NOT-READY` with `incomplete: true` and a reason naming the id, and the process exits `2` instead of `1`.
An unregistered id means the checker's own bookkeeping broke, so the report describes that bug rather than
the endpoint and is withheld rather than published as a decided result (`src/verdict.ts`, `src/cli.ts`).
See [adding-a-scenario.md](adding-a-scenario.md) for the registration recipe.
