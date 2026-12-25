# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.0] — 2026-12-25

Release round: the workbench gets one setup path — a wizard (`/setup`) for address, key and
model, results that belong to the configuration they were started for, history that marks
what a record lacks as `未知`, and evidence exports. `0.8` is a milestone name in this
file; the release is `0.8.0`.

### The workbench speaks one setup path: wizard, configuration-bound results, honest history

- **One setup entry** (`/setup`): address, API key and model name in one form, reachable from the
  first screen (`#setupEntry`) and the result page (`#setupLink`); the model is always typeable and
  a failed/empty model list is explained in place without blocking a typed model.
- **Key handling**: the saved key is shown only as a mask (`sk-••••••••01`), stored as a mask plus a
  one-way fingerprint in `setup/config.json`, kept in memory for the run and handed to the verifier
  through the environment; no log, report or run record carries it.
- **`init` reuse**: 验证接入 runs `planCodexInit` + `verifyCodexConfig` — the planner the local
  config-write page uses, then a minimal `POST /responses` — and records the outcome kind,
  failure stage and per-check evidence (`config`, `connect`, `auth`, `model`).
- **Results belong to a configuration**: the current state is `待验证` / `验证中` / `通过` / `失败`,
  derived from records whose `configId` matches the saved configuration; editing URL, key or model
  starts a new configuration, the old result stays in `/history`, and a late response only updates
  its own record (both orderings covered by tests).
- **History**: verify records appear next to run records with their check list; a record missing
  `configId` or `checks` shows what it has and marks the rest `未知` (`data-missing`). A record that
  reports `ok: true` without a check list is shown as `未知` everywhere — state, result page and
  history — never as `通过`.
- **Evidence exports**: `/history/export.json` / `.md` (`codex-compat-history-report/1`) and
  `/report/<id>/export.json` / `.md` plus `/setup/export.json` / `.md`
  (`codex-compat-setup-evidence/1`); masks and fingerprints only. A record's own export is built
  against the configuration the record carries, not the one saved at download time, so an older
  configuration's record keeps its own address, model and mask; a record with no configuration
  association exports `config: null` and still lists the record.
- Acceptance record: `docs/acceptance-0.8.md`. Tests: `tests/gui-setup-server.test.ts` (14 cases).

### Known limitations in `0.8.0`

- **A real service was not verified in this round.** The first-access path against a live endpoint
  with a real credential was not executed here (no credential supplied); the equivalent cases run
  against a controllable upstream and are green, so the real-endpoint row stays unverified.
- **One verification is one request.** Pressing 验证接入 sends one minimal non-streaming
  `POST …/responses` (`store: false`, 16 output tokens); it writes no configuration — writing
  `~/.codex/config.toml` stays on the 0.4 result panel.
- **The key lives in memory only.** `setup/config.json` keeps a mask and a one-way fingerprint;
  after a restart of the page the key has to be typed again and the first state is `待验证`.
- **Exports carry masks and fingerprints only.** No key and no response body appear in
  `/history/export.*`, `/report/<id>/export.*` or `/setup/export.*`; the history is built from
  `run.json` files in the GUI report root, so records under another root are not merged.
- **Records without evidence stay unknown.** A record that lacks `checks` is shown as all-four
  `未知` and is never mapped onto the current configuration.

## [0.7.1] — 2026-12-25

Release round: the package ships the OpenAI Chat Completions entry and its two tool loops (the 0.6
milestone), the three-protocol detection surface (0.7.0), and the four-conclusion result page with
fallback costs, slow-probe polling and the typed-model config fix (0.7.1). `0.6.0` and `0.7.0` are
milestone names in this file, not npm versions — the release is `0.7.1`.

### Local page: the three protocols on the first screen and the result page

- **The detect screen names the three protocols it can check.** OpenAI Responses (the existing full detector),
  OpenAI Chat Completions and Anthropic Messages are listed side by side with what each check does, in place of
  a Codex-only headline: Responses is the full scenario run, the other two are one minimal non-streaming text
  probe each, and the page says exactly that — no tool loop, no streaming, no grade for the probes.
- **Protocol probes run with the rest of a real run.** A real run sends one `POST …/v1/chat/completions` (Bearer)
  and one `POST …/v1/messages` (`x-api-key` + `anthropic-version`) through the product's entry, concurrently,
  redacted result records only (no key, no host in the record), and stops when a stop was requested. A demo or a
  run without a key/model records the probes as `未执行`. `protocolEndpoint` accepts a `/v1` base, a bare base or
  a full endpoint URL of any of the three protocols.
- **Results list the three protocols before the folded evidence.** Each row carries the protocol's own status
  (passed / failed / running / no-result / not-run — the same words in the result model, the run page and the
  diagnostic report), HTTP status, duration and model. Partial failure keeps whatever the other probes
  returned; a demo never reports a probe as passed.
- **One spring motion for every real interaction.** Buttons, folds, page switches and state changes share
  `--v5-spring`; reduced-motion keeps state feedback (text labels) with transitions collapsed and the spinner
  hidden. The protocol band joins the 390 / 320 / 1440 layout and contrast floors.
- **A result page says, in one of four user-readable conclusions, whether Codex can reach the gateway (0.7.1).**
  The access panel (`#access`, above the protocol rows) reads 原生兼容 / 兼容层接入成功 / 有限兼容 /
  失败或无法确认, or 检测中 while a probe is still running. The original top-level verdict is left untouched: a run
  whose native checks failed and whose converted path talked still shows its protocol verdict next to 兼容层接入成功.
  The native Responses row and the converted Chat Completions row are shown apart; when conversion is what
  worked, the page says the fallback was used and lists its real costs (one extra local hop, the full history
  resent each turn, native reasoning not forwarded), and when it was not used it says so.
- **A 检测中 row means a probe is actually running (0.7.1).** A result page that arrives before the probes settle
  polls `/api/run/<id>` and reloads when they finish (45 s cap, a failed read or timeout names 失败或无法确认); a
  record read from disk, or a run ended past the probe timeout, closes a running probe as failed. **A manually
  typed model now hands back a config snippet**: `configViewFor` reads `modelManual` before the select value.
- **Acceptance record**: [docs/acceptance-0.7.md](docs/acceptance-0.7.md). The full suite at this milestone is
  85 files / 962 tests.

### Gateway: OpenAI Chat Completions entry and the two tool loops

- **`POST /v1/chat/completions` is a third entry path.** The path decides the entry protocol
  (`openai-chat-completions`); the body never re-routes a request. A Responses-only body on the chat path is
  refused with `400` and `conflicting protocol body markers`, and chat messages / tool calls are validated
  before routing (`400 invalid messages`, `400 invalid tool calls`). The error envelope on this path is
  `{ error: { message, type, param: null, code } }`.
- **Every protocol pair reaches the gateway except the two into Anthropic Messages.** New translation pairs:
  Chat Completions → Responses, Chat Completions → Chat Completions (pass-through with only the model
  replaced), Messages → Chat Completions, Responses → Chat Completions. `Responses → Messages` and
  `Chat Completions → Messages` stay refused with `400 unsupported protocol combination`.
- **Non-streaming and streaming tool loops (client-driven).** Chat `tool_calls` become Responses function
  items or Messages `tool_use` blocks and back; each tool result travels as `role: "tool"` with its
  `tool_call_id` (or `function_call_output` / `tool_result` after translation). Streaming `delta.tool_calls`
  fragments are forwarded per `index` in arrival order, with the call id and function name preserved; the
  tests cover interleaved fragments, multi-round loops, and a broken stream where an unfinished call is never
  dispatched.
- **Streaming text**: SSE records split across network chunks are reassembled; `finish_reason` and `[DONE]`
  end the stream; an upstream interruption or a parse failure ends as a reported error frame, never a silent
  success. `--upstream-protocol` and a routes file's `protocol` accept `openai-chat-completions`.
- **0.6 FAIL repair (rows 01–04)**: object `function.arguments` is normalized once and kept as a JSON string
  for every upstream; Responses shorthand messages and `function_call_output.output` are read without loss;
  malformed stream frames and a missing `finish_reason` are reported instead of being swallowed or synthesized;
  and tool names are assembled per call when fragments arrive interleaved (or only on the done item).
- **D01-09 same-frame tool name announcement**: a Chat Completions frame may interleave a name prefix,
  argument fragments and the rest of the name for one or several calls. The announcement
  (`content_block_start` / `response.output_item.added`) is now buffered until a frame without any name
  fragment (the name-complete signal) or the finish, and then carries the full name with the buffered
  argument fragments replayed after it; the Responses-side translator follows the same rule
  (`tests/gateway-chat-same-frame.test.ts`, 8 cases; 7 red on `8e4b358`).
- **Acceptance record**: [docs/acceptance-0.6.md](docs/acceptance-0.6.md). The full suite at this milestone was
  82 files / 933 tests.

### Known limitations in `0.7.1`

- **The gateway is HTTP only.** WebSocket continuation is still not implemented; `Responses → Anthropic
  Messages` and `Chat Completions → Anthropic Messages` are refused with `400 unsupported protocol
  combination`; a `messages` → `messages` route passes through with only the model replaced.
- **Translation drops fields with no Responses equivalent.** Messages `stop_sequences`, `metadata` and
  `thinking` are dropped on the Messages → Responses leg; an invalid `function_call.arguments` becomes an
  empty `input` object on the Messages side; the tool loop stays in the client.
- **The two extra protocol rows are minimal probes.** Chat Completions and Anthropic Messages get one
  non-streaming text request each — no tool loop, no streaming, no grade; only the full Responses detector
  carries a level.
- **The access conclusion is a summary, not a test.** It is computed in the result page from the existing
  protocol rows and adds no request and no verdict change; fallback costs are qualitative (no measured
  latency or token figures).
- **No live third-party E2E was run for the Chat Completions entry.** Those gateway tests run against
  loopback stubs or an in-process gateway with a loopback upstream; the 0.5.0 Claude Code E2E remains the
  only real-client evidence.
- **It is a protocol adapter, not a credential vault.** An upstream key comes from `keyEnv` or the inbound
  request and is never logged; the gateway binds `127.0.0.1` only.

## [0.5.0] — 2026-12-24

Release round: the package gains a local protocol gateway (`gateway`) with an Anthropic Messages entry, a
Messages ↔ Responses translation layer, and a Claude Code tool loop exercised end to end against a real CLI
through that gateway.

### Protocol gateway: Anthropic Messages entry and the Claude Code tool loop

