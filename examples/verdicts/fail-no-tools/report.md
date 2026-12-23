# codex-compat report

> Third-party tool. Not affiliated with OpenAI.

> **OFFLINE DEMO** — this run replayed the bundled mock endpoint, not a real gateway — the verdict describes the fixture, not any endpoint you own.

**Verdict: `NOT-READY`**

**PARTIAL** — all five scenarios executed

Protocol: `not established` · CLI: `not verified` · Evidence: `mock` · Scope: `partial` · `12` critical check(s) not applicable here (unverified)

| Capability | Status | Scenarios | What it means |
| --- | --- | --- | --- |
| Basic | `verified` | a, b | 4 conditional critical check(s) had no occasion to run; the evidence came from the bundled fake endpoint: this group shows the checker and its fixture agree, which is not evidence about a real gateway |
| Tool | `failed` | c, d | a critical check failed: C-FUNCTION-CALL-ITEM; the evidence came from the bundled fake endpoint: this group shows the checker and its fixture agree, which is not evidence about a real gateway |
| Session | `unverified` | d | no real Codex CLI session was driven, so this group rests on wire-format evidence alone; the evidence came from the bundled fake endpoint: this group shows the checker and its fixture agree, which is not evidence about a real gateway |

- the endpoint answered, but the Responses dialect is not fully met:
- C-FUNCTION-CALL-ITEM (function_call item closed) failed: no function_call item was emitted — the model answered with output text instead: I cannot call tools, so here is the answer as plain text instead of a function_c… (+4 chars) [no function_call items | events=[response.created, response.output_item.added, response.output_text.delta, response.completed], item.added=1]
- severity note: a critical check decides the verdict, so this run stops at NOT-READY — the failures above are protocol gaps rather than proof that every path is broken
- this run exercised the bundled fake server, so a positive verdict here means the checker and the fixture agree — it is not evidence about any real endpoint
- 21 assertion(s) could not be evaluated in this run: 21 conditional check(s) whose condition never occurred, 0 that should have been graded but were not; each is marked with the reason it was skipped
- all five scenarios executed
- 12 critical check(s) did not apply to this run, so they are unverified here rather than satisfied — read them as gaps in what was established, not as agreements

| Field | Value |
| --- | --- |
| Tool | codex-compat 0.2.1 |
| Generated | 2026-01-01T00:00:00.000Z |
| Model | `gpt-5-codex` |
| Endpoint | http://127.0.0.1:8790/v1/responses |
| Endpoint type | local mock/loopback endpoint over plain HTTP |
| Mode | mock (bundled fake endpoint) |
| Requests spent | 7 / 8 |
| Real Codex CLI tested | no |

Endpoint notes:

- bundled fake Responses endpoint (mode fail-no-tools); it never talks to the internet
- point a client at http://127.0.0.1:8790/v1 as its base URL

The evidence in this run can justify at most `RESPONSES-COMPATIBLE`; the reported level is `NOT-READY`.

## Scenario summary

| # | Scenario | Result | Pass | Warn | Fail | Skip | Requests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a | Non-streaming text | PASS | 11 | 0 | 0 | 1 | 1 |
| b | Streaming text | PASS | 21 | 1 | 0 | 4 | 1 |
| c | Tool call | FAIL | 3 | 1 | 1 | 10 | 1 |
| d | Tool round trip | PASS | 13 | 0 | 0 | 3 | 3 |
| e | Error shapes | PASS | 3 | 2 | 0 | 3 | 1 |
| — | **Total** | — | **51** | **4** | **1** | **21** | **7** |

77 assertions recorded. "Skip" means the check was not applicable to this endpoint and is not counted as a pass.

## Critical failures

- `C-FUNCTION-CALL-ITEM` — no function_call item was emitted — the model answered with output text instead: I cannot call tools, so here is the answer as plain text instead of a function_c… (+4 chars)

## Warnings

- `B-DONE-SENTINEL` (b) — no [DONE] sentinel
- `C-PROTOCOL-VS-EXECUTION` (c) — the tool-call wire format was exercised; no tool was executed by a model
- `E-ERROR-OBJECT-SHAPE` (e) — no nested error object; only a top-level message
- `E-ERROR-MESSAGE-PRESENT` (e) — no human-readable error message

## Suggested fixes

### `F-TOOL-PARSER-DISABLED` — Tool calls are not produced

