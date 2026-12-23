# 0.5 acceptance record — Anthropic Messages entry and the Claude Code tool loop

Status: **implementation complete, 0.5 milestone only**. No version bump, tag,
publish or Release was made for this record (baseline commit `05abac6`, 0.4.0
released). Everything below was executed on 2026-12-24 on this repository and
is reproducible from the commands quoted in each section.

This page replaces nothing in 0.4.0; it records what the protocol gateway does
and the evidence for each acceptance row in the 0.5 work order.

## Frozen acceptance table

Status symbols: 🟢 Green = executed with passing evidence; 🔴 Red = executed and
failing; ⬜ Pending; 🟡 Blocked.

| ID | Item | Pass criterion | State | Evidence |
|---|---|---|---|---|
| P01 | Messages protocol detection | a valid Messages request reaches the Messages chain | 🟢 | `tests/gateway-detect.test.ts` (routes `/v1/messages`; accepts text + tool blocks) |
| P02 | Responses protocol detection | existing Responses requests are still recognised | 🟢 | `tests/gateway-detect.test.ts` (routes `/v1/responses`; accepts `function_call` items); `tests/gateway-regression.test.ts` |
| P03 | Protocol conflict | handled by the frozen detection precedence | 🟢 | `tests/gateway-detect.test.ts` (Messages path with a Responses-shaped body is 400 in the Messages envelope; Responses-exclusive markers win; Responses path with a Messages-only body is 400 in the Responses envelope) |
| P04 | Invalid request | entry-protocol error envelope | 🟢 | `tests/gateway-detect.test.ts` (invalid JSON, malformed `messages`, missing `input`, unknown model 404, upstream unavailable 502, 405 with `Allow: POST`); `tests/gateway-regression.test.ts` |
| M01 | Messages non-streaming text | response shape and stop reason correct | 🟢 | `tests/gateway-messages.test.ts` (`translates the request to /v1/responses and returns an Anthropic message`; `maps incomplete max_output_tokens to stop_reason max_tokens`) |
| M02 | Messages streaming text | SSE events complete and in order | 🟢 | `tests/gateway-messages.test.ts` (`emits the frozen Anthropic SSE sequence`; usage on `message_delta`) |
| M03 | System and message history | context preserved in order | 🟢 | `tests/gateway-messages.test.ts` (`maps a string system to instructions and preserves the whole history in order`; joins an array system with blank lines) |
| M04 | Model and parameter mapping | routing and parameter mapping match config | 🟢 | `tests/gateway-messages.test.ts` (alias target route, default model route, explicit model route, `temperature`/`top_p`/`tools` forwarded, `tool_choice` variants) |
| M05 | Usage mapping | token fields conform to the protocol | 🟢 | `tests/gateway-messages.test.ts` (`maps input/output/cached tokens to Anthropic usage fields`; missing usage defaults to zeros; streaming usage carried on `message_delta`) |
| T01 | Single tool call | name, id and input correct | 🟢 | `tests/gateway-tools.test.ts` (`returns one tool_use block with the upstream call_id, name and parsed input`) |
| T02 | Streamed tool arguments | JSON deltas concatenate to parseable JSON | 🟢 | `tests/gateway-tools.test.ts` (`streams input_json_delta chunks that concatenate to valid JSON under one stable index`; frames split across chunk boundaries) |
| T03 | Tool result return | `tool_result` maps back to the original call | 🟢 | `tests/gateway-tools.test.ts` (`maps a tool_result block back to a function_call_output keyed by the original call_id`; ids never drift apart) |
| T04 | Parallel tool calls | multiple tools and results map in order | 🟢 | `tests/gateway-tools.test.ts` (multiple `tool_use` blocks preserving order and ids; two `tool_result` blocks as two `function_call_output`s; sequential streamed tool blocks with distinct stable indexes) |
| T05 | Multi-round tool calls | consecutive tool rounds until the task ends | 🟢 | `tests/gateway-tools.test.ts` (`supports two consecutive tool rounds and finishes with end_turn text`); Claude Code E2E C05 |
| T06 | Text mixed with tool calls | block contents and indexes correct | 🟢 | `tests/gateway-tools.test.ts` (`non-streaming: keeps text then tool_use and sets stop_reason tool_use`; `streaming: text block index 0 and tool block index 1, closed before message_delta`) |
| T07 | Tool execution failure | error result passed back to the model | 🟢 | `tests/gateway-tools.test.ts` (`passes an is_error tool_result back as function_call_output without turning it into a gateway error`); Claude Code E2E missing-file recovery |
| C01 | Claude Code basic conversation | real client completes a conversation | 🟢 | Claude Code 2.1.357 E2E: `pong`, `end_turn`, 1 turn, exit 0 |
| C02 | Claude Code file read | tool executes and result returns | 🟢 | Claude Code 2.1.357 E2E: `Read` → `ALPHA-7 code`, matching `tool_use.id` / `tool_result.tool_use_id`, exit 0 |
| C03 | Claude Code file edit | actual file change matches the task | 🟢 | Claude Code 2.1.357 E2E: `Edit` changed `sample.txt` to `BETA-9 code`, 6 turns, exit 0 |
| C04 | Claude Code command execution | command result enters the next model context | 🟢 | Claude Code 2.1.357 E2E: `Bash` `node -e "console.log('CMD-42-OK')"` → answer `CMD-42-OK`, exit 0 |
| C05 | Claude Code multi-round task | read, modify, verify and final answer | 🟢 | Claude Code 2.1.357 E2E: read `task.txt` (`value=10`), edit to `value=20`, `node verify.mjs` → `VERIFY OK: value=20`; `node verify.mjs` in the isolated directory exits 0 |
| S01 | SSE normal end | end events complete and unique | 🟢 | `tests/gateway-sse.test.ts` (one `message_start`/`message_stop`, no events after `message_stop`, CRLF/comments/ping/split UTF-8) |
| S02 | SSE upstream failure | legal error propagation, connection ends | 🟢 | `tests/gateway-sse.test.ts` (HTTP error before stream start is JSON; `response.failed` mid-stream emits an `error` event and never `message_stop`; truncated stream and destroyed connection emit `error` and end) |
| S03 | Client cancel | upstream request and resources released | 🟢 | `tests/gateway-sse.test.ts` (`aborts the upstream request when the client disconnects and keeps serving`) |
| R01 | Responses non-streaming regression | existing behaviour compatible | 🟢 | `tests/gateway-regression.test.ts` (response pass-through, bounded request, `function_call` items and usage unchanged); baseline suite 74 files / 818 tests |
| R02 | Responses streaming regression | event structure and order compatible | 🟢 | `tests/gateway-regression.test.ts` (upstream SSE bytes unchanged; `function_call_arguments` events forwarded byte-for-byte) |
| R03 | Responses tool-call regression | tool calls and results work | 🟢 | `tests/gateway-regression.test.ts`; baseline suite |
| R04 | Responses error-handling regression | error format and status codes compatible | 🟢 | `tests/gateway-regression.test.ts` (unknown model 404 envelope; malformed JSON/missing input 400; upstream HTTP status/message propagated; timeout 504; Responses entry → Messages upstream 400) |
| R05 | Mixed-protocol concurrency | protocols, models and state isolated | 🟢 | `tests/gateway-regression.test.ts` (Messages + Responses concurrent for one model; Messages→Messages upstream and Messages→Responses upstream in parallel without crossing responses) |

