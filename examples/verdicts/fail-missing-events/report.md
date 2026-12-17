# codex-compat report

> Third-party tool. Not affiliated with OpenAI.

**Verdict: `NOT-READY`**

- the endpoint did not return a usable Responses response to the basic request:
- B-CONTENT-TYPE (SSE content-type) failed: content-type: application/json; charset=utf-8 is not text/event-stream [status=200]
- B-EMPTY-STREAM (empty stream detected) failed: the streaming request was answered without an SSE body [HTTP 200 OK | content-type=application/json; charset=utf-8 | 259 bytes in 3ms | parser issues: truncated x1, bad-frame x1]
- C-FUNCTION-CALL-ITEM (function_call item emitted) failed: no function_call item was emitted [no function_call items | events=[], item.added=0]
- D-STATELESS-INPUT-ECHO (stateless linkage intact) failed: the first leg produced no call_id, so no continuation can be linked [no function_call items]
- and 1 warning-level check(s) failed as well
- severity note: a critical check decides the verdict, so this run stops at NOT-READY — the failures above are protocol gaps rather than proof that every path is broken
- this run exercised the bundled fake server, so a positive verdict here means the checker and the fixture agree — it is not evidence about any real endpoint
- 24 assertion(s) could not be evaluated in this run; each is marked with the reason it was skipped
- all five scenarios executed

| Field | Value |
| --- | --- |
| Tool | codex-compat 1.0.0 |
| Generated | 2026-12-17T20:00:59.452Z |
| Model | `gpt-5-codex` |
| Endpoint | http://127.0.0.1:63864/v1/responses |
| Endpoint type | local mock/loopback endpoint over plain HTTP |
| Mode | mock (bundled fake endpoint) |
| Requests spent | 5 / 8 |
| Real Codex CLI tested | no |

Endpoint notes:

- bundled fake Responses endpoint (mode fail-missing-events); it never talks to the internet
- point a client at http://127.0.0.1:63864/v1 as its base URL

## Scenario summary

| # | Scenario | Result | Pass | Warn | Fail | Skip | Requests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a | Non-streaming text | PASS | 7 | 2 | 0 | 1 | 1 |
| b | Streaming text | FAIL | 1 | 0 | 2 | 7 | 1 |
| c | Tool call | FAIL | 0 | 1 | 1 | 8 | 1 |
| d | Tool round trip | FAIL | 1 | 0 | 1 | 5 | 1 |
| e | Error shapes | PASS | 2 | 2 | 1 | 3 | 1 |
| — | **Total** | — | **11** | **5** | **5** | **24** | **5** |

45 assertions recorded. "Skip" means the check was not applicable to this endpoint and is not counted as a pass.

## Critical failures

- `B-CONTENT-TYPE` — content-type: application/json; charset=utf-8 is not text/event-stream
- `B-EMPTY-STREAM` — the streaming request was answered without an SSE body
- `C-FUNCTION-CALL-ITEM` — no function_call item was emitted
- `D-STATELESS-INPUT-ECHO` — the first leg produced no call_id, so no continuation can be linked

## Warnings

- `A-RESPONSE-FIELDS` (a) — model=missing, created_at=missing
- `A-USAGE-PRESENT` (a) — no usage block
- `C-PROTOCOL-VS-EXECUTION` (c) — the tool-call wire format was exercised; no tool was executed by a model
- `E-ERROR-OBJECT-SHAPE` (e) — no nested error object; only a top-level message
- `E-ERROR-MESSAGE-PRESENT` (e) — no human-readable error message

## Suggested fixes

### `F-SSE-BUFFERED` — The stream is buffered or reassembled before it is forwarded

Streaming was requested but the response did not arrive as an SSE stream (no `text/event-stream`, no frames, or frames that only appear once the upstream finished). Typical causes: a proxy that buffers the upstream body before rewriting headers, an HTTP/2-to-HTTP/1 hop that coalesces writes, compression middleware that needs a full body, or "response middleware" that JSON-parses the stream. Forward the upstream body incrementally and never parse-then-reserialise a stream. Set `X-Accel-Buffering: no` when an nginx layer sits in front.

Confidence: likely · Applies to: self-hosted gateway, LiteLLM, one-api, new-api, SGLang, vLLM · Triggered by: `B-CONTENT-TYPE`, `B-FIRST-EVENT-CREATED`, `B-DELTA-ASSEMBLY`, `B-MULTI-BYTE-UTF8`, `B-EMPTY-STREAM`

### `F-CALL-ID-LOST` — call_id is dropped, so tool results cannot be linked

A `function_call` item arrived without `call_id` (or the `call_id` did not survive the round trip). The client must send back a `function_call_output` carrying the same `call_id`; without it the follow-up turn has nothing to bind the tool result to, so multi-step tool use dies at the second turn even though the first turn looked perfect.

Confidence: verified · Applies to: self-hosted gateway, LiteLLM, one-api, new-api · Triggered by: `C-CALL-ID-PRESENT`, `C-MISSING-CALL-ID`, `D-STATELESS-INPUT-ECHO`