- New `gateway` subcommand: one loopback HTTP server routes by exact path —
  `POST /v1/messages` to the Anthropic Messages chain and `POST /v1/responses`
  to the Open Responses chain. The body never re-routes; conflicting bodies are
  rejected in the path protocol's error format. Each entry protocol keeps its
  own error envelope, status codes and SSE event vocabulary.
- Anthropic Messages ↔ OpenAI Responses request/response/SSE translation:
  `system` → `instructions`, text/tool blocks ↔ input items,
  `tool_use` ↔ `function_call`, `tool_result` ↔ `function_call_output`,
  `tools` / `tool_choice`, `max_tokens` → `max_output_tokens`,
  `stop_reason` and usage mapping, streamed `input_json_delta` reassembly.
- Messages → Messages is a pass-through (model replaced only); OpenAI
  Responses → Anthropic Messages upstream is rejected with 400
  `unsupported protocol combination`. Per-model routes, aliases and a default
  model are configured by CLI or a JSON routes file.
- 64 new tests (5 files) pin detection, Messages, tools, SSE lifecycle and
  Responses regression; the real Claude Code 2.1.357 tool loop was exercised
  end to end. Acceptance record: `docs/acceptance-0.5.md`. The vitest suite
  now has 79 files / 882 tests.

### Known limitations in `0.5.0`

- **The gateway is HTTP only.** WebSocket continuation is still not implemented (inherited from 0.4.0);
  Responses entry → Anthropic Messages upstream is refused by design with `400 unsupported protocol
  combination`; `messages` → `messages` passes through with only the model replaced.
- **Translation drops fields with no Responses equivalent.** Messages `stop_sequences`, `metadata` and
  `thinking` are dropped on the Messages → Responses leg.
- **Invalid tool arguments degrade.** A Responses `function_call` whose arguments are not valid JSON becomes
  an empty `input` object on the Messages side.
- **It is a protocol adapter, not a credential vault.** An upstream key comes from `keyEnv` or the inbound
  request and is never logged; the gateway binds `127.0.0.1` only.
- **One CLI version was exercised end to end.** Claude Code 2.1.357 through a local loopback gateway to a
  real Responses upstream; protocol compatibility is not task capability, and no hosted vendor is claimed.

## [0.4.0] — 2026-12-24

Release round: the local GUI can preview and write the Codex config with a confirmation bound to the
preview, send one consent-gated minimal request to verify it, and list local run history with a
comparison against the previous run.

### Codex config init and local run history

- **Codex config init.** The result page links to a preview of the change to `~/.codex/config.toml`
  (or `$CODEX_HOME/config.toml`): only `model`, `model_provider` and `[model_providers.codex-compat]`
  are managed, every other key and table is carried through, a URL with credentials is refused, the
  old file is backed up before the write, a second apply is a no-op, and a file changed after the
  preview is never overwritten silently. Only the environment variable name is written — never a key.
- **A confirmation is bound to the preview it confirms.** The preview carries a signed plan token
  holding the semantic fingerprint of the shown plan; `POST /init/:runId/apply` resolves that
  confirmed plan, rebuilds the current plan from the target file and the run snapshot, and compares
  the two. A relevant change (config file edited, deleted or a managed table added, the run's model
  changed) refuses with 409 `STALE_PLAN` and writes nothing: no backup, no temp file, no change to
  the target. Missing, tampered, foreign-route or expired tokens are refused (400/409). Non-semantic
  changes (mtime, unrelated files) still apply once; a second submission of the same plan is
  refused, and concurrent submissions of one plan let exactly one through.
- **Minimal call after init.** The page can read the written config back and send one consent-gated
  `POST …/responses` (non-streaming, `store: false`, no redirect following); the key comes from the
  form for that request only or from the configured environment variable, and never reaches the
  result, a log or disk. Failures are classified (key missing, auth, redirect, quota, 404, bad
  request, server, network) with plain-language next steps.
- **Local run history.** `/history` lists finished runs newest first from the existing on-disk
  records, compares a run with the previous one of the same masked endpoint and model using the
  CLI's own baseline rules, shows per-assertion changes, offers a one-click mock rerun, and for a
  real run links back to the detect form (address and key must be re-entered). Real endpoints stay
  masked; keys are never stored.
- The vitest suite now has 74 files / 818 tests.

### Known limitations in `0.4.0`

- **The init flow manages three config entries only.** Only `model`, `model_provider` and
  `[model_providers.codex-compat]` are written; other keys and tables are carried through untouched, and a
  URL that embeds credentials is refused. Only the environment variable name is written — never a key.
- **A preview token does not survive a restart.** Tokens are signed with a per-process secret and expire
  after 10 minutes (overridable with `GUI_INIT_PLAN_TTL_MS`); restarting the page invalidates outstanding
  previews and a fresh preview is required.
- **History reads local records only.** `/history` lists finished runs found on disk; real endpoints stay
  masked, and a real run links back to the detect form because address and key must be re-entered (keys are
  never stored).
- **The minimal call is one non-streaming request.** It sends one consent-gated `POST …/responses` with
  `store: false` and no redirect following; failures are classified, nothing about model output is graded.
- **Concurrency protection is in-process.** Check-and-apply runs in one event loop and the file is re-read
  right before the atomic rename, but there is no OS file lock — an external process writing between that
  second read and the rename could still be overwritten.
- **The v5 page stays loopback-only and speaks Chinese; WebSocket continuation is still not implemented.**
  Protocol compatibility is not task capability: a passing run says the wire format held, not that tools
  complete a task or that latency or cost is acceptable.
- **R13 and R14 were not run** and are recorded as not-run gates, not passes.

## [0.3.0] — 2026-12-23

Release round: the local GUI becomes a v5 surface — three entries, one asked question, a plain-language
result page, a model list fetched from the address in one lookup, and a redacted diagnostic report in two
languages.

### The local GUI becomes a v5 surface

- **Three entries, one asked question.** The first screen (检测) asks whether this gateway can run Codex and
  keeps to three fields — address, key, model — plus one primary button; everything else folds into advanced
  options. 我的 API and 消息 are honest empty states: the local page keeps no history and has no account.
- **The result page speaks in one model, in human words.** One result model (`src/gui/v5/result.ts`) feeds the
  conclusion (protocol pass / protocol fail / limited / account blocked / operational), three answered questions
  (can it work / what is the problem / what to use), one next step, the folded evidence (steps, counts,
  tested/not-tested lists, assertions) and the Codex config snippet only where the conclusion allows it.
- **The model list is fetched, not invented.** Leaving the address field issues one single-shot lookup (loopback
  or consented address only, no redirect following, key only in the request header); the list is searchable and
  typed by hand when the lookup fails. A stale response from an earlier address is dropped, and changing the
  address or key clears the old list.
- **A diagnostic report for copy-paste.** The result page carries a redacted Chinese/English diagnostic report
  derived from the same model; the first click opens a preview and arms the button, the second copies, and a
  failed clipboard shows a failure instead of claiming success.
- **Visual and motion floors** (10/12/6px radii, 400/500/600 weights, 100/200/250ms transitions, 44px tap
  targets, ≥4.5:1 contrast, no sideways scroll at 390/320px, `prefers-reduced-motion` disables animation) are
  pinned by `tests/gui-v5-matrix.test.ts` (45 cases) and the browser probe `npm run check:gui-acceptance`
  (69 checks, printing the minimum contrast per page).
- **A stale model lookup can no longer leave `#fetchModels` disabled.** Editing the address or key while a
  lookup is in flight releases the button at once; the late answer belongs to a dropped snapshot and neither
  fills the list nor re-enables a newer lookup. The frozen timing matrix lives in
  `tests/gui-model-lookup-timing.test.ts` (9 cases, T1–T9; red on `81f4c8d` for T2/T3/T4/T5/T9).
- **A hidden banner stays hidden.** `components.css` sizes `.banner` with `display: flex`, which beat
  the user-agent `[hidden]` rule and painted the "result expired" notice on a fresh result page (and an
  empty stale notice on the detect page). `v5.css` now hides `.banner[hidden]` explicitly; the new
  browser-probe check and a stylesheet pin keep it that way.
- The vitest suite now has 72 files / 778 tests.

### Known limitations in `0.3.0`

- **The v5 page is loopback-only and speaks Chinese.** The server binds `127.0.0.1` only, sends no
  telemetry, and its interface copy is Chinese; the diagnostic report is prepared in Chinese and English.
  我的 API and 消息 are empty states by design: no saved API list and no message history exist yet.
- **WebSocket continuation is not implemented.** The tool sends HTTP requests only; the stateful
  `previous_response_id` shape belongs to Codex's WebSocket continuation and is not exercised by a check.
- **Protocol compatibility is not task capability.** A passing run says the endpoint speaks the Codex
  Responses dialect as measured by that run; it does not measure latency, cost or whether tools actually
  complete the task, and `RESPONSES-COMPATIBLE` is not a Codex CLI compatibility certification.
- **The real-world sample is bounded and partly self-reported.** The ~35-provider count is a self-reported
  sign-up count without a complete ledger; the auditable ten-entry ledger ships in
  `docs/cases/screening-ledger.md` (two entries with raw reports and recorded SHA-256). Neither of those two
  positives is `CODEX-READY`, and the real Codex CLI end-to-end pass is a separate case.
- **R13 and R14 were not run.** R13 (a newcomer's three-model path) and R14 (an outsider given only the
  GitHub link) could not be executed in this environment; they are recorded as not-run gates, not passes.

## [0.2.1] — 2026-12-23

Release round: the HTTP contract is calibrated — stateless requests, a spelled-out continuation
shape, and assertions that read terminal and lifecycle fields the way Codex does.

### Contract calibration: HTTP is stateless, and the continuation shape is spelled out

- **HTTP requests can no longer carry `previous_response_id`, and always say `store: false`.** A single
  boundary (`src/http-boundary.ts`) runs inside the only HTTP exit (`Runner.execute`): a non-null
  `previous_response_id` is stripped on every request path — first request, streaming, non-streaming, tool
  continuation, retry and anything handed in by hand — and `store: false` is forced. The check-side view of
  a request goes through the same function, so the report describes the payload that was actually sent.
  `D-STATEFUL-CONTINUE` keeps its id but drops to **warning**; the three `D-STATEFUL-*` ids are reported as
  `not-applicable` on HTTP runs, because that shape belongs to WebSocket continuation.