Mock upstream tests stand in for the upstream; they are **not** evidence for
the C rows. The C rows rest on the real Claude Code runs listed under
"Claude Code E2E" below. The upstream in those runs was a local loopback
forwarder; the client was the published Claude Code CLI.

## Protocol detection (frozen)

Precedence, highest first — implemented in `src/gateway/detect.ts`:

1. exact pathname `/v1/messages` (after removing the query string and
   trailing slashes) → `anthropic-messages`;
2. exact pathname `/v1/responses` → `openai-responses`;
3. anything else → 404 `not_found_error`;
4. a non-`POST` method on a known path → 405 `invalid_request_error`,
   `Allow: POST`.

The body never re-routes a request. Body markers are used only to reject a
conflict, in the path protocol's error format:

- On `/v1/messages`: a body with Responses-exclusive markers (`input`,
  `previous_response_id`, `instructions`) is a 400 conflict even when it also
  carries `messages`.
- On `/v1/responses`: a body carrying Messages-only markers (`messages`,
  `system`, `max_tokens`) and no Responses marker is a 400 conflict; when both
  marker sets are present, the Responses markers win and the request proceeds.
- `/v1/messages` requires a non-empty `messages` array whose entries have role
  `user` or `assistant`, `max_tokens` as a positive number, optional `model`
  as a string and optional `stream` as a boolean.
- `/v1/responses` requires `input` (string or array); `model` must be a string
  when present.