### `F-ENDPOINT-BASE-URL` — Base URL path normalisation differs from the gateway

The tool appends `/responses` to a base URL that ends in `/v1`, or leaves a `/responses` suffix alone. If the gateway mounts the route at a different prefix (a per-provider path, an `/openai` shim, a load-balancer rewrite), pass the exact prefix. The report prints the final URL it used, so compare that against the gateway routing table before changing anything else.

Confidence: verified · Applies to: any Responses-compatible server, LiteLLM, one-api, new-api, self-hosted gateway · Triggered by: `A-HTTP-STATUS`, `E-BAD-REQUEST-STATUS`

### `F-ERROR-SHAPE-INCONSISTENT` — Error responses are not JSON envelopes

A rejected request came back with a non-JSON body, an HTML error page, or an empty body. Automation cannot classify what it cannot parse, so a bad request becomes indistinguishable from an outage. Return `{"error": {"message": ..., "type": ..., "code": ...}}` with the status code carried through from the upstream.

Confidence: likely · Applies to: self-hosted gateway, one-api, new-api, LiteLLM · Triggered by: `E-BAD-REQUEST-STATUS`, `E-BAD-REQUEST-JSON-ERROR`, `E-ERROR-OBJECT-SHAPE`

### `F-TERMINAL-EVENT-MISSING` — The stream never reaches a terminal event

Frames arrived but the stream stopped without `response.completed` (or `response.failed` / `response.incomplete`). A client waiting for a terminal event cannot tell success from a dropped connection, so this looks identical to a hang. In practice this is either a relay that drops the final frame, a gateway timeout shorter than the model latency, or a stream that is closed when the upstream socket closes.

Confidence: verified · Applies to: self-hosted gateway, LiteLLM, one-api, new-api · Triggered by: `B-TERMINAL-SUCCESS`, `B-TRUNCATED-STREAM`, `B-EMPTY-STREAM`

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
- b — Streaming text (10 assertion(s) over 1 request(s))
- c — Tool call (10 assertion(s) over 1 request(s))
- d — Tool round trip (7 assertion(s) over 1 request(s))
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
| `A-HTTP-STATUS` | critical | PASS | HTTP 200 | HTTP 200 |
| `A-JSON-ENVELOPE` | critical | PASS | JSON object with id/object/status | object="response" |
| `A-RESPONSE-FIELDS` | warning | WARN | model and created_at present | model=missing, created_at=missing |
| `A-OUTPUT-ITEM-TYPE` | critical | PASS | output[0].type is a known Responses item type | output[0].type="message" |
| `A-REFUSAL-OUTPUT` | warning | SKIP | refusal detected and surfaced | not applicable |
| `A-TEXT-CONTENT-TYPE` | critical | PASS | content[0].type === "output_text" | content[0].type="output_text" with a string text |
| `A-EMPTY-OUTPUT` | warning | PASS | empty output produces a warning, not a critical failure | text is 42 visible character(s) |
| `A-TEXT-NONTRAILING-WHITESPACE-OK` | warning | PASS | at least one non-whitespace character | the assistant text is non-empty |
| `A-USAGE-PRESENT` | warning | WARN | usage.input_tokens/output_tokens present | no usage block |
| `A-ITEM-ID-STABLE` | warning | PASS | item.id is a non-empty string | every output item carries an id |

### b — Streaming text (FAIL)

Coverage: 1 pass · 0 warn · 2 fail · 7 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Stream carrying the full event set (UTF-8 split across chunks) | FAIL | `B-CONTENT-TYPE`, `B-EMPTY-STREAM`, `B-FIRST-EVENT-CREATED`, `B-AT-LEAST-ONE-OUTPUT-ITEM`, `B-DELTA-ASSEMBLY`, `B-MULTI-BYTE-UTF8`, `B-INTERMEDIATE-EVENTS`, `B-TERMINAL-SUCCESS`, `B-TRUNCATED-STREAM` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `B-CONTENT-TYPE` | critical | FAIL | content-type: text/event-stream | content-type: application/json; charset=utf-8 is not text/event-stream |
| `B-EMPTY-STREAM` | critical | FAIL | the requested stream arrives as incremental text/event-stream frames | the streaming request was answered without an SSE body |
| `B-FIRST-EVENT-CREATED` | critical | SKIP | first parsed frame is response.created | not applicable |
| `B-AT-LEAST-ONE-OUTPUT-ITEM` | critical | SKIP | response.output_item.added observed | not applicable |
| `B-DELTA-ASSEMBLY` | critical | SKIP | delta assembly === final output text | not applicable |
| `B-MULTI-BYTE-UTF8` | critical | SKIP | no U+FFFD replacement characters | not applicable |
| `B-INTERMEDIATE-EVENTS` | warning | SKIP | at least one optional intermediate event | not applicable |
| `B-TERMINAL-SUCCESS` | critical | SKIP | response.completed after at least one output item | not applicable |
| `B-TRUNCATED-STREAM` | critical | SKIP | missing terminal classified as failure | not applicable |
| `B-HEARTBEAT-TOLERATED` | warning | PASS | comment frames produce no event | comment-only heartbeat frames are skipped by the parser |

