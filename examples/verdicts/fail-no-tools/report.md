# codex-compat report

> Third-party tool. Not affiliated with OpenAI.

> **OFFLINE DEMO** — this run replayed the bundled mock endpoint, not a real gateway — the verdict describes the fixture, not any endpoint you own.

**Verdict: `NOT-READY`**

**UNRECORDED CHECKS** — all five scenarios executed, and 1 declared check(s) — 1 of them critical — produced no record at all in this run, so nothing here says whether they hold

Protocol: `not established` · CLI: `not verified` · Evidence: `mock` · `2` critical check(s) not graded · `11` critical check(s) not applicable here (unverified)

| Capability | Status | Scenarios | What it means |
| --- | --- | --- | --- |
| Basic | `verified` | a, b | 4 conditional critical check(s) had no occasion to run; the evidence came from the bundled fake endpoint: this group shows the checker and its fixture agree, which is not evidence about a real gateway |
| Tool | `failed` | c, d | a critical check failed: C-FUNCTION-CALL-ITEM; the evidence came from the bundled fake endpoint: this group shows the checker and its fixture agree, which is not evidence about a real gateway |
| Session | `unverified` | d | the run could not grade 2 critical check(s): D-STATEFUL-CONTINUE, D-AT-LEAST-ONE-CONTINUATION; the evidence came from the bundled fake endpoint: this group shows the checker and its fixture agree, which is not evidence about a real gateway |

- the endpoint answered, but the Responses dialect is not fully met:
- C-FUNCTION-CALL-ITEM (function_call item emitted) failed: no function_call item was emitted [no function_call items | events=[response.created, response.output_item.added, response.output_text.delta, response.completed], item.added=1]
- and 2 warning-level check(s) failed as well
- severity note: a critical check decides the verdict, so this run stops at NOT-READY — the failures above are protocol gaps rather than proof that every path is broken
- this run exercised the bundled fake server, so a positive verdict here means the checker and the fixture agree — it is not evidence about any real endpoint
- 22 assertion(s) could not be evaluated in this run: 17 conditional check(s) whose condition never occurred, 5 that should have been graded but were not — the second group blocks CODEX-READY; each is marked with the reason it was skipped
- all five scenarios executed, and 1 declared check(s) — 1 of them critical — produced no record at all in this run, so nothing here says whether they hold
- 11 critical check(s) did not apply to this run, so they are unverified here rather than satisfied — read them as gaps in what was established, not as agreements

| Field | Value |
| --- | --- |
| Tool | codex-compat 0.1.6 |
| Generated | 2026-01-01T00:00:00.000Z |
| Model | `gpt-5-codex` |
| Endpoint | http://127.0.0.1:8790/v1/responses |
| Endpoint type | local mock/loopback endpoint over plain HTTP |
| Mode | mock (bundled fake endpoint) |
| Requests spent | 5 / 8 |
| Real Codex CLI tested | no |

Endpoint notes:

- bundled fake Responses endpoint (mode fail-no-tools); it never talks to the internet
- point a client at http://127.0.0.1:8790/v1 as its base URL

## Scenario summary

| # | Scenario | Result | Pass | Warn | Fail | Skip | Requests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a | Non-streaming text | PASS | 7 | 2 | 0 | 1 | 1 |
| b | Streaming text | PASS | 16 | 3 | 0 | 4 | 1 |
| c | Tool call | FAIL | 2 | 1 | 1 | 9 | 1 |
| d | Tool round trip | PASS | 2 | 0 | 1 | 5 | 1 |
| e | Error shapes | PASS | 2 | 2 | 1 | 3 | 1 |
| — | **Total** | — | **29** | **8** | **3** | **22** | **5** |

62 assertions recorded. "Skip" means the check was not applicable to this endpoint and is not counted as a pass.

## Critical failures

- `C-FUNCTION-CALL-ITEM` — no function_call item was emitted

## Warnings

- `A-RESPONSE-FIELDS` (a) — model=missing, created_at=missing
- `A-USAGE-PRESENT` (a) — no usage block
- `B-INTERMEDIATE-EVENTS` (b) — no optional intermediate events were emitted
- `B-DONE-SENTINEL` (b) — no [DONE] sentinel
- `B-OUTPUT-ITEM-DONE` (b) — 1 of 1 item(s) were never closed with output_item.done
- `C-PROTOCOL-VS-EXECUTION` (c) — the tool-call wire format was exercised; no tool was executed by a model
- `E-ERROR-OBJECT-SHAPE` (e) — no nested error object; only a top-level message
- `E-ERROR-MESSAGE-PRESENT` (e) — no human-readable error message