A tool definition was sent and the tool was forced, yet no `function_call` item came back. The upstream call may simply not support tools, or the gateway stripped `tools` / `tool_choice` on the way through, or it downgraded the request to a plain completion. Check the request that actually leaves the gateway (not the one your client sent) and confirm `tools` survives.

Layer: protocol · Confidence: likely · Applies to: vLLM, SGLang, LiteLLM, one-api, new-api, self-hosted gateway · Triggered by: `C-FUNCTION-CALL-ITEM`, `C-TOOL-NAME`, `C-MISSING-TOOL-NAME`

Confidence levels: `verified` = reproduced against a real endpoint; `likely` = a known failure pattern that fits the evidence; `unverified` = plausible but not confirmed by this run.

## Scope

Tested in this run:

- a — Non-streaming text (12 assertion(s) over 1 request(s))
- b — Streaming text (26 assertion(s) over 1 request(s))
- c — Tool call (15 assertion(s) over 1 request(s))
- d — Tool round trip (16 assertion(s) over 3 request(s))
- e — Error shapes (8 assertion(s) over 1 request(s))

Not tested in this run:

- Gateway-side streaming shapes that only a broken server can produce (a stream with no terminal event, a lost call_id, malformed SSE framing). Those are replayed against the bundled fake endpoint, which is how the detectors themselves are verified.
- Tool execution: this tool never runs a tool, it only checks that the protocol hands a well-formed call over.
- Stateful continuation beyond the single round scenario d exercises.
- Long-context, truncation and token-limit behaviour: responses are judged by shape, not by size.
- Authentication failures and rate limiting: those cannot be produced on demand against somebody else's endpoint, so they are modelled in the bundled fake server only.
- Endpoints other than the Responses API (Chat Completions, embeddings, Realtime) are out of scope entirely.
- DNS: the URL policy classifies the endpoint as written and never resolves it, so a hostname whose answer changes — or one that resolves into loopback or private address space — can defeat that classification. The name you pass is the name you vouch for; check the DNS answer yourself when the name is not yours.
- A real Codex CLI session. Until `codex-smoke` produces a recorded run, this report speaks about the wire format only.
- Assertion ids that did not apply to this run are recorded as not-tested segments and are never counted as passes; 0 configuration note(s) sit with the endpoint section.

## Assertion detail

### a — Non-streaming text (PASS)

Coverage: 11 pass · 0 warn · 0 fail · 1 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `A-HTTP-STATUS` | critical | PASS | HTTP 200 | HTTP 200 for scenario-a/a1-non-stream-text |
| `A-JSON-ENVELOPE` | critical | PASS | JSON object with id/object/status | object="response" |
| `A-RESPONSE-FIELDS` | warning | PASS | model and created_at present | model="gpt-5-codex", created_at=1700000000 |
| `A-OUTPUT-ITEM-TYPE` | critical | PASS | output[0].type is a known Responses item type | output[0].type="message" |
| `A-REFUSAL-OUTPUT` | warning | SKIP | refusal detected and surfaced | not applicable |
| `A-TEXT-CONTENT-TYPE` | critical | PASS | content[0].type === "output_text" | content[0].type="output_text" with a string text |
| `A-EMPTY-OUTPUT` | warning | PASS | empty output produces a warning, not a critical failure | text is 51 visible character(s) |
| `A-TEXT-NONTRAILING-WHITESPACE-OK` | warning | PASS | at least one non-whitespace character | the assistant text is non-empty |
| `A-USAGE-PRESENT` | warning | PASS | usage.input_tokens/output_tokens present | input_tokens=21, output_tokens=12 |
| `A-USAGE-OBJECT-SHAPE` | critical | PASS | usage is an object, input_tokens/output_tokens/total_tokens are numbers, details are objects or absent | scenario-a/a1-non-stream-text: usage input_tokens=21, output_tokens=12, total_tokens=33 |
| `B-TERMINAL-RESPONSE-ID` | critical | PASS | terminal event response.id is a non-empty string | scenario-a/a1-non-stream-text: response.id="resp_fixture_0001" status=completed |
| `A-ITEM-ID-STABLE` | warning | PASS | item.id is a non-empty string | every output item carries an id |

### b — Streaming text (PASS)

