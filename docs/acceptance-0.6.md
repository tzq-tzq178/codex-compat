# 0.6 acceptance record — OpenAI Chat Completions entry and its tool loops

Status: **implementation complete, 0.6 milestone only**. No version bump, tag,
publish or Release was made for this record (baseline commit `02bb111`, 0.5.0
released). Everything below was executed on 2026-12-24 on this repository and
is reproducible from the commands quoted in each section.

This page replaces nothing in 0.5.0; it records what the Chat Completions entry
does and the evidence for each acceptance row in the 0.6 work order. The two
existing protocols keep the behaviour and the tests recorded in
[acceptance-0.5.md](acceptance-0.5.md).

## Frozen acceptance table

Status symbols: 🟢 Green = executed with passing evidence; 🔴 Red = executed and
failing; ⬜ Pending; 🟡 Blocked.

The table has **6** rows — A (entry), B (non-streaming tool loop), C (streaming
text), D (streaming tool loop), E (two-protocol regression), F (frozen
evidence) — and all 6 are 🟢.

| ID | Item | Pass criterion | State | Evidence |
|---|---|---|---|---|
| A01 | Protocol entry | the existing config entry can select Chat Completions; the request routes to `/v1/chat/completions`; a plain request returns the complete reply; a missing configuration or an upstream failure keeps the existing error handling | 🟢 | `tests/gateway-chat.test.ts` (`routes POST /v1/chat/completions to the chat upstream and replaces only the model`; `rejects a Responses-shaped body on the chat path with 400 in the OpenAI envelope`; `validates messages and tool_calls with 400 in the OpenAI envelope`; `rejects a chat entry with an Anthropic Messages upstream (400 unsupported protocol combination)`; `propagates upstream HTTP failures in the OpenAI error envelope`; `chat -> responses translates messages and returns a chat.completion`; `messages -> chat translates the request and maps the completion back to an Anthropic message`; `responses -> chat translates input and tools and maps the completion to Responses`) |
| B01 | Non-streaming tool loop | after the model returns `tool_calls`, the existing tool path runs; the next request keeps the assistant message with `tool_calls` and sends one `role: "tool"` message with the matching `tool_call_id` per result; several calls in one round, consecutive rounds and the final text reply are covered; a tool failure keeps the existing error handling | 🟢 | `tests/gateway-chat.test.ts` (`chat -> chat keeps assistant tool_calls and matching role:tool messages across three rounds`; `chat -> responses translates the tool loop, keeps ids and passes tool failures back`) |
| C01 | Streaming text | with `stream: true` the text deltas are delivered in arrival order; SSE records split across network chunks, `finish_reason` and `[DONE]` are handled; an upstream interruption or a parse failure is reported as an error | 🟢 | `tests/gateway-chat.test.ts` (`chat -> chat forwards text deltas across network chunks and ends with finish_reason and [DONE]`; `chat -> chat reports a truncated stream (no [DONE]) as an OpenAI error frame`; `chat -> responses turns a Responses text stream into chat.completion.chunk frames`; `messages -> chat stream emits the Anthropic SSE sequence from chat chunks`; `responses -> chat stream emits Responses events from chat chunks`) |
| D01 | Streaming tool loop | `delta.tool_calls` aggregate by `choice.index` and the tool `index`, keeping the call id and the function name, with argument fragments concatenated in order; a call is executed only when complete and parseable, once per round; the tool results continue the streamed rounds until the final reply; interleaved fragments and an interrupted stream (an unfinished call is never executed) are covered | 🟢 | `tests/gateway-chat.test.ts` (`chat -> responses aggregates interleaved tool_calls by index, executes each complete call once, and finishes on the next round`; `chat -> chat streaming tool loop forwards tool_calls and role:tool messages to the next request`; `chat -> responses reports an interrupted stream as an error frame and no incomplete call is executed`; `chat -> chat interrupted tool stream reports an error and executes no call`; `messages -> chat streaming tool calls aggregate interleaved fragments into distinct tool_use blocks`); D01-09 same-frame: `tests/gateway-chat-same-frame.test.ts` (`SF-01`–`SF-08`) |
| E01 | Two-protocol regression | both existing protocols run their regression suite, recorded per protocol; plain text, tool loop and streaming are verified at the capability each protocol supports | 🟢 | Anthropic Messages: `tests/gateway-detect.test.ts` + `gateway-messages.test.ts` + `gateway-sse.test.ts` + `gateway-tools.test.ts` — 4 files / 53 passed. OpenAI Responses: `tests/gateway-regression.test.ts` — 1 file / 11 passed. Commands and results below |
| F01 | Frozen evidence | the work order carries the delivery commit SHA, the test commands and results, listed separately for Chat Completions non-streaming, Chat Completions streaming, and the two existing protocols | 🟢 | "Test evidence" below (baseline `02bb111`); the delivery commit SHA is quoted in the work-order return note |