## Suggested fixes

### `F-CALL-ID-LOST` — call_id is dropped, so tool results cannot be linked

A `function_call` item arrived without `call_id` (or the `call_id` did not survive the round trip). The client must send back a `function_call_output` carrying the same `call_id`; without it the follow-up turn has nothing to bind the tool result to, so multi-step tool use dies at the second turn even though the first turn looked perfect.

Confidence: verified · Applies to: self-hosted gateway, LiteLLM, one-api, new-api · Triggered by: `C-CALL-ID-PRESENT`, `C-MISSING-CALL-ID`, `D-STATELESS-INPUT-ECHO`

### `F-ENDPOINT-BASE-URL` — Base URL path normalisation differs from the gateway

The tool appends `/responses` to a base URL that ends in `/v1`, or leaves a `/responses` suffix alone. If the gateway mounts the route at a different prefix (a per-provider path, an `/openai` shim, a load-balancer rewrite), pass the exact prefix. The report prints the final URL it used, so compare that against the gateway routing table before changing anything else.

Confidence: verified · Applies to: any Responses-compatible server, LiteLLM, one-api, new-api, self-hosted gateway · Triggered by: `A-HTTP-STATUS`, `E-BAD-REQUEST-STATUS`

### `F-ERROR-SHAPE-INCONSISTENT` — Error responses are not JSON envelopes

A rejected request came back with a non-JSON body, an HTML error page, or an empty body. Automation cannot classify what it cannot parse, so a bad request becomes indistinguishable from an outage. Return `{"error": {"message": ..., "type": ..., "code": ...}}` with the status code carried through from the upstream.

Confidence: likely · Applies to: self-hosted gateway, one-api, new-api, LiteLLM · Triggered by: `E-BAD-REQUEST-STATUS`, `E-BAD-REQUEST-JSON-ERROR`, `E-ERROR-OBJECT-SHAPE`

### `F-TOOL-PARSER-DISABLED` — Tool calls are not produced

A tool definition was sent and the tool was forced, yet no `function_call` item came back. The upstream call may simply not support tools, or the gateway stripped `tools` / `tool_choice` on the way through, or it downgraded the request to a plain completion. Check the request that actually leaves the gateway (not the one your client sent) and confirm `tools` survives.

Confidence: likely · Applies to: vLLM, SGLang, LiteLLM, one-api, new-api, self-hosted gateway · Triggered by: `C-FUNCTION-CALL-ITEM`, `C-TOOL-NAME`, `C-MISSING-TOOL-NAME`

### `F-V1-RESPONSES-ROUTE` — The /v1/responses route is not mounted

Requests reach a base URL that does not expose the Responses route: the gateway accepted the host but did not recognise the path. Point the CLI at the URL prefix the gateway actually mounts (usually the host root, not .../v1), and on the gateway side confirm that the Responses route is enabled and not shadowed by a catch-all handler. If the gateway forwards to an upstream that only speaks Chat Completions, fix that at the gateway rather than at the client.

Confidence: verified · Applies to: any Responses-compatible server, LiteLLM, one-api, new-api, self-hosted gateway · Triggered by: `A-HTTP-STATUS`, `E-BAD-REQUEST-STATUS`, `E-MODEL-NOT-FOUND-ERROR-CLASS`

Confidence levels: `verified` = reproduced against a real endpoint; `likely` = a known failure pattern that fits the evidence; `unverified` = plausible but not confirmed by this run.

## Scope

Tested in this run:

- a — Non-streaming text (10 assertion(s) over 1 request(s))
- b — Streaming text (23 assertion(s) over 1 request(s))
- c — Tool call (13 assertion(s) over 1 request(s))
- d — Tool round trip (8 assertion(s) over 1 request(s))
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

Coverage: 7 pass · 2 warn · 0 fail · 1 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `A-HTTP-STATUS` | critical | PASS | HTTP 200 | HTTP 200 for scenario-a/a1-non-stream-text |
| `A-JSON-ENVELOPE` | critical | PASS | JSON object with id/object/status | object="response" |
| `A-RESPONSE-FIELDS` | warning | WARN | model and created_at present | model=missing, created_at=missing |
| `A-OUTPUT-ITEM-TYPE` | critical | PASS | output[0].type is a known Responses item type | output[0].type="message" |
| `A-REFUSAL-OUTPUT` | warning | SKIP | refusal detected and surfaced | not applicable |
| `A-TEXT-CONTENT-TYPE` | critical | PASS | content[0].type === "output_text" | content[0].type="output_text" with a string text |
| `A-EMPTY-OUTPUT` | warning | PASS | empty output produces a warning, not a critical failure | text is 69 visible character(s) |
| `A-TEXT-NONTRAILING-WHITESPACE-OK` | warning | PASS | at least one non-whitespace character | the assistant text is non-empty |
| `A-USAGE-PRESENT` | warning | WARN | usage.input_tokens/output_tokens present | no usage block |
| `A-ITEM-ID-STABLE` | warning | PASS | item.id is a non-empty string | every output item carries an id |

