# Assertion policy

Every judgement this tool makes is an assertion. An assertion has exactly one id, one level
(`critical` or `warning`), one expectation, one actual value and one evidence summary; several also
carry a fix id pointing into the remediation library.

The ids are declared once, in `CHECK_REGISTRY` in `src/validators/registry.ts`. Scenarios refer to
those ids and never construct one inline, and `AssertionCollector.resolve` throws
`unknown assertion id "<id>" used by scenario "<scenario>"` for anything that is not declared
(`src/validators/assert.ts:13-17`). That is what makes this document checkable rather than
aspirational. The registry holds 54 ids: 30 `critical` and 24 `warning`.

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

The bundled passing run demonstrates the split exactly: 38 pass, 4 warnings, 12 skipped, 0 critical
failures, verdict `RESPONSES-COMPATIBLE`. Warnings and skips did not move the verdict; they are listed
in the report under their own heading.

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

`D-...` assertions describe the two ways a client can feed a tool result back, and they are reported
independently:

- `D-STATEFUL-CONTINUE`, `D-STATEFUL-CONSUMES-TOOL-OUTPUT`, `D-STATEFUL-PREVIOUS-ID-ECHOED`: the
  `previous_response_id` style.
- `D-STATELESS-CONTINUE`, `D-STATELESS-INPUT-ECHO`: the style that replays the whole `input` array.
- `D-AT-LEAST-ONE-CONTINUATION`: "at least one continuation style works", expected as "stateful OR
  stateless continuation passes" (`src/validators/registry.ts:429-435`). One passing style is enough
  for the scenario, even when the other fails.
- `D-NO-FALSE-GLOBAL-FAILURE`: the self-check assertion, critical, statement "A failure of one
  continuation mode is not generalised into 'all tool workflows are broken'", expected "per-mode
  results reported separately" (`src/validators/registry.ts:436-442`).

`D-NO-FALSE-GLOBAL-FAILURE` is also listed in `SELF_CHECK_IDS` in `src/verdict.ts:73`. If it ever
fails, the verdict fails closed with "the checker itself reported a self-consistency failure, so no
verdict about this endpoint can be trusted", and the failure is attributed to the tool rather than to
the endpoint. A verdict must never be published from an inconsistent checker.

The consequence for a gateway that supports only one style: it loses one of the two continuation
groups, but keeps `D-AT-LEAST-ONE-CONTINUATION` and, because the two styles are reported separately,
keeps `D-NO-FALSE-GLOBAL-FAILURE` as well. The levels follow from that — `critical` is reserved for
`D-AT-LEAST-ONE-CONTINUATION` (both styles failed), `D-NO-FALSE-GLOBAL-FAILURE`, and the
reach-the-dialect ids; each style's own assertions are `warning`s, so one unsupported style is
reported inside its own mode instead of ending the verdict. `tests/verdict.test.ts` pins all three
cases — only stateful passes, only stateless passes, both fail — to exactly that behaviour.

## "We could not even reach the dialect"

Two assertion ids are the only ones that mean the tool could not reach the Responses dialect at all:
`A-HTTP-STATUS` (a plain non-streaming request that does not return 2xx) and `B-CONTENT-TYPE` (a
streaming response that does not advertise `text/event-stream`). Both are `critical`, and they are the
two ids in `UNREACHABLE_IDS` (`src/verdict.ts:70`). When one of them fails, the verdict's headline
becomes "the endpoint did not return a usable Responses response to the basic request" instead of a
protocol-gap headline. Both cases still end at `NOT-READY`; the ids decide which explanation is led
with, so that a transport problem is not reported as a dialect problem
(`src/verdict.ts:63-69`, `135-145`).

## Registry

`critical` (30):