## Tool-loop ownership

The gateway translates wire formats and executes no tools: on every entry it is
the caller that runs a tool and sends the result back. On the Chat Completions
entry the client keeps the loop:

- non-streaming: the reply carries `choices[0].message.tool_calls` (id, function
  name, arguments JSON); the next `POST /v1/chat/completions` keeps that assistant
  message and adds one `role: "tool"` message per result, each with the matching
  `tool_call_id`;
- streaming: `delta.tool_calls` fragments arrive per `index` in arrival order
  with the id and the function name preserved; the client concatenates the
  argument fragments, and sends the next round once the stream finished;
- across a translation the same information changes envelope only: assistant
  `tool_calls` ↔ Responses `function_call` items, `role: "tool"` ↔
  `function_call_output` (and Messages `tool_use` / `tool_result` on the
  Messages side). Tool failures travel back as ordinary result content.

The tests model a client doing exactly that against the loopback fake upstream,
so the assertions are about the wire: ids kept, fragments in order, one call per
round, no call when the stream broke.

## Protocol detection and validation (frozen)

Ordered rules — the shape is unchanged from 0.5, with the third entry path
added:

1. exact pathname `/v1/messages` → Anthropic Messages (`anthropic-messages`);
2. exact pathname `/v1/responses` → OpenAI Responses (`openai-responses`);
3. exact pathname `/v1/chat/completions` → OpenAI Chat Completions
   (`openai-chat-completions`);
4. any other path is 404 and never reaches an upstream; a known path with a
   non-POST method is 405 with `Allow: POST`.

The path fixes the entry protocol; the body never re-routes a request. On the
chat path a body carrying Responses- or Anthropic-only markers (`input`,
`instructions`, `previous_response_id`, `system`) is 400 in the OpenAI error
envelope, with the message
`protocol conflict: /v1/chat/completions received an OpenAI Responses- or Anthropic Messages-shaped body (input / instructions / previous_response_id / system)`.
Chat bodies are validated before routing: `messages` is a non-empty array whose
roles are `system` / `developer` / `user` / `assistant` / `tool`; a `tool`
message must carry `tool_call_id`; an assistant `tool_calls` entry must carry
`id`, `function.name` and `function.arguments` (string or object); `model` is a
string and `stream` a boolean.

OpenAI error envelope (`/v1/responses` and `/v1/chat/completions`):
`{ "error": { "message", "type", "param": null, "code" } }`; the Anthropic
Messages envelope is unchanged (`{ "type": "error", "error": { "type", "message" } }`).
An unknown model is 404 in the entry envelope without calling upstream; an
unreachable upstream is 502 in the entry envelope; an upstream HTTP error keeps
its status and message in the entry envelope.

Route selection is unchanged: `model` in the body, else the configured default;
aliases are followed until a route model is found (cycle-safe); one model may
serve several entry protocols and its upstream protocol decides which adapter
runs.

## Protocol and route matrix (frozen)

| Entry | Upstream | Non-streaming | Streaming | Tool loop |
|---|---|---|---|---|
| Chat Completions | Chat Completions | ✅ pass-through, only the model replaced | ✅ pass-through with SSE validation | ✅ client-driven; the gateway forwards `assistant.tool_calls` and `role:"tool"` messages |
| Chat Completions | OpenAI Responses | ✅ translation (`chatToResponsesRequest` / `responsesJsonToChatCompletion`) | ✅ translation (Responses events → `chat.completion.chunk`, validated by the client-side `ChatStreamValidator` on the chat path) | ✅ translated; ids kept across both directions |
| Chat Completions | Anthropic Messages | ❌ 400 `unsupported protocol combination` | ❌ same | ❌ same |
| Anthropic Messages | Chat Completions | ✅ translation | ✅ translation | ✅ translated |
| Anthropic Messages | Anthropic Messages | ✅ regression (`gateway-messages`) | ✅ regression | ✅ regression |
| Anthropic Messages | OpenAI Responses | ✅ (`gateway-messages`, `gateway-tools`) | ✅ | ✅ |
| OpenAI Responses | Chat Completions | ✅ translation | ✅ translation | ✅ translated |
| OpenAI Responses | OpenAI Responses | ✅ regression (`gateway-regression`) | ✅ regression | ✅ regression |
| OpenAI Responses | Anthropic Messages | ❌ 400 `unsupported protocol combination` | ❌ same | ❌ same |