Each entry protocol uses its own envelope for every error that reaches a
client: Messages `{ type: "error", error: { type, message } }`; Responses
`{ error: { message, type, param: null, code } }`.

## Messages streaming timing matrix

Asserted by `tests/gateway-sse.test.ts`, `tests/gateway-tools.test.ts` and
`tests/gateway-messages.test.ts`:

| Case | Expected sequence |
|---|---|
| text only | `message_start` → `content_block_start` → `text_delta` × N → `content_block_stop` → `message_delta` → `message_stop` |
| single tool | `message_start` → `content_block_start(tool_use)` → `input_json_delta` × N → `content_block_stop` → `message_delta(tool_use)` → `message_stop` |
| multiple tools | each tool block's full lifecycle, stable distinct indexes, then `message_delta(tool_use)` → `message_stop` |
| text + tools | text block index 0, tool block index 1 (and so on), each closed before `message_delta` |
| output limit | `message_delta(max_tokens)` → `message_stop` |
| before stream | legal HTTP status and Anthropic JSON error envelope |
| during stream | legal SSE `error` event, then the connection ends |
| client cancel | stop forwarding, abort the upstream request, keep serving |

Guarantees: `message_start` unique; each block has start/delta/stop lifecycle;
a delta matches its block type and index; `message_delta` comes after all
blocks are closed and carries `stop_reason` and usage; `message_stop` is unique
and last; no content event follows it; error and cancel paths never fabricate
a `message_stop`; SSE framing is decoupled from network chunking (CRLF,
comments, `ping`, split multibyte UTF-8).

## Protocol and route matrix (frozen)

| Entry | Upstream | Non-streaming | Streaming | Tool loop |
|---|---|---|---|---|
| Anthropic Messages | Anthropic Messages | ✅ (`gateway-messages` pass-through test) | ✅ (SSE pass-through test) | ✅ (forwarded `tools`/`tool_choice`; covered by the pass-through and header tests) |
| Anthropic Messages | OpenAI Responses | ✅ (`gateway-messages`, `gateway-tools`) | ✅ (`gateway-messages`, `gateway-tools`, `gateway-sse`) | ✅ (`gateway-tools` T01–T07 + Claude Code E2E) |
| OpenAI Responses | OpenAI Responses | ✅ regression (`gateway-regression`) | ✅ regression | ✅ regression |
| OpenAI Responses | Anthropic Messages | ❌ rejected with 400 `unsupported protocol combination` | ❌ same | ❌ same |

Route selection: `model` in the body, else the configured default model;
aliases are followed until a route model is found (cycle-safe); an unknown
model is 404 in the entry protocol without calling upstream; the same model
name may serve both entry protocols and its upstream protocol decides which
adapter runs; Messages→Messages passes the body through with only the model
replaced and forwards the inbound key and `anthropic-version`; Messages→
Responses maps the request (`system`→`instructions`, text/tool blocks→input
items, `tools`→function tools, `tool_choice`→auto/required/function/none,
`max_tokens`→`max_output_tokens`, `store:false`).

## Upstream failure, timeout, cancellation

- Upstream unavailable → 502 in the entry protocol envelope.
- Upstream HTTP error → its status and message propagate in the entry
  envelope.
- Upstream timeout → 504 in the entry envelope.
- Mid-stream `response.failed`, truncated stream and destroyed upstream
  connection → an Anthropic `error` SSE event and end of response, never a
  `message_stop`.
- Client disconnect → upstream request aborted and the server keeps serving.

## Red / Green record

Baseline worktree: `git worktree add --detach %TEMP%\cc-e2e\red-baseline 05abac6`
(HEAD `05abac6`, 0.4.0 released). The five gateway test files and
`tests/support/gateway-stub.ts` were copied into the worktree, then:

```
node node_modules\vitest\vitest.mjs run tests/gateway-*.test.ts
→ exit 1, 5 files failed, 0 tests collected
  Error: Failed to load url ../src/gateway/detect.js ... Does the file exist?
  Error: Failed to load url ../src/gateway/server.js ... Does the file exist?
```

The baseline full suite (without the copied gateway tests) was:

```
node node_modules\vitest\vitest.mjs run
→ exit 0 — Test Files 74 passed (74), Tests 818 passed (818)
```

After the gateway implementation (`src/gateway/*`, `gateway` subcommand in
`src/cli.ts`), the new tests are:

```
node node_modules\vitest\vitest.mjs run tests/gateway-*.test.ts
→ 5 files passed — 64 tests (detect 17, messages 16, tools 13, sse 7, regression 11)
```