| Id | Expected | Fix |
| --- | --- | --- |
| `A-HTTP-STATUS` | `HTTP 200` | `F-V1-RESPONSES-ROUTE` |
| `A-JSON-ENVELOPE` | JSON object with id/object/status | `F-CHAT-COMPLETIONS-ONLY` |
| `A-OUTPUT-ITEM-TYPE` | `output[0].type` is a known Responses item type | `F-ITEM-TYPES-REWRITTEN` |
| `A-TEXT-CONTENT-TYPE` | `content[0].type === "output_text"` | `F-ITEM-TYPES-REWRITTEN` |
| `B-CONTENT-TYPE` | `content-type: text/event-stream` | `F-SSE-BUFFERED` |
| `B-FIRST-EVENT-CREATED` | first parsed frame is `response.created` | `F-SSE-BUFFERED` |
| `B-AT-LEAST-ONE-OUTPUT-ITEM` | `response.output_item.added` observed | `F-OUTPUT-ITEM-DROPPED` |
| `B-TERMINAL-SUCCESS` | `response.completed` after at least one output item | `F-TERMINAL-EVENT-MISSING` |
| `B-DELTA-ASSEMBLY` | delta assembly equals the final output text | `F-SSE-BUFFERED` |
| `B-MULTI-BYTE-UTF8` | no U+FFFD replacement characters | `F-SSE-BUFFERED` |
| `B-TERMINAL-FAILED-SHAPE` | failed terminal detected with an error payload | `F-FAILED-TREATED-AS-SUCCESS` |
| `B-TERMINAL-INCOMPLETE-SHAPE` | incomplete terminal detected | `F-FAILED-TREATED-AS-SUCCESS` |
| `B-ERROR-EVENT-SHAPE` | error event detected | `F-FAILED-TREATED-AS-SUCCESS` |
| `B-TRUNCATED-STREAM` | missing terminal classified as failure | `F-TERMINAL-EVENT-MISSING` |
| `B-EMPTY-STREAM` | empty stream classified as failure | `F-TERMINAL-EVENT-MISSING` |
| `C-FUNCTION-CALL-ITEM` | output item of type `function_call` | `F-TOOL-PARSER-DISABLED` |
| `C-TOOL-NAME` | name equals the tool forced by the fixture | `F-TOOL-PARSER-DISABLED` |
| `C-CALL-ID-PRESENT` | non-empty `call_id` string | `F-CALL-ID-LOST` |
| `C-ARGUMENTS-JSON` | `JSON.parse(arguments)` succeeds | `F-ARGUMENTS-NOT-ASSEMBLED` |
| `C-ARGUMENTS-INCREMENTAL` | assembled equals the concatenation of deltas | `F-ARGUMENTS-NOT-ASSEMBLED` |
| `C-MISSING-CALL-ID` | detected as protocol failure | `F-CALL-ID-LOST` |
| `C-INVALID-JSON-ARGS` | JSON parse error surfaced | `F-ARGUMENTS-NOT-ASSEMBLED` |
| `C-MISSING-TOOL-NAME` | detected as protocol failure | `F-TOOL-PARSER-DISABLED` |
| `D-STATEFUL-CONTINUE` | 2xx and a second assistant answer | `F-PREVIOUS-RESPONSE-ID-UNAVAILABLE` |
| `D-STATEFUL-CONSUMES-TOOL-OUTPUT` | the request echoes the tool output and the response answers it | `F-FUNCTION-CALL-OUTPUT-DROPPED` |
| `D-STATELESS-CONTINUE` | 2xx and a second assistant answer | `F-FUNCTION-CALL-OUTPUT-DROPPED` |
| `D-STATELESS-INPUT-ECHO` | `call_id` preserved end to end | `F-CALL-ID-LOST` |
| `D-AT-LEAST-ONE-CONTINUATION` | stateful or stateless continuation passes | - |
| `D-NO-FALSE-GLOBAL-FAILURE` | per-mode results reported separately | - |
| `E-ERROR-NOT-LEAKING-SECRETS` | no key material in the error body | `F-ERROR-LEAKS-KEY` |

`warning` (24):

| Id | Expected |
| --- | --- |
| `A-RESPONSE-FIELDS` | `model` and `created_at` present |
| `A-TEXT-NONTRAILING-WHITESPACE-OK` | at least one non-whitespace character |
| `A-EMPTY-OUTPUT` | empty output produces a warning, not a critical failure |
| `A-REFUSAL-OUTPUT` | refusal detected and surfaced |
| `A-USAGE-PRESENT` | `usage.input_tokens`/`output_tokens` present |
| `A-ITEM-ID-STABLE` | `item.id` is a non-empty string |
| `B-DONE-SENTINEL` | sentinel recognised and not treated as an error |
| `B-MULTILINE-DATA` | `data:` lines joined with a newline |
| `B-HEARTBEAT-TOLERATED` | comment frames produce no event |
| `B-INTERMEDIATE-EVENTS` | at least one optional intermediate event |
| `B-DUPLICATE-EVENTS` | duplicates counted and reported |
| `B-OUT-OF-ORDER-EVENTS` | ordering anomaly reported |
| `B-UNKNOWN-EVENT-TOLERATED` | unknown event types do not break the stream |
| `B-SEQ-INDEX-MONOTONIC` | monotonic `sequence_number` |
| `C-MULTI-TOOL` | two `function_call` items with distinct `call_id`s |
| `C-PROTOCOL-VS-EXECUTION` | report states that tool execution was not performed |
| `D-STATEFUL-PREVIOUS-ID-ECHOED` | `previous_response_id` reflected in the response |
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
declared, and an id declared but never used (`src/validators/assert.ts:91-98`). The CLI warns when a run
emitted an id outside the registry (`src/cli.ts:273-276`). See
[adding-a-scenario.md](adding-a-scenario.md) for the registration recipe.