- **Scenario d replays the full ordered transcript over HTTP, twice.** `D-HTTP-STATELESS-REPLAY`
  (**critical**) grades the exact shape: `store: false`, no `previous_response_id`, `instructions` before
  `input`, then user → assistant → `function_call` → `function_call_output` → further user, with the real
  ids the first leg created. The streaming replay and the non-streaming replay each answer to
  `D-HTTP-STATUS` (critical); a non-2xx on either leg ends the run at `NOT-READY`.
- **`B-OUTPUT-ITEM-DONE` is critical** and enforces the lifecycle: `output_item.added` →
  `output_item.delta`s → `output_item.done` exactly once → no further deltas → `response.completed` not
  earlier than any `done`; a tool call is only dispatchable from its `output_item.done`.
- **`C-FUNCTION-CALL-ITEM` is separated from text**: the function call is read from the
  `output_item.done` item (status `completed`, `name`, `call_id`, arguments JSON; partial deltas tracked
  separately), and an `output_text` message can no longer stand in for it.
- **`B-TERMINAL-RESPONSE-ID` (critical)** requires a non-empty `response.id` on the terminal event,
  across success, tool, failed, cancelled, timeout and broken-stream endings.
- **`A-USAGE-OBJECT-SHAPE` (critical)** grades the usage object on both non-streaming and streaming paths:
  missing policy, type requirements for `input_tokens`/`output_tokens`/`total_tokens`, `details` as objects
  or absent, and the streaming `usage` block.
- **The registry now holds 68 assertion ids** (36 critical, 32 warning); a healthy mock run reports 67 of
  them and 77 rows, reading `RESPONSES-COMPATIBLE (58/77 assertions, 7/8 requests)`. README (EN/ZH),
  `docs/how-it-works.md`, `docs/limitations.md` and `docs/assertion-policy.md` were regenerated from the
  same source; the registry/docs/pipeline/scenario tests carry the new red-then-green pins.

### Acceptance re-run repair

- **`C-FUNCTION-CALL-ITEM` now grades the closed item itself.** A `function_call` item that closes through
  `output_item.done` must carry `status: "completed"`, a non-empty string `id`, `name` and `call_id`, and
  `arguments` that parse as JSON; `status` missing, `null`, empty, unknown or of the wrong type fails the id
  instead of passing.
- **`B-OUTPUT-ITEM-DONE` rejects ghost and duplicated lifecycles.** An item must be announced by
  `output_item.added` before it closes; a done-only item, a second `added` for the same id, a done for an
  unknown id, a missing/empty/wrong-type id and an unknown item type all fail, and the failure names the item
  and the broken lifecycle constraint.
- **The lifecycle invariants are now enforced on both sides.** Within one response, `item.id` ↔
  `output_index` is a two-way unique binding: two ids claiming the same index, or one id moving to another
  index, both fail and the message names the index(es) and the id(s). `item.type` must be a known type on
  `added` and on `done`, and must be identical between the two; a type that is unknown or changed fails with
  both values in the message. The accepted shapes (two items on different indexes, a reasoning item plus a
  completed function call, an unknown SSE event name as a warning, an empty stream skipped here) stay green.
- `tests/item-contract-repair.test.ts` pins 55 cases (B1-1…B1-18 boundary rows included; red on `9576702`
  for the index-reuse, done-side-type, type-change and id-index cases, green after the repair), including
  idempotency and `analyzeStream`/`runScenario` agreement on the same event sequence; the repo
  probe `npm run check:contract-probe` (`scripts/contract-probe.mjs`) re-runs them and checks the test totals
  quoted in `README.md`, `README.zh-CN.md` and `tests/README.md` against `vitest list --json`.

### Known limitations in `0.2.1` (unchanged here unless listed above)

- **WebSocket continuation is not implemented.** This release calibrates the HTTP contract only: the tool
  sends HTTP requests and has no WebSocket transport. The stateful `previous_response_id` shape belongs to
  Codex's WebSocket continuation; the three `D-STATEFUL-*` ids are reported as `not-applicable` in the HTTP
  scenario, and the continuation matrix in `docs/assertion-policy.md` is documentation, not an exercised
  check (the custom-provider default `supports_websockets: false` is recorded there for the same reason).
- **Protocol compatibility is not task capability.** A passing run says the endpoint speaks the Codex
  Responses dialect as measured by that run; it does not measure latency, cost or whether tools actually
  complete the task, and `RESPONSES-COMPATIBLE` is not a Codex CLI compatibility certification.
- **The real-world sample is bounded and partly self-reported.** The ~35-provider count is a self-reported
  sign-up count without a complete ledger; the auditable ten-entry ledger ships in
  `docs/cases/screening-ledger.md` (two entries with raw reports and recorded SHA-256). Those two positives
  ran one gateway, one model, one workflow; neither is `CODEX-READY` (`cliSmoke` is null), and the real
  Codex CLI end-to-end pass is a separate case (`docs/cases/l2-self-hosted-gateway.md`).
- **R13 and R14 were not run.** R13 (a newcomer's three-model path) and R14 (an outsider given only the
  GitHub link) could not be executed in this environment; they are recorded as not-run gates, not passes.

## [0.2.0] — 2026-12-22

Release round: the local GUI ships inside the npm package, the result page speaks in four
conclusions, and the three new-user frictions found against `0.1.6` are fixed.

### The three new-user frictions found against `0.1.6`, fixed in `0.2.0`

- **A run without a credential sends nothing, loopback included** (DB-002). It exits `2`, prints no verdict
  line and puts zero requests on the wire, for a loopback target, a remote one and an `--api-key-env` variable
  that does not exist; `--mock` and `doctor` stay the two documented exceptions. The behaviour is pinned by
  `tests/no-key-contract.test.ts`, which counts the requests with its own stub, and the pre-change behaviour is
  reproduced by disabling the guard: a keyless loopback run then posted five `/v1/responses` requests and
  exited `1` after warning that it would not.
- **A restricted run says so wherever a single line is read** (DB-003). `--only` runs exit `2` with `· PARTIAL`
  in the `--quiet` summary and the restricted scope marked in all four formats; `--allow-partial-exit-0` is the
  documented opt-out for a deliberate narrow gate, and the marker stays on every output. The default was
  already `2`; what was missing was the marker a pipeline greps (`tests/partial-run-marker.test.ts`).
- **Advice carries the layer it belongs to** (DB-005). A failure that never reached HTTP (`connection`: refused,
  unresolved, deadline with the socket open, accepted and never answered) now yields connection-layer advice
  and no route or base-path advice, with the heading saying so. The layer travels as `verdict.failureLayer` and
  as `layer` on each `fixes` entry; the other three formats print it next to each fix and name it once when the
  whole run sits there (`tests/failure-layer.test.ts`).
- **Three `F-CONNECTION-*` entries were added to the advice library**, deliberately outside `fixes` /
  `allFixes()`: `tests/registry.test.ts` and the 18-entry documentation gate in `docs/fixes.md` govern that
  list, so connection advice travels in its own list together with its layer.
- **The README leads with the two commands and how to read the one-line verdict** — what the level, the
  `n/67` coverage counter and the `n/8` request-budget denominator each mean, and that a missing key is a
  refusal rather than a warning. The `--only` syntax is documented as measured (a single value, no list, a
  repeat replaces the earlier one) and the GUI screenshots are marked as next publish's work rather than
  replaced by a mock-up.

### Stage 1 of the local GUI (shipped in `0.2.0`)

- **`gui/d03/` renders a committed verdict report as a page a reviewer can read.** It is a view over the
  report and never over the run: the level, the ceilings, the counters and the failure blocks are quoted with
  the field they came from, and the page recomputes, promotes and demotes nothing.
- **The four questions are answered in a fixed order** — conclusion, evidence, what the conclusion at most
  supports, what is still unverified — with the source badge (`模拟来源` / `真实来源`) above the level, so a
  mock run cannot be mistaken for a gateway run.
- **The two ceilings are shown as a rank comparison, never as a number.** No subtraction, no percentage, no
  combined score; the ladder marks which rung is active and says when only one of them is.
- **Four counters come from the assertion rows themselves** (`pass` / `warn` / `fail` / `skip`), and
  `scope.notTested` stays a separate list: not applicable is not a fifth counter and not a pass.
- **Failure blocks keep the fixed five parts** (expected, actual, cause, impact, remediation); a field the
  report does not carry reads `未提供` instead of a plausible value.
- **Exception states are distinguishable and never blank.** An empty file, bytes that are not JSON and valid
  JSON that is not a report each render their own banner, keep every answer at `未提供`, and ship a rendered
  body in the HTML so a reader without JavaScript still sees the page (`tests/gui-page.test.ts`).
- **The page opens from `file://` and makes no network request**, and the build refuses to embed samples that
  match a secret pattern. Sample provenance is recorded as a repository-relative path or an external label,
  never an absolute path from the machine that built it.
- **Not in the published `0.1.6` tarball.** `gui/` and `scripts/build-gui.mjs` are outside `files[]`, so the
  packaged entries are unchanged for this round; the tree's own tarball grows by the one docs page this round
  adds. Neither a version bump nor a publish belongs to this round.
- Field-by-field mapping, sample hashes and replay commands: [`docs/gui-d03-field-map.md`](docs/gui-d03-field-map.md).

### Stage 2 of the local GUI (shipped in `0.2.0`)

The start page and the run page, with the execution side that connects them. Still in the tree only, still out of
the npm tarball, and the CLI's own behaviour is untouched by all of it.

- **D01 (start)**: the form and its preview, with the rule that the previewed argv *is* the argv the execution side
  runs. A real endpoint needs an explicit confirmation flag; an endpoint the URL policy cannot classify is shown
  as `来源归属未确认` rather than blocked, and its conclusion is not raised on that basis. The key is an
  environment variable *name*: a literal key is refused, and the value is only ever resolved inside the CLI's
  process.
- **D02 (run)**: the six lifecycle states in words (`待执行 / 执行中 / 正在停止 / 已停止 / 已完成 / 执行异常`),
  a per-scenario counter table, and the recovery options. A stop is reported as what it is — the local process is
  gone, the in-flight request is not promised cancelled — and a stop that arrives before the run starts means the
  run never starts.
- **Counters keep their meaning**: `通过 / 注意 / 失败 / 跳过 · 不适用 / 跳过 · 未验证` stay separate, a counter
  the report does not carry reads `未提供` instead of `0`, and an unselected scenario is not counted as a failure.
- **Execution side** (`scripts/gui-run.mjs`): loopback only, no keys in logs or responses, run output under the
  ignored `gui-reports/`, and a run snapshot that absorbs the report the CLI actually wrote.