Evidence for failures:

- `B-CONTENT-TYPE` — status=200
- `B-EMPTY-STREAM` — HTTP 200 OK \| content-type=application/json; charset=utf-8 \| 259 bytes in 3ms \| parser issues: truncated x1, bad-frame x1

### c — Tool call (FAIL)

Coverage: 0 pass · 1 warn · 1 fail · 8 skip · 1 request(s).

| Mode | Result | Assertions |
| --- | --- | --- |
| Single forced tool call | FAIL | `C-FUNCTION-CALL-ITEM`, `C-TOOL-NAME`, `C-CALL-ID-PRESENT`, `C-ARGUMENTS-JSON`, `C-ARGUMENTS-INCREMENTAL`, `C-MISSING-CALL-ID`, `C-INVALID-JSON-ARGS`, `C-MISSING-TOOL-NAME` |

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `C-FUNCTION-CALL-ITEM` | critical | FAIL | output item of type function_call for tool "get_weather" | no function_call item was emitted |
| `C-TOOL-NAME` | critical | SKIP | name === the tool forced by the fixture | not applicable |
| `C-CALL-ID-PRESENT` | critical | SKIP | non-empty call_id string | not applicable |
| `C-ARGUMENTS-JSON` | critical | SKIP | JSON.parse(arguments) succeeds | not applicable |
| `C-ARGUMENTS-INCREMENTAL` | critical | SKIP | assembled === concatenation of deltas | not applicable |
| `C-MISSING-CALL-ID` | critical | SKIP | detected as protocol failure | not applicable |
| `C-INVALID-JSON-ARGS` | critical | SKIP | JSON parse error surfaced | not applicable |
| `C-MISSING-TOOL-NAME` | critical | SKIP | detected as protocol failure | not applicable |
| `C-MULTI-TOOL` | warning | SKIP | two function_call items with distinct call_ids | not applicable |
| `C-PROTOCOL-VS-EXECUTION` | warning | WARN | report states that tool execution was not performed | the tool-call wire format was exercised; no tool was executed by a model |

Evidence for failures:

- `C-FUNCTION-CALL-ITEM` — no function_call items \| events=[], item.added=0

### d — Tool round trip (FAIL)

Coverage: 1 pass · 0 warn · 1 fail · 5 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `D-STATELESS-INPUT-ECHO` | critical | FAIL | call_id preserved end to end | the first leg produced no call_id, so no continuation can be linked |
| `D-STATEFUL-CONTINUE` | critical | SKIP | 2xx and a second assistant answer | not applicable |
| `D-STATELESS-CONTINUE` | critical | SKIP | 2xx and a second assistant answer | not applicable |
| `D-STATEFUL-CONSUMES-TOOL-OUTPUT` | critical | SKIP | request echoes the tool output and the response answers it | not applicable |
| `D-STATEFUL-PREVIOUS-ID-ECHOED` | warning | SKIP | previous_response_id reflected in the response | not applicable |
| `D-AT-LEAST-ONE-CONTINUATION` | critical | SKIP | stateful OR stateless continuation passes | not applicable |
| `D-NO-FALSE-GLOBAL-FAILURE` | critical | PASS | per-mode results reported separately | continuation styles were reported separately |

Evidence for failures:

- `D-STATELESS-INPUT-ECHO` — no function_call items

### e — Error shapes (PASS)

Coverage: 2 pass · 2 warn · 1 fail · 3 skip · 1 request(s).

| ID | Level | Status | Expected | Actual |
| --- | --- | --- | --- | --- |
| `E-BAD-REQUEST-STATUS` | warning | FAIL | HTTP 400-499 | HTTP 200: the deliberately invalid request was not rejected |
| `E-BAD-REQUEST-JSON-ERROR` | warning | PASS | content-type json and a parseable body | content-type: application/json; charset=utf-8 |
| `E-ERROR-OBJECT-SHAPE` | warning | WARN | {"error":{"message":...,"type":...}} | no nested error object; only a top-level message |
| `E-ERROR-MESSAGE-PRESENT` | warning | WARN | non-empty error.message | no human-readable error message |
| `E-MODEL-NOT-FOUND-ERROR-CLASS` | warning | SKIP | 404 with a model-related message classified as model-not-found | not applicable |
| `E-ERROR-NOT-LEAKING-SECRETS` | critical | PASS | no key material in the error body | no credential material appeared in the error response |
| `E-AUTH-ERROR-CLASS` | warning | SKIP | 401/403 classified as auth | not applicable |
| `E-RATE-LIMIT-ERROR-CLASS` | warning | SKIP | 429 classified as rate-limit | not applicable |

Evidence for failures:

- `E-BAD-REQUEST-STATUS` — HTTP 200 OK \| content-type=application/json; charset=utf-8 \| 259 bytes in 0ms

---

codex-compat is an independent third-party diagnostic tool. It is not affiliated with, endorsed by, or an official product of OpenAI, and it makes no guarantee that any particular Codex feature will work against any particular endpoint. Judgements describe the model, endpoint and date recorded above only.