Upstream paths: `/v1/chat/completions` for a chat upstream, `/v1/responses` for
a Responses upstream, `/v1/messages` for a Messages upstream; the upstream URL is
joined the same way as in 0.5.

## Upstream failure, timeout and cancellation

Unchanged from 0.5: an upstream failure before the stream starts is a non-2xx
in the entry envelope; a timeout ends the stream with the entry protocol's
terminal error; a client cancellation aborts the upstream request (0.5
S01–S03). New on the chat path: SSE records split across network chunks are
reassembled before parsing, and a parse failure or a stream that ends without
`[DONE]` is reported as an OpenAI error frame in the stream, never a silent
success.

## Red / Green record

0.6 was authored together with its tests, so no separate red baseline was
recorded for this milestone (the work order asks for the test commands and
results, not for a red run). The green state below is the executed result on
baseline `02bb111` plus the delivery commit.

## Test evidence

Executed on 2026-12-24 on Windows with the repository's own vitest.

| Group | Result |
|---|---|
| Chat Completions — non-streaming (entry, envelope, validation, the three translation pairs, non-streaming tool loop) | 1 file, 10 passed / 10 skipped of the filtered 20 |
| Chat Completions — streaming (text and tool loop) | 1 file, 10 passed / 10 skipped of the filtered 20 |
| Chat Completions — whole file | 1 file, 20 passed |
| Anthropic Messages regression (existing protocol) | 4 files, 53 passed |
| OpenAI Responses regression (existing protocol) | 1 file, 11 passed |
| All gateway suites | 8 files, 115 passed |
| Whole suite (inside `npm run verify`) | 82 files, 933 passed |

Commands (from the repository root):

```bash
# Chat Completions — non-streaming group
npx vitest run tests/gateway-chat.test.ts \
  -t "routes POST|rejects a Responses-shaped|validates messages|rejects a chat entry|propagates upstream|chat -> responses translates messages|messages -> chat translates the request|responses -> chat translates input|keeps assistant tool_calls|passes tool failures back"

# Chat Completions — streaming group
npx vitest run tests/gateway-chat.test.ts \
  -t "forwards text deltas|truncated stream|turns a Responses text stream|messages -> chat stream emits|responses -> chat stream emits|aggregates interleaved|chat -> chat streaming tool loop|interrupted stream|interrupted tool stream|messages -> chat streaming tool calls"

# Chat Completions — the whole file
npx vitest run tests/gateway-chat.test.ts

# Anthropic Messages regression
npx vitest run tests/gateway-detect.test.ts tests/gateway-messages.test.ts \
  tests/gateway-sse.test.ts tests/gateway-tools.test.ts

# OpenAI Responses regression
npx vitest run tests/gateway-regression.test.ts

# All gateway suites (including the row 01–04 repair regressions and D01-09 same-frame)
npx vitest run tests/gateway-chat.test.ts tests/gateway-chat-repair.test.ts \
  tests/gateway-chat-same-frame.test.ts tests/gateway-detect.test.ts \
  tests/gateway-messages.test.ts tests/gateway-sse.test.ts \
  tests/gateway-tools.test.ts tests/gateway-regression.test.ts

# Whole suite and the repository gates
npm run verify
```

`npm run verify` (typecheck, lint, `test:coverage`, build) exited `0` after the
docs and code of this record were in place; coverage `All files` was 87.72 %.

## 0.6 FAIL repair rows 01–04

Four FAIL rows reported against the 0.6 delivery were stabilized as permanent
regression tests (`tests/gateway-chat-repair.test.ts`, 23 cases; 17 red on
`7805eed`, then green). Original FAIL line numbers and samples were not
supplied in the work order, so each row binds to the reproduction recorded here.

| Row | Root cause and frozen behavior | Regression |
|---|---|---|
| 01 Request normalization | `arguments` validation accepted only strings and rejected objects; Responses shorthand messages (no `type`) were dropped. Object `arguments` is now normalized once to a JSON string (kept for every upstream); legal string arguments stay verbatim; shorthand messages expand to standard messages keeping order and semantics. | 01a–01d (object, string, mixed order, chat→Responses) |
| 02 Output mapping | `function_call_output` read `content` instead of `output`, losing or misreading the result. The `output` branch is now read per protocol; empty values keep the protocol's empty string; part arrays are concatenated as before. | 02a–02c (only `output`, `output`+`content` different, empty/parts) |
| 03 Stream error & ending | Malformed frames were swallowed; a stream without the required `finish` still synthesized a successful ending. Malformed frames now return an observable error; a missing protocol termination signal is reported as stream-incomplete; a normal ending keeps the upstream finish reason. | 03a–03j (bad JSON, non-object, `[DONE]` before `finish_reason`, EOF, legal finish) |
| 04 Tool name assembly | Streaming tool-name fragments were deduplicated by substring and leaked across calls. Names are now concatenated per call (by protocol call id / index) in arrival order and announced only when complete (a frame without any name fragment, or the finish; both the Messages and the Responses surface). | 04a–04f (single fragmented, two interleaved, single frame, done-only name, `output_index` without `item_id`) + SF-01–SF-08 |