and the whole suite is 79 files / 882 tests (`vitest list --json`).

## Claude Code E2E evidence

Client: `@anthropic-ai/claude-code@2.1.357` (installed from npm, real binary).
Gateway: `node dist/cli.js gateway --port 4610 --routes <routes.json>`, one
route `claude-e2e → openai-responses` at the local loopback forwarder
(`127.0.0.1:3425`), upstream key supplied through `CC_UPSTREAM_KEY`; the
client used a dummy key, all credentials redacted from this record.

Environment per run: `ANTHROPIC_BASE_URL=http://127.0.0.1:4611` (a logging
proxy in front of the gateway for evidence capture; direct port 4610 in the
first smoke test), `ANTHROPIC_MODEL=claude-e2e`,
`ANTHROPIC_SMALL_FAST_MODEL=claude-e2e`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`,
`DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1`, `CLAUDE_CONFIG_DIR=<temp>`,
`CLAUDE_CODE_GIT_BASH_PATH=<Git bash>`; working directory an isolated temp
directory.

| Run | Command summary | Result | Evidence |
|---|---|---|---|
| C01 | `claude -p "Reply with exactly one word: pong" --output-format json --max-turns 3` | exit 0, `result:"pong"`, `stop_reason:end_turn`, `is_error:false`, 1 turn | JSON output + request log |
| C02 | ask to read `sample.txt` (`ALPHA-7 code`) | exit 0, result `ALPHA-7 code`, 2 turns, `tool_use:Read` id `call_cafdc30fb9564957919a4f91e84b0f63` and matching `tool_result.tool_use_id` | protocol log seq 8 |
| C03 | ask to replace `BETA-9 code` with `sample.txt` edit | exit 0, file content became `BETA-9 code`, 6 turns; tools Read, Bash, Edit, Bash, Bash | JSON + file diff |
| C04 | `Bash`: `node -e "console.log('CMD-42-OK')"` | exit 0, answer contains `CMD-42-OK`, 2 turns, matching ids | protocol log |
| C05 | `task.txt` `value=10`; read → edit to `value=20` → `node verify.mjs` | exit 0, file `value=20`, answer includes `VERIFY OK: value=20`; `node verify.mjs` in the directory exits 0 | JSON + file + command exit |
| failure-recovery | `Read` of a missing file, then continue | exit 0; the failed call returns `tool_result` with `is_error:true`; the next `Read` succeeds and the answer is `BETA-9 code`, 3 turns | protocol log |

Runtime note: Claude Code 2.1.357 opens with a request whose `messages` array
contains a `role:"system"` entry (its `# Environment` block). The gateway
rejects it with 400 `messages.1: role must be "user" or "assistant"`; the
client retries and then re-sends the same content as `<system-reminder>` text
blocks inside a user message, after which every run above completes normally.
This is treated as a client compatibility quirk, not a gateway defect; the
strict role check is frozen by `tests/gateway-detect.test.ts` ("rejects
malformed Messages fields with 400 in the Messages envelope").

## Responses regression report

- Full baseline suite: 74 files / 818 tests passed (`vitest run`).
- After the change: 79 files / 882 tests, new 64 gateway tests included; the
  Responses scenarios, SSE parsing, item lifecycle, function-call arguments,
  function-call outputs, usage, HTTP boundary and error envelopes are exercised
  by the existing 74-file suite plus `tests/gateway-regression.test.ts` (11
  tests: bounded request + pass-through, SSE bytes unchanged, `function_call`
  items and usage unchanged, `function_call_arguments` byte-for-byte, unknown
  model / malformed body / upstream error / timeout envelopes, unsupported
  combination, concurrency isolation).
- `npm run verify` runs typecheck, lint, test:coverage and build; result
  recorded in the accompanying delivery note (exit code and test counts).

## Deviations and limits

- Entry `openai-responses` → upstream `anthropic-messages` is rejected by
  design (400 `unsupported protocol combination`); the 0.5 work order asks for
  this combination to be frozen as an explicit refusal.
- Messages `stop_sequences`, `metadata` and `thinking` have no Responses
  equivalent and are dropped when translating Messages→Responses.
- A Responses `function_call` whose arguments are not valid JSON becomes an
  empty `input` object (`{}`) on the Messages side.
- The gateway is a protocol adapter, not a credential vault: an upstream key
  comes from `keyEnv` or the inbound request; keys are never logged.
- Changes were not committed to `main` as part of writing this page; see the
  delivery note for the final commit, verification and CI evidence.