Coverage: 21 pass · 1 warn · 0 fail · 4 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Stream carrying the full event set (UTF-8 split across chunks) | WARN | `B-HTTP-STATUS`, `B-CONTENT-TYPE`, `B-EMPTY-STREAM`, `B-CREATED-EVENT-MISSING`, `B-FIRST-EVENT-CREATED`, `B-AT-LEAST-ONE-OUTPUT-ITEM`, `B-TERMINAL-SUCCESS`, `B-TERMINAL-RESPONSE-ID`, `A-USAGE-OBJECT-SHAPE`, `B-DELTA-ASSEMBLY`, `B-MULTI-BYTE-UTF8`, `B-INTERMEDIATE-EVENTS`, `B-DONE-SENTINEL`, `B-UNKNOWN-EVENT-TOLERATED`, `B-DUPLICATE-EVENTS`, `B-OUTPUT-ITEM-DONE`, `B-TERMINAL-CONFLICT`, `B-OUT-OF-ORDER-EVENTS`, `B-SEQ-INDEX-MONOTONIC`, `B-MULTILINE-DATA`, `B-EVENT-NAME-FIELD`, `B-TERMINAL-FAILED-SHAPE`, `B-TERMINAL-INCOMPLETE-SHAPE`, `B-ERROR-EVENT-SHAPE`, `B-TRUNCATED-STREAM` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `B-HTTP-STATUS` | critical | PASS | HTTP 200 for each transcript | HTTP 200 for scenario-b/full-events |
| `B-CONTENT-TYPE` | critical | PASS | content-type: text/event-stream | content-type: text/event-stream; charset=utf-8 |
| `B-EMPTY-STREAM` | critical | PASS | empty stream classified as failure | 18 frame(s) received |
| `B-CREATED-EVENT-MISSING` | critical | PASS | response.created observed somewhere in the stream | response.created arrived |
| `B-FIRST-EVENT-CREATED` | warning | PASS | first parsed frame is response.created | the first event is response.created |
| `B-AT-LEAST-ONE-OUTPUT-ITEM` | critical | PASS | response.output_item.added observed | output_item.added x1 |
| `B-TERMINAL-SUCCESS` | critical | PASS | response.completed after at least one output item | response.completed |
| `B-TERMINAL-RESPONSE-ID` | critical | PASS | terminal event response.id is a non-empty string | scenario-b/full-events: response.completed response.id="resp_fixture_0002" status=completed |
| `A-USAGE-OBJECT-SHAPE` | critical | PASS | usage is an object, input_tokens/output_tokens/total_tokens are numbers, details are objects or absent | scenario-b/full-events: usage input_tokens=24, output_tokens=18, total_tokens=42 |
| `B-DELTA-ASSEMBLY` | critical | PASS | delta assembly === final output text | delta assembly equals the reported text (27 chars) |
| `B-MULTI-BYTE-UTF8` | critical | PASS | no U+FFFD replacement characters | multi-byte text was reassembled with no replacement characters |
| `B-INTERMEDIATE-EVENTS` | warning | PASS | at least one optional intermediate event | response.content_part.added, response.output_text.done |
| `B-DONE-SENTINEL` | warning | WARN | sentinel recognised and not treated as an error | no [DONE] sentinel |
| `B-UNKNOWN-EVENT-TOLERATED` | warning | PASS | unknown event types do not break the stream | every event type was recognised |
| `B-DUPLICATE-EVENTS` | warning | PASS | duplicates counted and reported | no repeated events |
| `B-OUTPUT-ITEM-DONE` | critical | PASS | added → (deltas) → done exactly once → no later deltas → completed last | 1 item(s) added → done exactly once, in order, with no delta after done (1 added, 1 done) |
| `B-TERMINAL-CONFLICT` | warning | PASS | one terminal event: response.completed, response.failed, response.incomplete or error | exactly one terminal event: response.completed |
| `B-OUT-OF-ORDER-EVENTS` | warning | PASS | ordering anomaly reported | event order is consistent |
| `B-SEQ-INDEX-MONOTONIC` | warning | PASS | monotonic sequence_number | sequence_number is non-decreasing, or absent |
| `B-MULTILINE-DATA` | warning | PASS | data lines joined with " " | no multi-line data frames in this transcript |
| `B-EVENT-NAME-FIELD` | warning | PASS | event: field present on every data frame | every data frame carried an event: field |
| `B-TERMINAL-FAILED-SHAPE` | critical | SKIP | failed terminal detected with an error payload | not applicable |
| `B-TERMINAL-INCOMPLETE-SHAPE` | critical | SKIP | incomplete terminal detected | not applicable |
| `B-ERROR-EVENT-SHAPE` | critical | SKIP | error event detected | not applicable |
| `B-TRUNCATED-STREAM` | critical | SKIP | missing terminal classified as failure | not applicable |
| `B-HEARTBEAT-TOLERATED` | warning | PASS | comment frames produce no event | comment-only heartbeat frames are skipped by the parser |