- **Tests**: `tests/gui-d01-view.test.ts`, `tests/gui-d02-view.test.ts`, `tests/gui-run.test.ts` (24 cases), the
  last one driving a real server on loopback.
- **Docs**: `docs/gui-local.md` describes starting the page, its dependencies, the call boundary and the page map.

### Stage 3 of the local GUI (shipped in `0.2.0`)

The step editor (R04) — the document and evidence work surface — in the shape the frozen matrix
allows at this stage.

- **The document is the unit.** `src/gui/r04-view.ts` holds `R04Document`: add, edit, delete, move,
  undo and redo, plus evidence rebinding. Merging, splitting and complex gap-filling are listed on
  the page as deliberately deferred by the matrix, so the page names them instead of offering
  controls that do nothing.
- **Rebinding evidence is a product change, not a read-only interaction.** It takes the same commit
  path as every other edit: onto the undo stack, the quality result marked expired, and the step's
  verification set back to `pending` with a note that the previous result no longer holds. Pointing
  a step at a frame the file does not carry rebinds it to *nothing* and says so — no substitute
  reference is ever invented.
- **1–500 steps is enforced at the boundary.** A 501st step and a delete that would empty the
  document are both refused, and the refusal is printed on the page.
- **Locating works both ways.** `locateStep` reports a missing, out-of-range, trailing-character or
  non-numeric selector instead of quietly falling back to the first step, and `locateFrame` answers
  for a frame index, a frame id, a timestamp and a legacy field. A frame several steps share is
  called out on each of them, and the first, last and refined frames are summarised above the list.
- Page: `GET /r04` in `scripts/gui-run.mjs` (`?sample=`), with `POST /api/r04/op` for the edits —
  `303` back to the editor, `400` for a keyword it does not know. It opens the committed sample
  `src/gui/r04/samples/sop-mock-real.json`, a real `steps.json` from a mock run, and shows the
  document's own quality block, its mock-run markers and the call boundary.
- Tests: `tests/gui-r04-view.test.ts` (18) and `tests/gui-r04-render.test.ts` (7).

### Stage 3, second surface: the R02/R03 import, confirmation and processing pages (shipped in `0.2.0`)

Two pages over one task state — the matrix makes that a hard constraint, because two pages
keeping their own progress are two pages that will disagree.

- **Three privacy layers, printed separately.** `src/gui/r02r03-view.ts` builds the framed
  preview, the sent copy and the outbound scope as three rows with their own basis. A framing
  preview is labelled `加框预览（原图未打码）` and never presented as a redacted image; where the
  build cannot show the real outbound copy it writes `无法核实` and produces no look-alike in its
  place; and the page never makes a redaction promise it cannot prove.
- **The confirmation carries its own meaning.** The control reads `确认并发送到 <endpoint>（会外发：
  …）` rather than "下一步", it is disabled while a blocker stands, and editing or regenerating the
  preview marks the earlier confirmation as no longer applying to the current content.
- **One state, two readings.** `buildR03View` reads the same object as `buildR02View` and prints the
  same task id and content fingerprint; the failure block names the stage that actually failed and
  lists only the recoveries this build can carry out. Defects that are open (F-03, R-01) are printed
  with the reason a status word cannot close them.
- **No model calls behind a button.** Preview, edit, cancel and the demo confirmation all leave the
  model-call counter at zero, which is what the frozen acceptance asks for.
- Pages: `GET /r02`, `GET /r03` and `POST /api/r02/op` in `scripts/gui-run.mjs`. The state is a demo
  seed — the real import/confirm chain is accepted in stage 5, once the privacy defects are closed.
- Tests: `tests/gui-r02r03-view.test.ts` (14) and `tests/gui-r02r03-render.test.ts` (8).

### R01: the workspace list and the reconnect path (shipped in `0.2.0`, closes stage 2)

- **A run survives the page that started it.** Every transition writes `gui-reports/<runId>/run.json`; `/runs` reads
  those files and lists each run with its state, mode, start time, exit code and a way back in. A file that cannot be
  parsed is counted and reported on the list page rather than hidden.
- **An expired record is kept, not offered.** A record past its 24-hour window is marked expired and trails
  "archive only, no reconnect": the rule is that an expired or evicted task must not still look continuable.
- **Reconnecting reads from disk.** `/run/<runId>`, `/api/run/<runId>` and `/report/<runId>` fall back to the record
  when no live process holds the run, say so on the page, offer no poll and no stop, and a stop request against a
  finished record answers 409 instead of pretending to cancel something.
- **Tests**: `tests/gui-runs-history.test.ts` (10 cases) drives a real server against seeded records.

### R01: the cross-project view (shipped in `0.2.0`, second half of stage 2)

- **`/projects` reads a snapshot; it never collects one.** `scripts/project-snapshot.mjs` (new, `npm run
  snapshot:projects`) measures what a local command can observe — git state, the archived verdict reports, the
  docs page count, the export artefacts — and writes `gui-reports/projects.json`. Every dimension it did not
  collect stays `未提供` with the reason in its basis column; nothing is inferred into a value.
- **Five dimensions, five rows, no summary badge.** Processing, privacy, verification, documentation and export
  are printed separately, and the page says so: no fused badge, no second set of state machines. A missing
  dimension reads `未提供` and is not a pass.
- **Staleness is decided when the page is built, not when the snapshot is written.** A snapshot older than 24
  hours is `已过期` and offers no further action; an explicitly evicted project is expired even without a
  timestamp.
- **The page states what it cannot know**: a missing snapshot file, or one that does not parse, is reported as
  such and never falls back to an older file or to placeholder projects.
- **Tests**: `tests/gui-r01-view.test.ts` (10 cases) pins the separation, the `未提供` rule and both expiry paths.
- **Still out of the tarball, still no version bump** — this half changes no CLI behaviour.

### Stage 5 of the local GUI (shipped in `0.2.0`, R06 export and privacy)

- **The export confirmation panel, without the standalone page the frozen matrix cut.** `/r06` prints the four formats with the evidence behind each availability claim; a format this round did not re-run reads `未在本版复核` rather than available.
- **Baseline artifacts stay labelled as baselines.** The four files measured before the rec2sop audit fixes are listed with their sizes and sha256 prefixes under `前置基线（修复前）`, never as this round's result.
- **Recovery facts name their witness.** F-02 rollback, F-03 pre-redaction persistence, R-01 redaction survival, PDF pagination and the preview race are each shown as established by the audit test `tests/test_audit_fix_20261219.py` in checkout `30387ed` — 8 passed locally, working tree unchanged — while R-A08 (unwritable target) stays `未提供` because this round did not run it.
- **Privacy stays bound, or says it is not.** The confirmation binding carries the stage-3 evidence (an edit invalidates confirmation, four pages report zero model calls, cancel returns to unconfirmed); the real-endpoint "declared equals sent" claim stays `未提供`.
- **Two rules the panel repeats instead of bending:** the file is what gets checked, not the page; and report-export and privacy-export vocabularies are never merged into one status.
- **R05 and D05 are named as not delivered.** R05 stays conditional — reopening regeneration would require a safe merge to ship with it, and this build does not reopen it — and D05 stays deferred; the page lists both rather than implying them.
- **Tests:** `tests/gui-r06-view.test.ts` (8) and `tests/gui-r06-render.test.ts` (7).



- **A history page that is only a history page.** `/d04` lists the reports on disk — the run record in `gui-reports/<runId>/run.json` and the report written beside it — and prints the configuration as it was at detection time next to the current inputs, in separate panels. Opening a report reads; it never writes back into the form, so nothing is prefilled and no request is issued by looking at history.
- **The record now carries the configuration it ran with.** Each transition writes `config` into the run record (mode, endpoint, model, key environment-variable name, scenarios, limits, consent flags) — the snapshot D04 compares against, and never a key value.
- **The mock badge survives into history.** A simulated run is listed as `模拟（不外发）`; the report's own `mode` decides, not the page.
- **Losing evidence loses the action.** A row whose report file is gone, or whose record is past its 24-hour window, keeps its row and its explanation and offers no open link — the expired-record rule the workspace list already follows.
- **Redaction is quoted, not recomputed.** The endpoint display, class and notes come from the report's own already-redacted fields; `protocolCeiling` and `evidenceCeiling` are printed as levels, with no subtraction, percentage or invented composite grade.
- **A report that outlived its record is shown, not hidden.** A report directory without `run.json` is listed with its report facts and a note that the run's configuration and end state cannot be checked.
- **The deferred capabilities are named.** Search, tags, bulk actions and filtering are stated as not delivered in the first version, and the page contains no such control.

### The local GUI ships in the package, and the result page speaks in four conclusions

The stages above were reachable only from a checkout; this round makes the page part of the package and makes the
result page say what its conclusion is.

- **The page ships in the tarball.** `scripts/build-gui-server.mjs` bundles the server into `dist/gui/server.js`,
  `dist/gui/**` sits inside `files[]`, and `check:pack` requires `dist/gui/server.js`, the three stylesheets, the
  static result page and the export fixture while keeping the `gui/` sources out. The tree's tarball grows from
  36 entries to 58, 21 of them under `dist/gui/`; the published `0.1.8` tarball has none of them and no `gui`
  command (`--help` lists `check / codex-smoke / doctor / fixes / help / mock`), which the READMEs now say with
  the version boundary instead of implying the command already works.
- **`codex-compat gui` starts that page.** `127.0.0.1` only, default port `4517`, prints `GUI_PORT=<n>` and the
  address actually bound; a busy port is replaced by a free one and the printed address is the real one.
- **The result page reaches four conclusions, in words**: usable (`能用`; `能用，但有保留` when warning-level
  failures came up), operational (`未通过：卡在端点或账号侧`), unusable (`不能用：协议层不兼容`) and not measured
  (`没测完` / `没测出来`), with a tone word beside the headline — the class name is the code's own, so a released
  description cannot quietly rename it. An operational failure is judged on the HTTP status (401/402/403/404/429, or an upstream
  5xx) and gives quota, credential or route advice — never protocol advice; a partial run that also hit a critical
  failure stays `不能用`, never `没测完`.
