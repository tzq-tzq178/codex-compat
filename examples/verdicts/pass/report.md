# codex-compat report

> Third-party tool. Not affiliated with OpenAI.

> **OFFLINE DEMO** — this run replayed the bundled mock endpoint, not a real gateway — the verdict describes the fixture, not any endpoint you own.

**Verdict: `RESPONSES-COMPATIBLE`**

- every scenario completed and no critical check failed
- the protocol held in full, but no real Codex CLI session was driven, so the verdict stops one rung below CODEX-SMOKE-TESTED
- this run exercised the bundled fake server, so a positive verdict here means the checker and the fixture agree — it is not evidence about any real endpoint
- 12 assertion(s) could not be evaluated in this run; each is marked with the reason it was skipped
- all five scenarios executed

| Field | Value |
| --- | --- |
| Tool | codex-compat 1.0.0 |
| Generated | 2026-12-17T23:28:00.550Z |
| Model | `gpt-5-codex` |
| Endpoint | http://127.0.0.1:56684/v1/responses |
| Endpoint type | local mock/loopback endpoint over plain HTTP |
| Mode | mock (bundled fake endpoint) |
| Requests spent | 7 / 8 |
| Real Codex CLI tested | no |

Endpoint notes:

- bundled fake Responses endpoint (mode pass); it never talks to the internet
- point a client at http://127.0.0.1:56684/v1 as its base URL

## Scenario summary

| # | Scenario | Result | Pass | Warn | Fail | Skip | Requests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a | Non-streaming text | PASS | 9 | 0 | 0 | 1 | 1 |
| b | Streaming text | PASS | 14 | 1 | 0 | 4 | 1 |
| c | Tool call | PASS | 5 | 1 | 0 | 4 | 1 |
| d | Tool round trip | PASS | 7 | 0 | 0 | 0 | 3 |
| e | Error shapes | PASS | 3 | 2 | 0 | 3 | 1 |
| — | **Total** | — | **38** | **4** | **0** | **12** | **7** |

54 assertions recorded. "Skip" means the check was not applicable to this endpoint and is not counted as a pass.

## Warnings

- `B-DONE-SENTINEL` (b) — no [DONE] sentinel
- `C-PROTOCOL-VS-EXECUTION` (c) — the tool-call wire format was exercised; no tool was executed by a model
- `E-ERROR-OBJECT-SHAPE` (e) — no nested error object; only a top-level message
- `E-ERROR-MESSAGE-PRESENT` (e) — no human-readable error message

## Suggested fixes

_No fixes suggested: nothing in this run looked like a gateway defect._

## Scope

Tested in this run:

- a — Non-streaming text (10 assertion(s) over 1 request(s))
- b — Streaming text (19 assertion(s) over 1 request(s))
- c — Tool call (10 assertion(s) over 1 request(s))
- d — Tool round trip (7 assertion(s) over 3 request(s))
- e — Error shapes (8 assertion(s) over 1 request(s))

Not tested in this run:

- Gateway-side streaming shapes that only a broken server can produce (a stream with no terminal event, a lost call_id, malformed SSE framing). Those are replayed against the bundled fake endpoint, which is how the detectors themselves are verified.
- Tool execution: this tool never runs a tool, it only checks that the protocol hands a well-formed call over.
- Stateful continuation beyond the single round scenario d exercises.
- Long-context, truncation and token-limit behaviour: responses are judged by shape, not by size.
- Authentication failures and rate limiting: those cannot be produced on demand against somebody else's endpoint, so they are modelled in the bundled fake server only.
- Endpoints other than the Responses API (Chat Completions, embeddings, Realtime) are out of scope entirely.
- A real Codex CLI session. Until `codex-smoke` produces a recorded run, this report speaks about the wire format only.
- Assertion ids that did not apply to this run are reported as SKIP rather than as passes; 0 configuration note(s) sit with the endpoint section.

## Assertion detail

### a — Non-streaming text (PASS)