**Protocol semantics for row 03** (the "finish vs terminator" distinction):

- **Chat Completions**: a choice's `finish_reason` is the protocol's completion
  signal; `[DONE]` is only the transport terminator. `[DONE]` without a
  `finish_reason` is stream-incomplete (error frame), never success.
- **Responses (upstream)**: `response.completed` / `response.incomplete` is
  the terminal event. `[DONE]` alone, a truncated EOF, or a non-JSON /
  non-object frame is reported as an error; no `response.completed` is
  synthesized on failure.
- **Anthropic Messages (translated entry or pass-through)**: the terminal
  signal is `message_stop` (stop reason in the preceding `message_delta`); a
  missing terminator or an error event ends the stream as an error and never
  emits a fabricated `message_stop`.
- A stream that finishes normally keeps the upstream finish reason
  (`stop` / `length` / `content_filter` / `tool_calls` → mapped stop
  reasons); an incomplete stream emits exactly one error event and no
  completion marker.

## D01-09 same-frame tool name announcement

Reported against the 8e4b358 delivery: 54 of 55 cases passed, the only FAIL was
same-frame interleaving. Original FAIL line numbers and samples were not
supplied in the work order; D01-09 is bound to the reproductions in
`tests/gateway-chat-same-frame.test.ts` (8 cases; 7 red on `8e4b358`, 1 green
control), which run through the real HTTP entry with a loopback upstream.

Frozen behavior: a Chat Completions frame can carry several `delta.tool_calls`
entries, e.g. a name prefix, an argument chunk, then the rest of the name for
the same call, or interleaved fragments for two calls. The announcement
(Anthropic `content_block_start` / Responses `response.output_item.added`) is
**bound to the name-complete signal**: it is buffered while frames still carry
name fragments, and flushed on the first frame without any name fragment or at
the finish. At the flush the full name is announced, then the buffered argument
fragments are replayed in chronological arrival order across all calls, so the
upstream interleaving is preserved. The Responses-side translator follows the
same rule.

| Case | Behavior | Red on `8e4b358` → green |
|---|---|---|
| SF-01 | chat → messages: name completed after arguments in the same frame is announced whole | `name: 'rea'` → `'read_file'` |
| SF-02 | chat → messages: two calls interleaved in one frame keep whole names, arguments and order | both announced as `'rea'` / `'ad'` → `'read_file'` / `'add'` |
| SF-03 | chat → messages: a name-only frame followed by a name-free frame announces on the name-free frame with the buffered arguments | already green on baseline (pin) |
| SF-04 | chat → messages: finish flushes a buffered block when the last frame carried a name fragment | truncated name → full name |
| SF-05 | chat → responses: same-frame interleaving announces `output_item.added` with the full name before `function_call_arguments.delta` | `name: 'rea'` → `'read_file'` |
| SF-06 | chat → responses: two calls interleaved in one frame announce whole names per call | truncated names → full names |
| SF-07 | chat → responses: finish flushes buffered items with the full name | truncated name → full name |
| SF-08 | chat → chat pass-through keeps a same-frame interleaving exactly as sent | green on baseline (scan: pass-through is frame-for-frame) |

**Scan of same-kind spots (同类全扫)**: only the two translators fed by Chat
upstream (`AnthropicFromChatStreamTranslator`, `ResponsesFromChatStreamTranslator`)
assemble names from fragments. `ChatFromResponsesStreamTranslator` and
`AnthropicStreamTranslator` receive atomic names from Responses events
(`output_item.added` / `output_item.done`), and Chat → Chat pass-through
forwards raw frames (SF-08). No other name-fragment announcement exists in
`src/gateway/`.

## Deviations and limits

- **No live third-party E2E.** Every 0.6 test runs against the loopback stub or
  the in-process gateway with a loopback upstream; no request left the machine.
  The 0.5.0 Claude Code E2E runs remain the only real-client evidence and were
  not repeated here.
- **The tool loop stays in the client** (see "Tool-loop ownership"); a gateway
  that executes tools on behalf of the caller is not part of this milestone.
- **Two combinations stay refused**: `Chat Completions → Anthropic Messages` and
  `Responses → Anthropic Messages` answer 400 `unsupported protocol combination`.
- **No version bump, tag, publish, Release or CI run** belongs to this record
  (0.6.0 is a milestone name here).