- **The main area carries no internal words.** Assertion ids, `verdict.level`, `incomplete=true` and absolute
  paths moved into the collapsed technical detail, which now also quotes the report's own wording for the
  expected / cause / remediation lines; a 64-character token inside that fold wraps instead of widening the page.
  The scan covers the neutral pages too (the workspace page's empty state used to name `D01`, and the document
  editor's own note opened with `R04`). Pinned by `tests/gui-main-area-words.test.ts`, `tests/gui-d03-render.test.ts`
  and the 390 px pass.
- **The visual gates are measured, not eyeballed**: radius 10 px for controls, 12 px for surfaces, 6 px for
  badges; weights `400/500/600`; motion `100 ms` for a press, `200 ms` and `250 ms` for a state or page change;
  44 px touch targets; no horizontal overflow at 390 px; and **every word colour the pages use clears 4.5:1 on the
  surface it actually sits on** — computed from `tokens.css` by the test and measured on every rendered text node
  by the probe, which is how `#0062CC` for links, `#1a7a35` for the pass word, `#67676c` for secondary text and
  `#616168` for the "not measured" family got their values (the earlier claim of "link/accent contrast at least
  4.5:1" was false for accent-as-text and for the not-measured word on the failure card's tint). Pinned by
  `tests/gui-styles.test.ts` and the packaged-page probe (`npm run check:gui-acceptance`, 45 browser checks).
- **README and `docs/gui-local.md` tell the same story as the code**: starting from a checkout or from the
  packaged CLI, loopback binding, the DEMO run, what a live run costs, and how a key is handed over — into the
  child's environment, never the command line, a log, a response or a run snapshot.

### Known limitations in `0.2.0` (unchanged, not fixed here)

- **Contract calibration is not finished.** The grading of `output_item.done` and the other
  assertions on the calibration list is provisional, and added-only protocol variants can
  produce false positives. Calibration is scheduled for `0.2.1`.
- **`previous_response_id` wording awaits the Astra final review.** This version does not
  claim the wording was downgraded or changed; the unified wording is scheduled for `0.2.1`.
- **Protocol compatibility is not task capability.** A passing run says the endpoint speaks the
  Codex Responses dialect as measured by that run; it does not measure latency, cost or whether
  tools actually complete the task, and `RESPONSES-COMPATIBLE` is not a Codex CLI compatibility
  certification.
- **The real-world sample is bounded and partly self-reported.** The ~35-provider count is a
  self-reported sign-up count without a complete ledger; the auditable ten-entry ledger ships
  in `docs/cases/screening-ledger.md` (two entries with raw reports and recorded SHA-256). Those
  two positives ran one gateway, one model, one workflow; neither is `CODEX-READY` (`cliSmoke`
  is null), and the real Codex CLI end-to-end pass is a separate case
  (`docs/cases/l2-self-hosted-gateway.md`).
- **R13 and R14 were not run.** R13 (a newcomer's three-model path) and R14 (an outsider given
  only the GitHub link) could not be executed in this environment; they are recorded as
  not-run gates, not passes.

## [0.1.8] — 2026-12-21

Release round: the version a build reports is tied to the version the package declares.

### Version self-identification in `0.1.8`

- **`--version` and the report's `tool.version` agree with the package version again.** The `0.1.7`
  build reported `0.1.6`: `package.json` was bumped for the release and `src/constants.ts` was not, so
  every report that build wrote stamped `"tool": { "version": "0.1.6" }` while npm served the tarball
  as `0.1.7`. `0.1.7` stays on npm as published and is not re-announced; the fix lands here.
- **Added `tests/version-consistency.test.ts`** — the cross-source assertion that did not exist. It
  compares the version the build bakes against the version `package.json` declares, and it holds the
  literal pinned in `tests/cli-arguments.test.ts` against the constant so the two can no longer drift
  together unnoticed. `tests/baseline.test.ts` compared the constant against a fixture it had built
  from that same constant, which is why `npm run verify` stayed green while the build misidentified
  itself.
- The samples in `examples/verdicts/**` are regenerated from the built CLI, so their `tool.version`
  follows the constant instead of a stale sample; README (both languages) carries the version pointer
  it should.

### Known limitations in `0.1.8` (unchanged, not fixed here)

- DB-002: a loopback run without a key still sends a request.
- DB-003: the exit code and quiet mode carry no `PARTIAL` marker.
- DB-005: the route advice after a connection failure is misleading.
- O1: the local GUI test's race against the focus snapshot remains unfixed (intermittent; a clean
  re-run passes).
- A real end-to-end Codex CLI session remains unverified, and `RESPONSES-COMPATIBLE` is not a Codex
  CLI compatibility certification.

## [0.1.7] — 2026-12-21

Release round: the offline `doctor` command, and the execution facts a run produces carried from the wire into the verdict and into all four channels. A rejected credential withdraws the verdict instead of publishing a rung, and a body read that died mid-stream reports the bytes it carried instead of looking like a complete empty body.

### `doctor` and the real-world validation note in `0.1.7`

- **Added `codex-compat doctor`**: the offline counterpart to `check`. It reads a Codex CLI config
  (`~/.codex/config.toml`, `$CODEX_HOME/config.toml`, or `--config <path>`), prints the provider, the `base_url`,
  the request URL the CLI composes from that base URL, the `wire_api`, and whether the variable named by `env_key`
  exists and is non-empty — its value is never printed, stored or sent — sending **no request**, needing
  **no network**. It reports the patterns that
  still look like a working config: `/v1` doubled (`…/v1/v1`) or missing, a `base_url` that already ends in
  `/responses` (the CLI appends its own), plain `http` to a host that is not this machine, and a `wire_api` that is
  not `responses`. Exit codes: `0` no configuration problem, `1` configuration problems found, `2` the file is
  missing or cannot be parsed. Its TOML reader is in-tree (`src/doctor/toml.ts`) — no dependency was added.
- **README, both languages**: an *Early real-world validation* section next to *Tested endpoints*. It records that
  the ~35 screened providers were a self-selected sample rather than a representative market survey, and that the
  one-gateway end-to-end Codex CLI run shows a working integration path for the tested gateway and setup — not
  broad provider compatibility, multi-gateway coverage or universal compatibility across models and configurations.
  No verdict wording was changed.
- Tests: `tests/doctor.test.ts` over seven fixture classes in `tests/fixtures/doctor/` (`ok`, `double-v1`,
  `missing-v1`, `duplicated-responses`, `plain-http`, `missing-base-url`, `bad-toml`), including one case that
  asserts a sentinel key value never reaches the report or the printed text.

### Execution facts in `0.1.7`

- **One fact chain from the runner to the verdict.** A failed request carries its HTTP status, its
  `RunnerError.kind`, the response stage and the capture through one structure instead of re-deriving them from
  prose. A 2xx that ends in a transport error keeps its status instead of losing it, a refused redirect keeps its
  `3xx` and records the hop, a redirect drain is bounded by `maxResponseBytes` and no longer swallows a stall, and
  one deadline covers the whole chain instead of being reset per hop.
- **Headlines follow the structured facts.** The classifier reads the status and level of the failing rows
  instead of a hand-maintained id list and a regex over the `actual` text; auth, rate-limit, server, no-response,
  read-failure, request-refused and no-record each get their own headline, and "no response at all" stays
  distinguishable from a response that arrived empty. Regression: `tests/http-facts.test.ts`.
- **A refused credential withdraws the whole verdict.** `Verdict.finalState` (`adjudicated` / `refused`) and
  `refusal` travel in the JSON report; the terminal prints `NO VERDICT` and the run exits 2. The ceilings, the
  completeness note, the per-row `fixId` and the fixes section are withheld in all four channels, so `NOT-READY`
  can no longer be read out of a document the terminal called `NO VERDICT`, and the recommendation list is empty.
  One definition (`src/report/refusal.ts`) decides the refused state for the four renderers instead of each
  testing `finalState`. A 5xx is classified at the entrance — before the expected-status comparison — as an
  operational failure carrying the redacted upstream summary, with the two route hints withheld.
- **The budget fact is a field, not prose.** `Verdict.budgetExhausted` is serialized, so a run that stopped
  itself is readable without parsing the `reasons` text; a budget stop met inside scenario `d` is re-thrown and
  reported by the run instead of being written down as "this gateway cannot continue", the rows written before
  the stop survive, and the remaining legs are skipped.
- **`responseBodyBytes` and `responseBodyIncomplete` reach all four channels.** The pair is written together on
  every row a scenario produced from a capture, rendered as `64 bytes (incomplete) in 48ms` in the terminal,
  Markdown and HTML reports and as two structured fields in JSON, and emitted as an explicit `false` on a
  complete body — so "read, and it finished" stays readable next to "nobody recorded a body". A response that
  arrived complete and empty and a read that died before the first byte are no longer the same document.
- **The redirect drain keeps what the dead read carried.** The drain and the graded path share one function
  (`absorbFailedBodyRead`) instead of two copies that had already drifted, so a hop that answered 64 bytes and
  then dropped the socket no longer reports `0 bytes`. A failure that never reached a complete response marks the
  read short there too, while `httpStatus` stays absent on those rows — which is what keeps "no response arrived"
  separate from "a response arrived empty".
- **Every row a leg produced carries that leg's facts (O-A).** The three continuation legs used to tag their
  rows where the headers arrive, before `statusGate` wrote the one row that carries `D-HTTP-STATUS`, so the status
  row was the only row without them. The facts are now applied once the leg has finished, and a followed redirect
  reports `responseBodyIncomplete: false` instead of looking unread.
- **An override's facts are copied, not dropped (R1).** `resolve()` accepted `responseBodyBytes` and
  `responseBodyIncomplete` from an override and discarded them, so scenario `d`'s failed-request row reached the
  report with neither. Regression: `tests/continuation-transport-facts.test.ts`.
- **A run restricted with `--only d` that passes every selected check no longer reports `NOT-READY`.** It
  reports `RESPONSES-COMPATIBLE` with exit 2, `incomplete`, and reasons that name the partial coverage — a
  restricted run is not a failed run, and it is not a complete pass either.
- **One refused continuation leg is a warning, not a failure.** The two continuation legs are alternative paths,
  so a single refused leg is a warning while `D-AT-LEAST-ONE-CONTINUATION` keeps the critical weight; the
  registry, [`docs/assertion-policy.md`](docs/assertion-policy.md), both READMEs and the pinned tests move with
  it. `--dry-run` plans without a key and prints the URL it would call.
- **The suite brings its own variables.** The transport-failure case sets `CODEX_COMPAT_TRANSPORT_KEY` before the
  child server is spawned, so `npm run verify` no longer depends on a variable the machine happened to have left
  unset.

### Known limitations in `0.1.7`

- **O1, the local GUI tests' snapshot race, is not fixed.** `tests/gui-run.test.ts` and
  `tests/gui-runs-history.test.ts` can disagree about a seeded run record; it is intermittent and passes on a
  clean re-run. Registered, not claimed as fixed.
- **`previous_response_id` keeps its critical reading.** No wording or weight changed in this round.
- **New-user test findings carried to the next version, not claimed as fixed here:** DB-002 (a loopback run
  without a key still sends a request), DB-003 (the exit code and quiet mode carry no `PARTIAL` marker), DB-005
  (the route advice after a connection failure is misleading). All three were observed against `0.1.6`; the
  absence of the `doctor` command (DB-001) is answered by this round, the other three are re-measured next round.

## [0.1.6] — 2026-12-20

Published on npm as `codex-compat-cli@0.1.6` (`dist.shasum 4b227d54ca740e7ee0bee20797738940157802b5`, 32 files,
561.6 kB) and tagged `v0.1.6` with a GitHub prerelease. Judgment round: the four-way audit's P0s land here — a
mock run can no longer publish a CLI rung, `codex-smoke` goes through the URL policy, the verdict is clamped to
what the evidence in the run justifies, failure injection is scoped to the trace each mode declares, and a late
`response.created` is graded as metadata instead of as a missing event.

### Argument and input validation in `0.1.6`

- **Argument-parse errors no longer masquerade as a compatibility verdict (WKBD P2).** Commander exits 1 on an unknown option or a missing value, which this tool reserves for "endpoint judged, below the floor". `main` now converts commander parse refusals to exit 2 while leaving `--help` and `--version` at 0. Regression: `tests/cli-arguments.test.ts`.
- **`--min-level` is validated before anything runs (WKBD P3).** A bogus level used to produce a full five-scenario report on stdout and only then fail with exit 2; it now refuses before building a config or spending requests.
- **Scheme-less base URLs say what was assumed (WKBD P3).** `not-a-url` is still promoted to `https://not-a-url/...` and still refused without `--allow-remote`, but the refusal now says `no scheme in --base-url; assumed https://…` instead of looking like a missing remote opt-in. Only the normalized host is echoed, never a query secret.
- **`--model` under `--mock` is no longer silent (WKBD P3).** The report records the requested value, but the fake endpoint replays fixed fixture responses; a warning says so in stderr and in the endpoint notes.
- **`--out-base` is validated up front (WKBD P3).** Over-long names, path separators and reserved characters are refused before a request is spent, instead of failing at `writeFileSync` with a bare ENOENT after a complete run.

### Judgment authority and consent gates in `0.1.6` (four-way audit round)

- **`--mock` and `--codex-smoke` are now refused instead of publishing a CLI rung.** The bundled fake
  endpoint is served by this same process and the CLI session is driven synchronously, so the smoke run
  blocked the server it was talking to and the session it did record was recorded against the fixture —
  then folded into the verdict as `CODEX-READY`. Combining them exits 2 before a config is built.
- **A mock run can no longer publish a CLI rung, even when a session was recorded.** `cliVerified` and
  `cliLevel` are withheld when `--mock` is active, and the reason says why. Defence in depth: a baseline or
  a hand-built report from an older build cannot carry the claim forward either.
- **The verdict is clamped to what the evidence in the run can justify (`evidenceCeiling`, `scope`).**
  Three things that used to be published as an unqualified level now cap it: a run restricted with `--only`
  (a partial run is not a complete pass), a run that stopped early, and — new — a run where a critical check
  the registry declares produced **no record at all**. The clamp also withholds the two upper rungs when the
  run does not cover the whole surface. `scope` (`complete` / `restricted` / `partial` / `withheld`) travels
  in JSON, markdown, HTML and the terminal report, and the reasons name every input to the clamp.
- **`codex-smoke` goes through the URL policy, with the same opt-in flags as `check`.** It used to hand the
  Codex CLI — and the operator's key with it — to any host `--base-url` named, while `check` refused exactly
  those. `--allow-private` and `--allow-remote` now exist on this command too, and the gate runs **before the
  CLI is looked for**, so a machine without `codex` cannot mask the refusal. Regression:
  `tests/codex-smoke-url-policy.test.ts`.
- **Failure injection is scoped to the trace each mode declares.** A mode used to be applied to every trace
  of every queue and then decide for itself whether to fire, so `fail-no-tools` rewrote scenario `d`'s
  continuation leg and `fail-http` rewrote all of them: the evidence mixed "the defect under test" with
  "everything else this mode touched". `FAIL_MODE_TARGETS` declares the scope, `applyFailMode` enforces it
  by requiring the caller to name the trace, and a trace outside the list is served untouched. Regression:
  `tests/mock-transforms.test.ts` (asserts the *same object* comes back).
- **DNS is disclosed, not fixed.** The URL policy classifies the endpoint as written and never resolves it,
  so a hostname whose answer changes — or one that resolves into loopback or private space — defeats that
  classification. Every report now carries that sentence in its scope list; resolving the name and gating on
  the answer is a separate decision with its own consent model, and it needs the maintainer's sign-off.

### Grading changes in `0.1.6`

- **A late `response.created` is graded as metadata, not as a missing event.** One critical id
  (`B-FIRST-EVENT-CREATED`) covered two different claims: that the stream carries `response.created` at all, and
  that the frame is the first one. A gateway that opens with another event and sends `response.created` a frame
  later was failed for a defect it does not have, and a stream that never carried the event failed for exactly the
  same reason, so the two were indistinguishable in a report. They are split now: `B-CREATED-EVENT-MISSING`
  (critical) asserts the event arrived somewhere in the stream, `B-FIRST-EVENT-CREATED` is a warning that grades
  position only, and scenario `b` skips the position check when the event never arrived, because then there is no
  ordering to judge. The registry, both assertion tables, the published split and the bundled samples move with
  it: 65 registered ids (33 critical, 32 warning), a healthy run reports 64 of them (32 critical, 32 warning) over
  67 rows (51 pass / 4 warn / 12 skip). Regression: `tests/created-event-split.test.ts`.

### Fixture and generator fixes in `0.1.6`

- **The strict `get_weather` tool schema was invalid, and the report blamed gateways for it.**
  `fixtures/scenario-c.json` and `fixtures/scenario-d.json` declared `strict: true` while listing only
  `city` under `required`, against two declared properties. An upstream rejects a strict tool whose
  `required` list misses a declared property with `invalid_function_parameters`; the turn then ends in
  `response.failed`, so scenario `c` reported `NOT-READY` against a gateway that answered everything else
  correctly. `unit` is required now, the fixtures are regenerated from `scripts/make-fixtures.mjs` (which
  carries the same fix), and `src/fixtures.ts` refuses a strict tool whose `required` does not cover every
  declared property — or that requires one it does not declare — while the fixture loads, so the defect
  cannot reach the wire again. Regression: `tests/fixture-strict.test.ts`.

## [0.1.5] — 2026-12-19

Published on npm as `codex-compat-cli@0.1.5` (`dist.shasum 8e0e2522fc8ccb80709e48e0d6e05236de980604`) and
tagged `v0.1.5` with a GitHub prerelease. Judgment-correctness round: the streaming continuation leg a
tool-using session actually sends is graded now, and a gateway that refuses it ends at `NOT-READY` instead
of `RESPONSES-COMPATIBLE`.

### Fixed and Added in `0.1.5`

- **The streamed continuation leg is graded now, not tolerated.** Scenario `d` used to exercise one
  continuation style a tool-using session does not use — a non-streamed replay. The streaming
  `previous_response_id` leg is the shape Codex itself sends, and it is now the leg the scenario grades:
  `D-STATEFUL-CONTINUE` is `critical`, a leg that was attempted with the real response id and answered
  with a non-2xx status is recorded as a **failure** with the refusal as its evidence (not as an
  `unverified` skip), and a passing stateless replay can no longer average the refusal away. The ids that
  genuinely cannot be judged after a refused leg stay `unverified`, so the two-way skip split keeps its
  meaning. Regression: the `fail-streaming-continuation` mock mode, `tests/mock-transforms.test.ts`,
  `tests/pipeline.test.ts`, `tests/scenario-gates.test.ts`, `tests/severity-guard.test.ts`.

## [0.1.4] — 2026-12-19

Published on npm and tagged with a GitHub Release. Judgment-correctness round:
critical checks can no longer be filed as warnings, the protocol claim and the
CLI claim are separate, and unrecorded checks are accounted for.

### Fixed and Added in `0.1.4`

- **A critical assertion can no longer be filed as a warning.** `AssertionCollector.warn()` now refuses a
  registered `critical` id and raises `warnCritical`, which the verdict counts as a failing critical check
  instead of as noise, so the `warn()` call sites that were softening ungraded critical checks report `skip`
  (`skipKind: "unverified"`) and the mislabelled first-event site got its own id. Regression:
  `tests/severity-guard.test.ts`.
- **The protocol claim and the CLI claim are separate, and three capability tiers light independently**
  (`Basic`, `Tool`, `Session`): a wire-only run can no longer be read as a working Codex session. Mock runs
  carry a `MOCK / OFFLINE` banner in every format, the JSON report exposes `evidence.source`, and an
  `incomplete` run, a single-scenario run or a required `skip` cannot pass — the CLI exits non-zero or states
  its partial result. Regression: `tests/capability-tiers.test.ts`, `tests/verdict.test.ts`.
- **What the stream machine saw is published instead of counted and dropped**: an `output_item.added` that
  never got its `response.output_item.done` warns (`B-OUTPUT-ITEM-DONE`), a second terminal event after
  `response.completed` warns (`B-TERMINAL-CONFLICT`), and incremental `arguments` that disagree with the
  `function_call_arguments.done` text warn (`C-ARGUMENTS-AGREE`). Regression:
  `tests/scenario-gates.test.ts`.
- **Duplicate rows for one check id are merged worst-first** (`worstStatusPerId`, with `duplicateIdRows`
  recording what was merged), so a CI that keys on the id can no longer read a `pass` row and miss the `warn`
  beside it.
- **The baseline diff and the stdout contract describe what they claim.** `pass → skip` counts as a
  regression, a mock baseline and a live run are compared only when their modes match, differing
  `realCliTested` runs print no direction word, ids that disappeared are not improvements, `critical`
  not-applicable skips are stated as an unverified count, and `--format json` writes JSON to stdout only
  while progress goes to stderr. Regression: `tests/baseline.test.ts`, `tests/stdout-contract.test.ts`.

### Fixed and Added in `0.1.3` (released 2026-12-18, tag `v0.1.3`, npm `codex-compat-cli@0.1.3`)

- **A request that was not 2xx is now a failure, not a reason to keep grading.** Every scenario except `e`
  asserts its status id before it looks at content, and every content check that depended on a response it
  never got is reported `skip` with `skipKind: "unverified"` — "could not be checked" is no longer
  indistinguishable from "checked and fine". `e` is the one scenario that exists to read error answers, so it
  grades them and never trips the precondition. Regression: `tests/scenario-gates.test.ts`.
- **A stream that ends in `response.failed` or `response.incomplete` fails the scenario.** `C-TERMINAL-STATE`
  and `D-TERMINAL-STATE` (both `critical`) were added for it, and the two continuation checks now require a
  successful terminal event as well as an answer, so a well-formed tool call that ended in a failure can no
  longer be reported as a working tool call.
- **`skip` is split into `not-applicable` and `unverified`**, and only the first kind is allowed to sit in a
  healthy run. A run that needed a real Codex CLI session but could not grade an assertion for it stays one
  rung below `CODEX-READY`, however clean the rest of the run is, and the verdict names the ids it could not
  grade (`coverage.skippedUnverified`).
- **Continuation legs are reported as the scenario's own rows** (`d/stateful`, `d/stateless`) with
  `pass` / `warn` / `fail` / `skip`, so a warning-level leg failure shows up as a warning on the leg instead of
  as a silent pass on the scenario.
- **Scenario `e` grades against the status the fixture asked for.** A 401 answer to a fixture that expects a
  400 now fails `E-BAD-REQUEST-STATUS` and says both statuses, while the classification legs
  (`E-AUTH-ERROR-CLASS`, `E-RATE-LIMIT-ERROR-CLASS`) pass on what was actually observed and say so in their
  evidence.
- **`codex-smoke` compares the answer as a whole word** — the last non-empty line of stdout, case-folded —
  instead of `includes("pong")`, which accepted "not pong" and "pongpong". Regression:
  `tests/codex-smoke.test.ts` drives a stub CLI that answers the wrong word.
- **`check --dry-run` reports the budget in its exit code.** A plan the given `--max-requests` cannot pay for
  now exits `2` with the shortfall instead of `0`. Regression: `tests/dry-run.test.ts`.
- **Every continuation leg carries real ids.** The scenario `d` legs used to replay the literal `resp_fixture_*`
  / `fc_fixture_*` / `call_fixture_*` placeholders a gateway cannot know, so the stateful leg was reported as
  "the gateway cannot continue a response" when the request had simply named a response that never existed.
  `d` now injects the ids the endpoint really returned (with a real call id and its arguments when the tool
  input echoes the fixture), and both legs only fall back to "no real ids to use" when the first leg itself
  returned none. That frequency is what produced the `HTTP 400 … Previous response with id 'resp_fixture_0001'
  not found` finding in the 0.1.2 case library and it is now gone from the tool's own runs.

### Fixed (released in `0.1.0`–`0.1.2`)

- `npx codex-compat-cli …` **printed nothing and exited 0** from a clean directory on Linux. The bin's
  entry-point guard in `src/cli.ts` compared `resolve(process.argv[1])` with
  `fileURLToPath(import.meta.url)`, but npm installs `node_modules/.bin/codex-compat` as a **symlink**: the
  shell hands the link path to Node as `argv[1]` while Node resolves this module's own URL through it, so the
  two never matched, `main` never ran, and the run exited cleanly without printing a character. `node
  dist/cli.js` was unaffected, which is why the whole unit suite stayed green while the package npm was
  actually serving was dead. The guard now compares `realpathSync` on both paths, falling back to the plain
  comparison when a path cannot be resolved; the module still does not execute itself on import.
  Regression: `tests/entry.test.ts` starts the entry point through a linked directory (a symlink on POSIX, a
  junction on Windows) and demands output, a verdict and the exit-code contract. Found on 2026-12-18 against
  the published `0.1.0`.
- `codex-smoke` **handed the Codex CLI an endpoint URL that already ended in `/responses`**, which the CLI
  appends itself for a provider declaring `wire_api = "responses"`. The session therefore posted to
  `/v1/responses/responses`, was answered `405 Method Not Allowed`, and died before its first token —
  `attempted: true, ok: false`, exit code 1 with **empty stdout and stderr**. The written `config.toml` and the
  child's `OPENAI_BASE_URL` now strip that trailing path (`cliProviderBaseUrl()` in `src/codex-smoke/index.ts`).
  Regression: `tests/codex-smoke.test.ts` drives the real code path with a stub CLI on `PATH` and asserts both
  the config file and the URL the child received. Found on 2026-12-18 by the **first real smoke run** — the
  path had never been exercised against a live gateway, which is why the defect survived a green suite.

### Added (released in `0.1.0`–`0.1.2`)

- `docs/cases/l2-self-hosted-gateway.md`: the first case-library entry — a self-hosted gateway that reached
  `CODEX-READY` with a real Codex CLI session, the six warning-level checks it raised, the
  `D-STATEFUL-CONTINUE` HTTP 400 that a plain `curl` cannot show you, and the smoke defect that same run
  exposed in this tool. Redacted: no key, no host name, no raw snippets, and the hosted model left unnamed.
- `check --baseline <file>`: compares this run against an archived JSON report and reports the direction
  (`regressed` / `improved` / `unchanged` / `mixed`), the per-assertion diff and the ids that moved, in all four
  formats and in the JSON `baseline` object. It only raises the exit code — a comparable, complete run that got
  worse exits `1` — refuses to compare runs on different rungs, and stops at exit `2` when the baseline is
  missing, is not JSON, is not one of this tool's reports, or was written by another schema version.
- `codex-smoke --detect`, a probe-only mode: it reads `codex --version` and the CLI's
  own help text, reports what is installed, needs no `--base-url`, and writes nothing.
  With no CLI on `PATH` the command exits 2 and names the install command instead.
- `--keep-logs` (on `codex-smoke` and on `check --codex-smoke`), which keeps the
  throwaway `CODEX_HOME` a smoke run created instead of deleting it.
- `scripts/stalling-server.mjs`, a socket that accepts a request and then says nothing,
  so the acceptance job can freeze the timeout behaviour from outside the process (the
  unit suite drives its own instance in `tests/timeout.test.ts`).
- `--port` on `check`, so a mock run can quote a stable address instead of a random one.
  The sample reports in `examples/verdicts/` are generated with it.
- `npm run examples` (`scripts/make-examples.mjs`) regenerates every sample report from the
  built CLI in one command, then normalises the two fields a real run cannot reproduce on
  demand (`generatedAt` and every measured duration, which wobbles between 14ms and 15ms for
  the same trace). Regeneration is byte-identical, so CI can diff it.
- Every redirect hop is classified again before it is followed (`makeRedirectGuard`), with the same
  `--allow-remote` / `--allow-private` flags the base URL was measured against. A `Location` header is
  the endpoint's choice, so consent for one host is not consent for the next: a hop into a private or
  link-local address now ends the exchange as an error instead of being followed, and every hop that
  is followed is named in the capture's redirect note with its class. Regression:
  `tests/redirect.test.ts`.
- `docs/assertion-policy.md` gained a **Protocol baseline** section (the dialect snapshot the fixtures
  and levels were written against, which event groups are required, optional or unknown, and why an
  unknown event is never fatal on its own) and a **Remediation library** section that lists all 18
  fixes with their `confidence` and `appliesTo` scope. Both are pinned by `tests/docs.test.ts`: a level
  change or a changed confidence that is not carried into the page fails the suite.
- `scripts/check-placeholders.mjs` (`npm run check:placeholders`): prints every placeholder site — the
  GitHub owner and the npm package scope — with a line number and exits non-zero while one is left, so the
  release-blocking decisions cannot be forgotten. `tests/release.test.ts` proves both paths — a clean tree
  passes, a tree with one leftover site fails and names it. Every site it reported has since been
  replaced, and CI keeps the gate green.
- `docs/release-checklist.md`: the placeholder table at the time of writing, the replacement recipe for
  each decision (B1 npm scope, B2 GitHub owner), the commands to run before pushing, the release steps
  that wait for Bob, and the list of claims that must stay unverified until a real run exists.
- Both READMEs carry a preview block at the top and a **Tested endpoints** table
  (`README.zh-CN.md`: 预览块 + 已测端点表). It started empty and now carries the first two real rows from
  2026-12-18: a public streaming-only gateway → `NOT-READY`, a loopback proxy to a hosted model →
  `RESPONSES-COMPATIBLE`. The collection path is
  `.github/ISSUE_TEMPLATE/endpoint-report.yml`, which asks for redacted JSON and never for a hostname.
- `docs/release-checklist.md` records what the published tarball actually contains, measured with
  `npm pack --dry-run`: 31 entries, roughly 489 kB packed / 1.76 MB unpacked at the time of writing —
  the exact bytes move whenever a shipped document changes, so `npm run check:pack` prints the current
  figures instead of these — source maps included,
  `tests/` `scripts/` `examples/` `.github/` excluded. Both READMEs now state that the archived sample
  reports are repository-only, so a `--baseline` example names a checkout path rather than an installed one.
- `scripts/check-pack.mjs` (`npm run check:pack`): packs the tree the way npm would
  (`npm pack --dry-run --json`) and then checks the invariants the release checklist documents — the
  files every release needs (`dist/cli.js`, `dist/index.js`, `dist/index.d.ts`, `fixtures/manifest.json`,
  both READMEs, `CHANGELOG.md`, `DECISIONS.md`, `LICENSE`, `package.json`), the prefixes that must never
  ship (`src/`, `tests/`, `scripts/`, `examples/`, `reports/`, `coverage/`, `.github/`, `node_modules/`),
  at least five `docs/*.md` pages, the `bin` present with its shebang, and a tarball whose name and version
  match `package.json`. It writes no tarball and touches no registry, and it exits `2` — never `0` — when
  npm returns no file list, because "could not check" is not "checked and fine".
- A third CI job, `release-gate` (`.github/workflows/ci.yml`), runs the placeholder gate and `npm run
  check:pack`. Those are release decisions rather than assertions about behaviour — a placeholder is a
  decision nobody has made, and a tarball is an artifact, not a code path — so they are enforced on every
  push instead of remembered. `prepublishOnly` runs the placeholder gate a second time and rebuilds
  `dist/`, so a forgotten placeholder cannot reach the registry even when CI is skipped.

### Changed (released in `0.1.0`–`0.1.2`)

- The checked-in sample reports now cover two mock modes (a healthy run and `fail-no-tools`) instead of
  all five. The other three modes stay runnable and CI still asserts their exit codes; their reports are
  no longer archived, which removes about 130 kB from the published tarball for information
  `examples/README.md` already carries. `npm run examples` prunes any directory an older revision left
  behind, so the archive cannot keep a mode the generator no longer builds.
- The address classifier reads IPv6, not just the IPv4 spellings: IPv4-mapped addresses in both
  notations (`::ffff:10.0.0.1` as typed, `::ffff:a00:1` as the URL parser serialises it), `fc00::/7`,
  `fe80::/10`, multicast, the unspecified address, and 6to4/Teredo — whose effective destination
  cannot be read off the literal, so they are treated as private and need `--allow-private` rather
  than being waved through. Regression: `tests/security.test.ts`.
- The npm tarball carries the docs as text only (`files: docs/*.md`). `docs/assets/` — the demo
  GIF, the screenshots and the captured HTML report — stays in the repository, where it is read
  from, instead of accounting for most of the package.
- An unknown `--mock` name is a parameter error now: the run stops with exit 2 and the
  message lists the allowed names. It used to warn and fall back to `off`, which meant
  `--mock nope --base-url <real-url> --allow-remote` skipped the simulation and spent
  real requests against a real endpoint. Regression: `tests/security.test.ts`, and the
  acceptance job drives it in `.github/workflows/ci.yml`.
- A smoke session now runs against a configuration this tool wrote, not against
  whatever the operator happens to have. It creates its own throwaway `CODEX_HOME`
  and writes a complete `config.toml` there — a `codex-compat` provider with
  `wire_api = "responses"`, the endpoint under test as `base_url`, and the key handed
  over through `env_key` rather than stored in the file. The directory is deleted after
  the run, and the report carries only its basename: the absolute path would put the
  operator's user name into a report meant to be shareable.

### Fixed

- Four assertion ids reported when a scenario never received a response — `B-HTTP-STATUS`, `C-HTTP-STATUS`,
  `D-HTTP-STATUS`, `E-HTTP-STATUS` — were missing from `CHECK_REGISTRY`. They are now declared there and
  built by `transportFailureId()`, so the synthetic path cannot emit an id the catalogue does not list. The
  branch only runs against a real endpoint, which is why every mock-based test stayed green while real
  reports carried the unregistered ids.
- A run that emitted an assertion id outside `CHECK_REGISTRY` is now fail-closed: the verdict is `NOT-READY`
  with `incomplete: true` and the process exits `2`, instead of publishing the report with a warning. An id
  nobody can look up means the checker's bookkeeping broke, so the report describes that bug rather than the
  endpoint and must not be read as a decided result. The registry now holds 58 ids (30 `critical`, 28
  `warning`): the four synthetic transport ids below, one per scenario group b–e (`A-HTTP-STATUS` already
  covered scenario a).

- A successful capture kept no redirect note. The allow-listed headers of the *final* response
  replaced the whole map, so the record of a cross-origin credential strip — and of which host the
  chain moved to — disappeared in exactly the run that worked. Regression:
  `tests/redirect.test.ts`.
- The request snippet behind `--include-raw-snippets` is redacted where it is captured, not only on
  the way into the report, and the report's own pass now covers a snippet's id alongside its text and
  warning. Regression: `tests/redaction.test.ts`.
- The `--timeout` deadline no longer stops covering the response body. It used to
  be cleared as soon as the response headers arrived, so an endpoint that answered
  and then stalled mid-stream hung the tool indefinitely — the single failure this
  tool exists to report. Two independent deadlines now guard one exchange
  (`--timeout` for the whole exchange, `--idle-timeout` for the gap between body
  chunks, each with its own default and ceiling), every redirect hop re-arms them,
  and an abort is classified as a timeout. Regression: `tests/timeout.test.ts`
  stalls a real HTTP server half-way through a frame.
- The Codex CLI probe no longer mistakes a localised shell error for CLI output. It
  decided "not installed" by matching cmd.exe's English sentence, which a zh-CN shell
  never prints: a missing `codex` came back as `found: yes`, with the shell's own error
  quoted as the CLI's version. It now asks the shell's lookup built-in
  (`where` / `command -v`) and reads only the exit status, keeping the 126/127/9009
  check as a second net. Regression: `tests/codex-probe.test.ts`.

### Pending

- A real Codex CLI smoke-test record. The CLI path exists (`codex-compat
  codex-smoke`, and `check --codex-smoke`), but no completed smoke run against a
  real endpoint is recorded in this repository, so the verdict levels
  CODEX-SMOKE-TESTED and CODEX-READY have not been produced by any run committed
  here.
- A passing public-gateway run. The first real-endpoint runs happened on 2026-12-18: a public
  streaming-only gateway returned HTTP 400 `stream_required` on the non-streaming scenario and was
  recorded as `NOT-READY`; a loopback proxy to a hosted model reached `RESPONSES-COMPATIBLE` with one
  warning. The redacted reports stay in the maintainer's local `reports/` folder and are not committed;
  every positive verdict committed under `examples/` still comes from the bundled mock endpoint.
- npm publication as `codex-compat-cli` 0.1.0 — **done 2026-12-18 05:30:57Z**, recorded in the registry
  (`https://registry.npmjs.org/codex-compat-cli`, versions `0.0.0-stage` and `0.1.0`).
- The GitHub Release for v0.1.0 — **done 2026-12-18 05:49:15Z**: tag `v0.1.0` (commit `f6ee160`, also present
  locally) and the release "codex-compat-cli 0.1.0 (preview)".
- Publication of `0.1.1` and its tag/release. The version is bumped in this tree and CI-verified; uploading
  and tagging it wait for the maintainer, exactly as 0.1.0 did.

## [0.1.0] - 2026-12-18

First release. This is a third-party diagnostic tool and is not affiliated with,
endorsed by, or sponsored by OpenAI.

### Added

- Verdict ladder with four levels: NOT-READY, RESPONSES-COMPATIBLE,
  CODEX-SMOKE-TESTED and CODEX-READY. The verdict is computed from assertion
  results only; no scenario can set it directly. The report also carries the
  protocol ceiling — the highest rung that wire-format evidence can justify on
  its own, which is RESPONSES-COMPATIBLE — so a protocol-only run cannot print
  CODEX-READY no matter how clean the results are. Rung 2 requires
  `realCliTested` to be false and rungs 3 and 4 require it to be true.
- Five replay scenarios (a to e) driven from hand-crafted fixtures: a plain
  non-streaming Responses request, a streaming turn, forced and parallel tool
  calls, stateful continuations, and error envelopes. Each fixture declares
  `hand-crafted: true` and `recorded: false`; none of them was recorded from a
  live session.
- 54 assertions across the five scenario groups (a: 10, b: 19, c: 10, d: 7,
  e: 8). Each assertion declares a level of `critical` or `warning`, so a
  protocol gap is reported as a gap rather than as a broken endpoint.
- The bundled mock endpoint, with one passing mode and four failing modes
  (`fail-missing-events`, `fail-bad-stream`, `fail-no-tools`, `fail-http`). Each
  failing mode corrupts one property of one trace on purpose, so the assertions
  can be shown to detect it rather than merely to pass.
- An SSE parser that survives chunk boundaries inside a multi-byte UTF-8
  character: frames are decoded from bytes, split offsets are clamped to the
  buffer, and a replacement character left behind by a bad boundary is counted
  as evidence rather than ignored. Scenario (b) carries a deliberate byte-level
  split inside a CJK character for this.
- An assertion registry with a self-consistency gate. Every assertion id,
  level, statement and expected value is declared once, the registry is checked
  against the declared id set, and any recorded assertion that was never
  registered is rejected rather than reported.
- A fix recommendation library that maps observable symptoms to next steps. Each
  entry carries a confidence of `verified`, `likely` or `unverified`, a list of
  stacks it applies to, and a list of assertion ids that trigger it. Entries
  describe measurements, never a vendor as defective.
- Four report formats from one envelope: terminal, Markdown, JSON and a
  self-contained HTML file. The JSON form is the machine-readable one and
  round-trips the envelope it was rendered from.
- A machine-readable completeness marker on the verdict: `verdict.incomplete`
  plus a one-sentence `verdict.completenessNote`. A run that ran out of budget
  still writes its report and does not pretend the surface was covered, so a CI
  gate can refuse to publish a floor as a finding without parsing prose out of
  `verdict.reasons`.
- A redaction layer for everything the CLI can print or write: API keys,
  parenthesis-shaped credential strings, bearer tokens, JWTs, private key
  blocks, sensitive headers, credentials and query values in URLs, and the
  target host itself in report output. Redaction reports what it withheld
  without revealing it.
- A URL policy that classifies a target before any request is sent: loopback
  HTTP and HTTPS run without confirmation, private-network targets require
  `--allow-private`, and public targets require `--allow-remote`. Embedded
  credentials, unsupported protocols and empty input are refused. The
  `/v1/responses` path is normalised, and query parameters are dropped rather
  than forwarded.
- Request limits: 8 requests, a 30 second overall deadline per request and a 30
  second body idle timeout by default, with a hard ceiling of 64 requests, 300
  seconds, 32 MiB per response and at most 5 redirects. A run against a paid
  endpoint stays cheap unless it is told otherwise, and a request spent past the
  budget fails closed.
- The commander CLI with `check`, `mock`, `codex-smoke` and `fixes`, and three
  exit codes: 0 when the run meets the requested level, 1 when it does not (a
  transport failure is a run that happened: the verdict is NOT-READY and the
  code is 1), and 2 when the run could not start or could not finish — a refused
  or missing target, or the request budget running out mid-run. 1 outranks 2: a
  budget that runs out after a critical failure was established still reports 1,
  with `verdict.incomplete: true` recording that the run was partial.
- A `Terminal`, `Markdown`, `JSON` and `HTML` renderer that consistently state
  what was tested, what was not tested, and that the tool is not affiliated with
  OpenAI.

### Changed

- Nothing. This is the first release.

### Security

- Refuse a plaintext key on the command line. Flags such as `--api-key`,
  `--key`, `--token`, `--bearer` and `--access-token` are rejected before the
  argument parser runs, and a bare key-shaped argument inside `argv` is refused
  too.
- Read the key from the environment only, in a documented order of candidate
  variable names, and record which variable was used. The report states the
  source of the key, never its value.
- Keep the target classification in the report so that a report can be
  interpreted without the command line that produced it.