Coverage: 9 pass · 0 warn · 0 fail · 1 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `A-HTTP-STATUS` | critical | PASS | HTTP 200 | HTTP 200 |
| `A-JSON-ENVELOPE` | critical | PASS | JSON object with id/object/status | object="response" |
| `A-RESPONSE-FIELDS` | warning | PASS | model and created_at present | model="gpt-5-codex", created_at=1700000000 |
| `A-OUTPUT-ITEM-TYPE` | critical | PASS | output[0].type is a known Responses item type | output[0].type="message" |
| `A-REFUSAL-OUTPUT` | warning | SKIP | refusal detected and surfaced | not applicable |
| `A-TEXT-CONTENT-TYPE` | critical | PASS | content[0].type === "output_text" | content[0].type="output_text" with a string text |
| `A-EMPTY-OUTPUT` | warning | PASS | empty output produces a warning, not a critical failure | text is 51 visible character(s) |
| `A-TEXT-NONTRAILING-WHITESPACE-OK` | warning | PASS | at least one non-whitespace character | the assistant text is non-empty |
| `A-USAGE-PRESENT` | warning | PASS | usage.input_tokens/output_tokens present | input_tokens=21, output_tokens=12 |
| `A-ITEM-ID-STABLE` | warning | PASS | item.id is a non-empty string | every output item carries an id |

### b — Streaming text (PASS)

Coverage: 14 pass · 1 warn · 0 fail · 4 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Stream carrying the full event set (UTF-8 split across chunks) | PASS | `B-CONTENT-TYPE`, `B-EMPTY-STREAM`, `B-FIRST-EVENT-CREATED`, `B-AT-LEAST-ONE-OUTPUT-ITEM`, `B-TERMINAL-SUCCESS`, `B-DELTA-ASSEMBLY`, `B-MULTI-BYTE-UTF8`, `B-INTERMEDIATE-EVENTS`, `B-DONE-SENTINEL`, `B-UNKNOWN-EVENT-TOLERATED`, `B-DUPLICATE-EVENTS`, `B-OUT-OF-ORDER-EVENTS`, `B-SEQ-INDEX-MONOTONIC`, `B-MULTILINE-DATA`, `B-TERMINAL-FAILED-SHAPE`, `B-TERMINAL-INCOMPLETE-SHAPE`, `B-ERROR-EVENT-SHAPE`, `B-TRUNCATED-STREAM` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `B-CONTENT-TYPE` | critical | PASS | content-type: text/event-stream | content-type: text/event-stream; charset=utf-8 |
| `B-EMPTY-STREAM` | critical | PASS | empty stream classified as failure | 18 frame(s) received |
| `B-FIRST-EVENT-CREATED` | critical | PASS | first parsed frame is response.created | the first event is response.created |
| `B-AT-LEAST-ONE-OUTPUT-ITEM` | critical | PASS | response.output_item.added observed | output_item.added x1 |
| `B-TERMINAL-SUCCESS` | critical | PASS | response.completed after at least one output item | response.completed |
| `B-DELTA-ASSEMBLY` | critical | PASS | delta assembly === final output text | delta assembly equals the reported text (27 chars) |
| `B-MULTI-BYTE-UTF8` | critical | PASS | no U+FFFD replacement characters | multi-byte text was reassembled with no replacement characters |
| `B-INTERMEDIATE-EVENTS` | warning | PASS | at least one optional intermediate event | response.content_part.added, response.output_text.done |
| `B-DONE-SENTINEL` | warning | WARN | sentinel recognised and not treated as an error | no [DONE] sentinel |
| `B-UNKNOWN-EVENT-TOLERATED` | warning | PASS | unknown event types do not break the stream | every event type was recognised |
| `B-DUPLICATE-EVENTS` | warning | PASS | duplicates counted and reported | no repeated events |
| `B-OUT-OF-ORDER-EVENTS` | warning | PASS | ordering anomaly reported | event order is consistent |
| `B-SEQ-INDEX-MONOTONIC` | warning | PASS | monotonic sequence_number | sequence_number is non-decreasing, or absent |
| `B-MULTILINE-DATA` | warning | PASS | data lines joined with " " | no multi-line data frames in this transcript |
| `B-TERMINAL-FAILED-SHAPE` | critical | SKIP | failed terminal detected with an error payload | not applicable |
| `B-TERMINAL-INCOMPLETE-SHAPE` | critical | SKIP | incomplete terminal detected | not applicable |
| `B-ERROR-EVENT-SHAPE` | critical | SKIP | error event detected | not applicable |
| `B-TRUNCATED-STREAM` | critical | SKIP | missing terminal classified as failure | not applicable |
| `B-HEARTBEAT-TOLERATED` | warning | PASS | comment frames produce no event | comment-only heartbeat frames are skipped by the parser |

### c — Tool call (PASS)