### b — Streaming text (PASS)

Coverage: 16 pass · 3 warn · 0 fail · 4 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Stream carrying the full event set (UTF-8 split across chunks) | PASS | `B-HTTP-STATUS`, `B-CONTENT-TYPE`, `B-EMPTY-STREAM`, `B-FIRST-EVENT-CREATED`, `B-AT-LEAST-ONE-OUTPUT-ITEM`, `B-TERMINAL-SUCCESS`, `B-DELTA-ASSEMBLY`, `B-MULTI-BYTE-UTF8`, `B-INTERMEDIATE-EVENTS`, `B-DONE-SENTINEL`, `B-UNKNOWN-EVENT-TOLERATED`, `B-DUPLICATE-EVENTS`, `B-OUTPUT-ITEM-DONE`, `B-TERMINAL-CONFLICT`, `B-OUT-OF-ORDER-EVENTS`, `B-SEQ-INDEX-MONOTONIC`, `B-MULTILINE-DATA`, `B-EVENT-NAME-FIELD`, `B-TERMINAL-FAILED-SHAPE`, `B-TERMINAL-INCOMPLETE-SHAPE`, `B-ERROR-EVENT-SHAPE`, `B-TRUNCATED-STREAM` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `B-HTTP-STATUS` | critical | PASS | HTTP 200 for each transcript | HTTP 200 for scenario-b/full-events |
| `B-CONTENT-TYPE` | critical | PASS | content-type: text/event-stream | content-type: text/event-stream; charset=utf-8 |
| `B-EMPTY-STREAM` | critical | PASS | empty stream classified as failure | 4 frame(s) received |
| `B-FIRST-EVENT-CREATED` | critical | PASS | first parsed frame is response.created | the first event is response.created |
| `B-AT-LEAST-ONE-OUTPUT-ITEM` | critical | PASS | response.output_item.added observed | output_item.added x1 |
| `B-TERMINAL-SUCCESS` | critical | PASS | response.completed after at least one output item | response.completed |
| `B-DELTA-ASSEMBLY` | critical | PASS | delta assembly === final output text | delta assembly equals the reported text (84 chars) |
| `B-MULTI-BYTE-UTF8` | critical | PASS | no U+FFFD replacement characters | no replacement characters observed |
| `B-INTERMEDIATE-EVENTS` | warning | WARN | at least one optional intermediate event | no optional intermediate events were emitted |
| `B-DONE-SENTINEL` | warning | WARN | sentinel recognised and not treated as an error | no [DONE] sentinel |
| `B-UNKNOWN-EVENT-TOLERATED` | warning | PASS | unknown event types do not break the stream | every event type was recognised |
| `B-DUPLICATE-EVENTS` | warning | PASS | duplicates counted and reported | no repeated events |
| `B-OUTPUT-ITEM-DONE` | warning | WARN | item closes === item opens | 1 of 1 item(s) were never closed with output_item.done |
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