### c — Tool call (FAIL)

Coverage: 3 pass · 1 warn · 1 fail · 10 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Single forced tool call | FAIL | `C-HTTP-STATUS`, `C-FUNCTION-CALL-ITEM`, `C-TOOL-NAME`, `C-CALL-ID-PRESENT`, `C-ARGUMENTS-JSON`, `C-ARGUMENTS-INCREMENTAL`, `C-ARGUMENTS-AGREE`, `C-MISSING-CALL-ID`, `C-INVALID-JSON-ARGS`, `C-MISSING-TOOL-NAME`, `C-TERMINAL-STATE`, `B-TERMINAL-RESPONSE-ID`, `A-USAGE-OBJECT-SHAPE` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `C-HTTP-STATUS` | critical | PASS | HTTP 200 for each request | HTTP 200 for scenario-c/single |
| `C-FUNCTION-CALL-ITEM` | critical | FAIL | output_item.done of type function_call for tool "get_weather" | no function_call item was emitted — the model answered with output text instead: I cannot call tools, so here is the answer as plain text instead of a function_c… (+4 chars) |
| `C-TOOL-NAME` | critical | SKIP | name === the tool forced by the fixture | not applicable |
| `C-CALL-ID-PRESENT` | critical | SKIP | non-empty call_id string | not applicable |
| `C-ARGUMENTS-JSON` | critical | SKIP | JSON.parse(arguments) succeeds | not applicable |
| `C-ARGUMENTS-INCREMENTAL` | critical | SKIP | assembled === concatenation of deltas | not applicable |
| `C-ARGUMENTS-AGREE` | warning | SKIP | annotated arguments === assembled deltas (differing lengths are reported without quoting the payload) | not applicable |
| `C-MISSING-CALL-ID` | critical | SKIP | detected as protocol failure | not applicable |
| `C-INVALID-JSON-ARGS` | critical | SKIP | JSON parse error surfaced | not applicable |
| `C-MISSING-TOOL-NAME` | critical | SKIP | detected as protocol failure | not applicable |
| `C-TERMINAL-STATE` | critical | PASS | the stream ends in response.completed | terminal=response.completed (status=completed) |
| `B-TERMINAL-RESPONSE-ID` | critical | PASS | terminal event response.id is a non-empty string | scenario-c/single: response.completed response.id="resp_fixture_notools" status=completed |
| `A-USAGE-OBJECT-SHAPE` | critical | SKIP | usage is an object, input_tokens/output_tokens/total_tokens are numbers, details are objects or absent | not applicable |
| `C-MULTI-TOOL` | warning | SKIP | two function_call items with distinct call_ids | not applicable |
| `C-PROTOCOL-VS-EXECUTION` | warning | WARN | report states that tool execution was not performed | the tool-call wire format was exercised; no tool was executed by a model |

Evidence for failures:

- `C-FUNCTION-CALL-ITEM` — no function_call items \| events=[response.created, response.output_item.added, response.output_text.delta, response.completed], item.added=1
  - body (redacted): event: response.created

### d — Tool round trip (PASS)