Coverage: 5 pass · 1 warn · 0 fail · 4 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Single forced tool call | PASS | `C-FUNCTION-CALL-ITEM`, `C-TOOL-NAME`, `C-MISSING-TOOL-NAME`, `C-CALL-ID-PRESENT`, `C-MISSING-CALL-ID`, `C-ARGUMENTS-JSON`, `C-INVALID-JSON-ARGS`, `C-ARGUMENTS-INCREMENTAL` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `C-FUNCTION-CALL-ITEM` | critical | PASS | output item of type function_call | output item type="function_call", name="get_weather" |
| `C-TOOL-NAME` | critical | PASS | name === the tool forced by the fixture | name="get_weather" |
| `C-MISSING-TOOL-NAME` | critical | SKIP | detected as protocol failure | not applicable |
| `C-CALL-ID-PRESENT` | critical | PASS | non-empty call_id string | call_id="call_fixture_0001" |
| `C-MISSING-CALL-ID` | critical | SKIP | detected as protocol failure | not applicable |
| `C-ARGUMENTS-JSON` | critical | PASS | JSON.parse(arguments) succeeds | arguments parse as JSON (35 chars): {"city":"Beijing","unit":"celsius"} |
| `C-INVALID-JSON-ARGS` | critical | SKIP | JSON parse error surfaced | not applicable |
| `C-ARGUMENTS-INCREMENTAL` | critical | PASS | assembled === concatenation of deltas | 2 delta(s) concatenated to 35 chars |
| `C-MULTI-TOOL` | warning | SKIP | two function_call items with distinct call_ids | not applicable |
| `C-PROTOCOL-VS-EXECUTION` | warning | WARN | report states that tool execution was not performed | the tool-call wire format was exercised; no tool was executed by a model |

### d — Tool round trip (PASS)

Coverage: 7 pass · 0 warn · 0 fail · 0 skip · 3 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Continuation with previous_response_id | PASS | `D-STATEFUL-CONTINUE`, `D-STATEFUL-PREVIOUS-ID-ECHOED`, `D-STATEFUL-CONSUMES-TOOL-OUTPUT` |
| Continuation by replaying the full input array | PASS | `D-STATELESS-CONTINUE`, `D-STATELESS-INPUT-ECHO` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `D-STATEFUL-CONTINUE` | warning | PASS | 2xx and a second assistant answer | HTTP 200 and a second answer of 31 chars |
| `D-STATEFUL-PREVIOUS-ID-ECHOED` | warning | PASS | previous_response_id reflected in the response | previous_response_id="resp_fixture_0001" |
| `D-STATEFUL-CONSUMES-TOOL-OUTPUT` | warning | PASS | request echoes the tool output and the response answers it | the answer reflects the tool output for call_fixture_0001 |
| `D-STATELESS-CONTINUE` | warning | PASS | 2xx and a second assistant answer | HTTP 200 and a second answer of 31 chars |
| `D-STATELESS-INPUT-ECHO` | warning | PASS | call_id preserved end to end | the replayed function_call_output was consumed for call_fixture_0001 |
| `D-AT-LEAST-ONE-CONTINUATION` | critical | PASS | stateful OR stateless continuation passes | at least one continuation style works (previous_response_id=pass; stateless replay=pass) |
| `D-NO-FALSE-GLOBAL-FAILURE` | critical | PASS | per-mode results reported separately | the two continuation styles were reported independently (previous_response_id=pass; stateless replay=pass) |

### e — Error shapes (PASS)

Coverage: 3 pass · 2 warn · 0 fail · 3 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `E-BAD-REQUEST-STATUS` | warning | PASS | HTTP 400-499 | HTTP 400 (fixture expects 400) |
| `E-BAD-REQUEST-JSON-ERROR` | warning | PASS | content-type json and a parseable body | content-type: application/json; charset=utf-8 |
| `E-ERROR-OBJECT-SHAPE` | warning | WARN | {"error":{"message":...,"type":...}} | no nested error object; only a top-level message |
| `E-ERROR-MESSAGE-PRESENT` | warning | WARN | non-empty error.message | no human-readable error message |
| `E-MODEL-NOT-FOUND-ERROR-CLASS` | warning | SKIP | 404 with a model-related message classified as model-not-found | not applicable |
| `E-ERROR-NOT-LEAKING-SECRETS` | critical | PASS | no key material in the error body | no credential material appeared in the error response |
| `E-AUTH-ERROR-CLASS` | warning | SKIP | 401/403 classified as auth | not applicable |
| `E-RATE-LIMIT-ERROR-CLASS` | warning | SKIP | 429 classified as rate-limit | not applicable |

---

codex-compat is an independent third-party diagnostic tool. It is not affiliated with, endorsed by, or an official product of OpenAI, and it makes no guarantee that any particular Codex feature will work against any particular endpoint. Judgements describe the model, endpoint and date recorded above only.