Coverage: 2 pass · 1 warn · 1 fail · 9 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Single forced tool call | FAIL | `C-HTTP-STATUS`, `C-FUNCTION-CALL-ITEM`, `C-TOOL-NAME`, `C-CALL-ID-PRESENT`, `C-ARGUMENTS-JSON`, `C-ARGUMENTS-INCREMENTAL`, `C-ARGUMENTS-AGREE`, `C-MISSING-CALL-ID`, `C-INVALID-JSON-ARGS`, `C-MISSING-TOOL-NAME`, `C-TERMINAL-STATE` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `C-HTTP-STATUS` | critical | PASS | HTTP 200 for each request | HTTP 200 for scenario-c/single |
| `C-FUNCTION-CALL-ITEM` | critical | FAIL | output item of type function_call for tool "get_weather" | no function_call item was emitted |
| `C-TOOL-NAME` | critical | SKIP | name === the tool forced by the fixture | not applicable |
| `C-CALL-ID-PRESENT` | critical | SKIP | non-empty call_id string | not applicable |
| `C-ARGUMENTS-JSON` | critical | SKIP | JSON.parse(arguments) succeeds | not applicable |
| `C-ARGUMENTS-INCREMENTAL` | critical | SKIP | assembled === concatenation of deltas | not applicable |
| `C-ARGUMENTS-AGREE` | warning | SKIP | annotated arguments === assembled deltas (differing lengths are reported without quoting the payload) | not applicable |
| `C-MISSING-CALL-ID` | critical | SKIP | detected as protocol failure | not applicable |
| `C-INVALID-JSON-ARGS` | critical | SKIP | JSON parse error surfaced | not applicable |
| `C-MISSING-TOOL-NAME` | critical | SKIP | detected as protocol failure | not applicable |
| `C-TERMINAL-STATE` | critical | PASS | the stream ends in response.completed | terminal=response.completed (status=completed) |
| `C-MULTI-TOOL` | warning | SKIP | two function_call items with distinct call_ids | not applicable |
| `C-PROTOCOL-VS-EXECUTION` | warning | WARN | report states that tool execution was not performed | the tool-call wire format was exercised; no tool was executed by a model |

Evidence for failures:

- `C-FUNCTION-CALL-ITEM` — no function_call items \| events=[response.created, response.output_item.added, response.output_text.delta, response.completed], item.added=1

### d — Tool round trip (PASS)

Coverage: 2 pass · 0 warn · 1 fail · 5 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Streaming continuation with previous_response_id | SKIP | — |
| Continuation by replaying the full input array | SKIP | — |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `D-HTTP-STATUS` | critical | PASS | HTTP 200 for each leg | HTTP 200 for scenario-d/first-leg |
| `D-STATELESS-INPUT-ECHO` | warning | FAIL | call_id preserved end to end | the first leg produced no call_id, so no continuation can be linked |
| `D-STATEFUL-CONTINUE` | critical | SKIP | 2xx on the streaming continuation leg, and a second assistant answer | not verified |
| `D-STATELESS-CONTINUE` | warning | SKIP | 2xx, a second assistant answer, and a successful terminal event | not verified |
| `D-STATEFUL-CONSUMES-TOOL-OUTPUT` | warning | SKIP | request echoes the tool output and the response answers it | not verified |
| `D-STATEFUL-PREVIOUS-ID-ECHOED` | warning | SKIP | previous_response_id reflected in the response | not verified |
| `D-AT-LEAST-ONE-CONTINUATION` | critical | SKIP | stateful OR stateless continuation passes | not verified |
| `D-NO-FALSE-GLOBAL-FAILURE` | critical | PASS | per-mode results reported separately | continuation styles were reported separately |

Evidence for failures:

- `D-STATELESS-INPUT-ECHO` — no function_call items

### e — Error shapes (PASS)

Coverage: 2 pass · 2 warn · 1 fail · 3 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `E-BAD-REQUEST-STATUS` | warning | FAIL | HTTP 400-499 | this fixture expects HTTP 400 (parameter error), but the endpoint answered HTTP 200 |
| `E-BAD-REQUEST-JSON-ERROR` | warning | PASS | content-type json and a parseable body | content-type: application/json; charset=utf-8 |
| `E-ERROR-OBJECT-SHAPE` | warning | WARN | {"error":{"message":...,"type":...}} | no nested error object; only a top-level message |
| `E-ERROR-MESSAGE-PRESENT` | warning | WARN | non-empty error.message | no human-readable error message |
| `E-MODEL-NOT-FOUND-ERROR-CLASS` | warning | SKIP | 404 with a model-related message classified as model-not-found | not applicable |
| `E-ERROR-NOT-LEAKING-SECRETS` | critical | PASS | no key material in the error body | no credential material appeared in the error response |
| `E-AUTH-ERROR-CLASS` | warning | SKIP | 401/403 classified as auth | not applicable |
| `E-RATE-LIMIT-ERROR-CLASS` | warning | SKIP | 429 classified as rate-limit | not applicable |

Evidence for failures:

- `E-BAD-REQUEST-STATUS` — HTTP 200 OK \| content-type=application/json; charset=utf-8 \| 414 bytes in 1ms

---

codex-compat is an independent third-party diagnostic tool. It is not affiliated with, endorsed by, or an official product of OpenAI, and it makes no guarantee that any particular Codex feature will work against any particular endpoint. Judgements describe the model, endpoint and date recorded above only.