Coverage: 13 pass · 0 warn · 0 fail · 3 skip · 3 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Streaming replay of the full ordered input | PASS | `D-HTTP-STATELESS-REPLAY`, `D-HTTP-STATUS`, `D-STATELESS-CONTINUE`, `D-STATELESS-INPUT-ECHO`, `D-TERMINAL-STATE` |
| Non-streaming replay of the full ordered input | PASS | `D-HTTP-STATELESS-REPLAY`, `D-HTTP-STATUS`, `D-STATELESS-CONTINUE`, `D-STATELESS-INPUT-ECHO`, `D-TERMINAL-STATE` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `D-HTTP-STATUS` | critical | PASS | HTTP 200 for each leg | HTTP 200 for scenario-d/first-leg |
| `D-STATEFUL-CONTINUE` | warning | SKIP | 2xx on a stateful streaming continuation, and a second assistant answer | not applicable |
| `D-STATEFUL-CONSUMES-TOOL-OUTPUT` | warning | SKIP | request echoes the tool output and the response answers it | not applicable |
| `D-STATEFUL-PREVIOUS-ID-ECHOED` | warning | SKIP | previous_response_id reflected in the response | not applicable |
| `D-HTTP-STATELESS-REPLAY` | critical | PASS | store:false, previous_response_id absent, instructions before input, user → assistant → function_call → function_call_output → user, real ids | scenario-d/replay-streaming: complete ordered replay on the wire (store:false, no previous_response_id, instructions, user → assistant → function_call → function_call_output → further user, call_id call_fixture_0001 and item id fc_fixture_0001) |
| `D-HTTP-STATUS` | critical | PASS | HTTP 200 for each leg | HTTP 200 for scenario-d/replay-streaming |
| `D-STATELESS-CONTINUE` | warning | PASS | 2xx, a second assistant answer, and a successful terminal event | scenario-d/replay-streaming: HTTP 200 and a second answer of 31 chars; terminal=response.completed (status=completed) |
| `D-STATELESS-INPUT-ECHO` | warning | PASS | call_id preserved end to end | scenario-d/replay-streaming: the replayed function_call_output was consumed for call_fixture_0001 |
| `D-TERMINAL-STATE` | critical | PASS | the stream ends in response.completed | terminal=response.completed (status=completed) |
| `D-HTTP-STATELESS-REPLAY` | critical | PASS | store:false, previous_response_id absent, instructions before input, user → assistant → function_call → function_call_output → user, real ids | scenario-d/replay-nonstream: complete ordered replay on the wire (store:false, no previous_response_id, instructions, user → assistant → function_call → function_call_output → further user, call_id call_fixture_0001 and item id fc_fixture_0001) |
| `D-HTTP-STATUS` | critical | PASS | HTTP 200 for each leg | HTTP 200 for scenario-d/replay-nonstream |
| `D-STATELESS-CONTINUE` | warning | PASS | 2xx, a second assistant answer, and a successful terminal event | scenario-d/replay-nonstream: HTTP 200 and a second answer of 31 chars; terminal=response.status=completed |
| `D-STATELESS-INPUT-ECHO` | warning | PASS | call_id preserved end to end | scenario-d/replay-nonstream: the replayed function_call_output was consumed for call_fixture_0001 |
| `D-TERMINAL-STATE` | critical | PASS | the stream ends in response.completed | terminal=response.status=completed |
| `D-AT-LEAST-ONE-CONTINUATION` | critical | PASS | stateful OR stateless continuation passes | at least one HTTP replay leg works (streaming replay=pass; non-streaming replay=pass) |
| `D-NO-FALSE-GLOBAL-FAILURE` | critical | PASS | per-mode results reported separately | the two replay legs were reported separately (streaming replay=pass; non-streaming replay=pass) |

### e — Error shapes (PASS)

Coverage: 3 pass · 2 warn · 0 fail · 3 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `E-BAD-REQUEST-STATUS` | warning | PASS | HTTP 400-499 | HTTP 400 (as this fixture expects) |
| `E-BAD-REQUEST-JSON-ERROR` | warning | PASS | content-type json and a parseable body | content-type: application/json; charset=utf-8 |
| `E-ERROR-OBJECT-SHAPE` | warning | WARN | {"error":{"message":...,"type":...}} | no nested error object; only a top-level message |
| `E-ERROR-MESSAGE-PRESENT` | warning | WARN | non-empty error.message | no human-readable error message |
| `E-MODEL-NOT-FOUND-ERROR-CLASS` | warning | SKIP | 404 with a model-related message classified as model-not-found | not applicable |
| `E-ERROR-NOT-LEAKING-SECRETS` | critical | PASS | no key material in the error body | no credential material appeared in the error response |
| `E-AUTH-ERROR-CLASS` | warning | SKIP | 401/403 classified as auth | not applicable |
| `E-RATE-LIMIT-ERROR-CLASS` | warning | SKIP | 429 classified as rate-limit | not applicable |

---

codex-compat is an independent third-party diagnostic tool. It is not affiliated with, endorsed by, or an official product of OpenAI, and it makes no guarantee that any particular Codex feature will work against any particular endpoint. Judgements describe the model, endpoint and date recorded above only.
