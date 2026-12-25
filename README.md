# codex-compat

[![CI](https://github.com/tzq-tzq178/codex-compat/actions/workflows/ci.yml/badge.svg)](https://github.com/tzq-tzq178/codex-compat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

**One command, one verdict: will the Codex CLI actually work against this endpoint?**

`codex-compat` is for **gateway maintainers and the CI pipelines that gate them**: if you run a self-hosted or
third-party OpenAI-compatible gateway, you need to know whether it speaks the **Responses API dialect** the
Codex CLI depends on before you point a client at it — and you need that answer on every gateway upgrade, not
once.
It answers by replaying hand-crafted Codex-style transcripts (non-streaming, streaming, tool calls, a tool
round trip, error shapes) and grading what comes back: offline against a bundled fake endpoint, or live against
your own gateway.
It is a diagnostic, not a benchmark: it grades protocol conformance, stream framing and state handling, and
nothing at all about model quality.
It never sends your key as an argument, and it refuses a public endpoint unless you pass `--allow-remote`.

The npm package is **`codex-compat-cli`** and the binary it installs is `codex-compat`. An unrelated npm project
named `codex-compat` exists; it is not this tool and shares no code with it.

## Quick start

```bash
# Zero configuration. Runs against the bundled fake endpoint and never touches the network.
npx codex-compat-cli

# Your own gateway: paste the address, put the key in the environment (never in argv).
CODEX_COMPAT_API_KEY=your-key npx codex-compat-cli check \
  --base-url http://127.0.0.1:8080/v1 --model gpt-5-codex --allow-private

# From a checkout instead:
npm ci && npm run build && node dist/cli.js check --mock pass

# The same checks as a local page, for people who would rather click than type flags.
npx codex-compat-cli@0.8.0 gui

# A local protocol gateway for Anthropic Messages, OpenAI Responses and OpenAI Chat Completions
# clients (loopback only).
npx codex-compat-cli@0.8.0 gateway --upstream-url http://127.0.0.1:8080/v1 \
  --upstream-protocol openai-responses --model gpt-5-codex
```

`gui` starts a small server bound to `127.0.0.1` only, prints the address to open, and sends nothing anywhere.
From a checkout, `npm run gui` runs the same server from the repository's sources without building first (through
the repo's own `tsx` dev dependency); a package that carries the page runs the built copy inside `dist/gui/`
instead, and that route needs nothing but Node.
The earlier `0.1.8` release predates the page: its tarball has 36 entries, no `dist/gui/` and no `gui` command, so
`npx codex-compat-cli@0.1.8 gui` exits `2` with `error: no target given` — measured on the published package, whose
`--help` command list stops at `check`, `codex-smoke`, `doctor`, `fixes` and `mock`. The page ships with the npm
package from **0.2.0** on (0.8.0: 63 entries, 22 of them under `dist/gui/`). Since **0.3.0** the page is a
three-entry surface — 检测 (detect), 我的 API (my API) and 消息 (messages); 我的 API and 消息 stay empty by
design (no saved API list and no message history exist). The detect screen names the three protocols it can
check — OpenAI Responses through the full detector, OpenAI Chat Completions and Anthropic Messages through one
minimal live text probe each in a real run — alongside the one question (an address, a key and a model); its
result page lists one row per protocol with that protocol's own status, HTTP status, duration and model. It
can fetch the model list from that address when asked or let you type the model instead,
and the result screen gives one plain-language conclusion, folds the evidence, and prepares a redacted
diagnostic report in Chinese and English to copy. Since **0.7.1** the result page also states a four-way
access conclusion — 原生兼容, 兼容层接入成功, 有限兼容, 失败或无法确认 — keeps the native Responses access and
the converted Chat Completions / Messages access on separate rows, marks when the conversion route is actually
used together with its qualitative cost, and keeps polling while a protocol probe is still running. Since **0.8.0** the first screen also leads into an access wizard (`/setup`) where the address, the key and the model
are entered in one form; saving the form and pressing 验证接入 runs `planCodexInit` — the planner the local
config-write page uses — and then `verifyCodexConfig`'s minimal `POST …/responses`, and the result page states
the conclusion for that configuration —
`待验证` until it has one, `验证中` while it runs, `通过` or `失败` after, `未知` for old records that lack the
evidence — with the key stored only as a mask and a one-way fingerprint. Since
**0.4.0** the result page can also preview and write
the Codex config (`~/.codex/config.toml`, or `$CODEX_HOME/config.toml`) — with a backup, and a confirmation
bound to the preview it confirmed, so a stale preview is refused instead of overwriting anything — send one
consent-gated minimal request to verify the written config, and `/history` lists finished local runs, compares
each with the previous run of the same masked endpoint and model, and offers a rerun. `--port` changes the
port (the default is 4517) and `--open` opens your browser. If the
port is already taken the server moves to a free one and says so in the same output rather than dying with
`EADDRINUSE`. `Ctrl+C` stops it.

Since **0.5.0** the same binary also starts a local protocol gateway (`gateway`): one loopback server that
accepts Anthropic Messages (`POST /v1/messages`) and OpenAI Responses (`POST /v1/responses`) and routes each
model to an upstream, translating Messages ↔ Responses — text, tool calls and SSE — so a Claude Code client
can be pointed at a Responses-only gateway. Since **0.7.1** the gateway also accepts an OpenAI Chat
Completions entry (`POST /v1/chat/completions`) and translates Chat Completions ↔ Responses / Messages ↔ Chat
Completions, including non-streaming and streaming tool-call loops. See
[Local protocol gateway: `gateway`](#local-protocol-gateway-gateway) below, and the acceptance records in
[docs/acceptance-0.5.md](docs/acceptance-0.5.md), [docs/acceptance-0.6.md](docs/acceptance-0.6.md),
[docs/acceptance-0.7.md](docs/acceptance-0.7.md) and [docs/acceptance-0.8.md](docs/acceptance-0.8.md).

The key you type there is handed to the run as an environment variable and never as an argument: it is not
written to a log, a report or a run snapshot, and it is only ever sent to the address you typed.

The second command is the whole product: one address, one key, one verdict, one report.

**What you get back** — a report you can archive, and the verdict as one line when you ask for it with `--quiet`:

```text
codex-compat: RESPONSES-COMPATIBLE (58/77 assertions, 7/8 requests)
```

The default terminal run prints the whole report on `stdout` — banner, per-scenario progress, the verdict, the
request budget — and `stderr` carries the `note:` lines (which fake endpoint is listening, and in which mode).
`--quiet` keeps the verdict line and suppresses the rest: it goes to `stdout` in terminal mode, and to `stderr`
when `--format json` asks for a document on `stdout`. The line above is a complete mock pass, verbatim.

Read it as three separate statements. `RESPONSES-COMPATIBLE` is the rung the evidence in this run supports — the
ladder has four rungs and the report always says why it stopped where it stopped ([below](#the-verdict)). `58/77`
is how much of the graded surface the run spoke about, not a grade. `7/8 requests` is the run's **request budget**
(`--max-requests`, default 8): the denominator is what the run was allowed to send, so a smaller numerator means
it stopped earlier and the report says why. `PARTIAL` marks a run that did not measure the whole surface —
`--only`, a scenario that did not run, a critical check it was meant to grade and could not; a partial run still
answers a question, it is just never presented as a complete pass. The tag rides on the end of the summary line
whenever the run is partial — including when `--allow-partial-exit-0` lets a partial run exit `0`:

```text
codex-compat: RESPONSES-COMPATIBLE (9/10 assertions, 1/8 requests) · PARTIAL
```

A **missing or empty key is a refusal, not a warning**: the run exits `2`, sends no request and prints no verdict —
loopback included, because a run without a credential would only measure the gateway's rejection of an empty one.
`--mock` and `doctor` are the two exceptions, documented in [exit codes](#report-formats-and-exit-codes).

**A live run spends real quota.** The check posts its own requests to the endpoint you point it at: up to
`--max-requests` (eight by default) real `POST …/responses` calls per run, plus one model-list lookup when the
page reads the address you typed. That endpoint may bill those calls, rate-limit them, or count them against its
allowance — so a check against a metered gateway is a decision about your quota, not a no-op. `--mock`, `doctor`
and the page's offline DEMO send nothing and cost nothing.

`--base-url` is required for a live run; there is deliberately no implicit fallback to a vendor URL. `--mock`
is the default target, and it is a real mode, not a stub: the same pipeline, the same assertions, the same report.
A mock run also says so out loud — every format opens with an `OFFLINE DEMO` banner, because
`RESPONSES-COMPATIBLE` against the fixture is not a statement about anyone's gateway.

> **Third-party tool. Not affiliated with OpenAI.** It reimplements the documented shape of a public protocol
> for testing purposes, contains no OpenAI code and embeds no vendor's error catalogue. It is not a
> certification: a green run says the wire format held, and it says nothing about what the model answers.

> **This tree is `0.8.0`.** Mock evidence is not gateway evidence; the
> [tested-endpoints](#tested-endpoints) table below is the only real-run evidence claimed, and it fills in
> from redacted reports rather than promises. Version history and defect fixes: [CHANGELOG](CHANGELOG.md).
> One redacted report from a gateway that passes — or fails differently — is the most useful thing you can send.

`0.1.6` was run against two independent third-party gateways in their own environments (AI Callbox and API易);
both were judged `RESPONSES-COMPATIBLE`, covering protocol requests, streaming responses and tool-call
continuation, with the raw JSON reports archived. API易 is a `0.1.6` re-test record, filed separately from the
earlier judgment. Limits: the result reflects those gateways, models and configurations at test time; a real
end-to-end Codex CLI session has not been verified, and `RESPONSES-COMPATIBLE` is not a full Codex CLI
compatibility certification.

![codex-compat check --mock pass, --mock pass --verbose, then --mock fail-no-tools](docs/assets/demo.gif)

*Real terminal output from `npx codex-compat-cli@0.1.0` (the published npm package), recorded offline on
2026-12-18: a passing mock run, the same run verbose, and `fail-no-tools` ending on `NOT-READY`. Two
stills from the same build: [the terminal report](docs/assets/terminal-report.png) and [the rendered HTML
report](docs/assets/html-report.png), which is the one that shows the red and green table.*

![the GUI first flow: an address, a key and a model](docs/assets/gui-first-flow.png)

*The v5 first screen, captured from the packaged page (`node dist/cli.js gui`) on this checkout
(2026-12-24): three entries (检测 / 我的 API / 消息), the three protocols — OpenAI Responses, OpenAI Chat
Completions and Anthropic Messages — and one asked question in three fields — address, key and model. The
model list can be fetched from that address and picked, or typed by hand; everything else stays folded in
the advanced options. A demo run needs no endpoint at all.*

![the result page of a demo run](docs/assets/gui-result.png)

*The v5 result page of a demo (`--mock`) run: one plain-language conclusion, one protocol row each for
Responses, Chat Completions and Messages (a demo run sends nothing, so all three read `未执行`), three answered
questions (can it work / what is wrong / what to use), the folded evidence, and the redacted diagnostic
report (Chinese / English) at the bottom of the page to copy. A demo run has no real address to hand to
Codex, and the page says so instead of inventing one.*

## The verdict

Four rungs, and the report always says why it stopped where it stopped.

| Rung | What it means | What raises it |
| --- | --- | --- |
| `NOT-READY` | At least one **critical** assertion failed. The Codex CLI cannot rely on this endpoint. | — |
| `RESPONSES-COMPATIBLE` | Every scenario ran and no critical check failed. | the five scenarios passing |
| `CODEX-SMOKE-TESTED` | The above, plus one real Codex CLI session was driven against the endpoint and completed. | `--codex-smoke` with a working `codex` on `PATH` |
| `CODEX-READY` | The above, against a real endpoint rather than the bundled mock. | a real-endpoint run that also drives the CLI |

A protocol-only run can never print the top two rungs, and it says so in its own report (`protocolCeiling`).
There is no percentage and no score: `58 of 77 assertions passed` is a coverage statement, not a grade —
`critical` and `warning` assertions do not trade off against each other, and a skipped assertion is not a
passed one. A verdict is scoped to the model, endpoint and date printed in the report.

**Protocol and CLI are two claims, not one ladder position.** Every report states both, because they rest on
different evidence: `Protocol: RESPONSES-COMPATIBLE · CLI: not verified` says the wire format held and that
nobody drove a Codex session, and neither half may be inferred from the other.

**The published level is the lower of two numbers: what the assertions support and what the evidence in the run
can justify.** `evidenceCeiling` is that second number, and `scope` says how much of the surface the run spoke
about — `complete`, `restricted` (a `--only` run), `partial` (scenarios or records missing) or `withheld` (the
checker's own inconsistency). Three things cap it, and each names itself in the reasons: a run restricted on
purpose is not a complete pass; a mock run is capped at `RESPONSES-COMPATIBLE` with its CLI claim withheld,
because the bundled fake server can only show that the checker and its fixture agree; and a run that never
recorded a critical check the registry declares is capped the same way, because nothing in it says whether that
check holds. The clamp only ever lowers the level, and it always ships the sentence that explains it.

**Three capability groups are lit separately** (`Basic`, `Tool`, `Session`), so a gateway that streams text
but cannot hand over a tool call is visible as `Tool: failed` instead of hiding behind one rung:

| Group | Scenarios | What it establishes |
| --- | --- | --- |
| `Basic` | a, b | plain (non-streaming) and streamed text answers come back in the Responses dialect |
| `Tool` | c, d | a forced `function_call` arrives with a `call_id`, and a tool round trip completes |
| `Session` | d + the CLI smoke | a continuation works **and** a real Codex CLI session finished |

A group is `verified` only when every critical check that applies to it passed; `unverified` when the run was
meant to grade one and could not, or when one of its scenarios did not run; `failed` when a critical check
failed. A conditional critical check that never came up (the negative-shape checks on a healthy endpoint) does
not unlight a group — it is counted as `notApplicableCritical` and named in the group's note.

**Evidence source travels with the result.** `source: mock` means the bundled fake endpoint answered: it shows
that the checker and its own fixture agree, which is not evidence about any real gateway. `PARTIAL` marks a run
that did not measure the whole surface — `--only`, a skipped scenario, a critical check the run was meant to
grade and could not (`criticalUnverified`), or one that produced no record at all (`criticalUnrecorded`). A
partial run is still a useful result; it is just never presented as a complete one.

**A check that never ran is not a pass.** `unrecordedIds` lists declared ids that produced no row at all in the
run, and `criticalUnrecorded` counts the critical ones among them. A check that never executes writes nothing:
it is not a failure, not an `unverified` skip and not a `not-applicable` skip, so without this accounting it read
exactly like a check that ran and passed. The one declared exception is scenario `e`'s generic transport id, which
a completed run cannot emit by design (scenario `e` asserts the concrete statuses it needs); the exception is read
from `TRANSPORT_FAILURE_IDS`, not maintained by hand.

## What it checks

The registry defines **68 assertion ids** (36 `critical`, 32 `warning`); a healthy run reports **67 of them**
(35 `critical`, 32 `warning`). Only `E-HTTP-STATUS` stays out, because scenario e asserts the concrete statuses
it needs (400/404) instead of a generic 2xx. The three transport ids (`B-`, `C-`, `D-HTTP-STATUS`) now do double
duty: a non-2xx reply fails the scenario, and the same id stands in for a transport failure when no response
arrives at all. So the passing mock
run reads **58 of 77 assertions passed** (58 pass / 4 warn / 15 skip). Levels are per assertion, not per
scenario: a `critical` failure breaks a CLI session, a `warning` is a real difference that does not.
A critical check is never recorded as a warning: `warn` means "observed and not decision-relevant", so
the collector files such a call as an `unverified` skip and the verdict counts one arriving from an
older report as a critical failure (`tests/severity-guard.test.ts`).

| # | Scenario | What it exercises | Assertions (normal run) | Mock `pass` result (p/w/f/s) |
| --- | --- | --- | --- | --- |
| a | Non-streaming text | `POST` returns a Responses envelope with an `output_text` item | 12 (6 critical, 6 warning) | 11/0/0/1 |
| b | Streaming text | SSE framing, event sequence, terminal event, `[DONE]` | 26 (15 critical, 11 warning) | 21/1/0/4 |
| c | Tool call | a `function_call` item with `call_id`, valid JSON arguments | 15 (12 critical, 3 warning) | 10/1/0/4 |
| d | Tool round trip | both HTTP continuation replay legs (streaming and non-streaming full ordered replay) plus the three stateful WebSocket-only ids | 16 (9 critical, 7 warning) | 13/0/0/3 |
| e | Error shapes | 400/404 shapes, JSON error bodies, status codes | 8 (1 critical, 7 warning) | 3/2/0/3 |
| | **total** | | **77 reported (43 critical, 34 warning)** | **58/4/0/15**, 7 of 8 requests |

`p/w/f/s` = pass / warn / fail / skipped; a `fail` decides the verdict only when its level is `critical`.
The count above is **rows**: the registry declares 68 assertion ids (36 `critical`, 32 `warning`) and a healthy
run reports **67 of them** (35 `critical`, 32 `warning`) — only `E-HTTP-STATUS` is never reported, because
scenario `e` asserts the concrete codes it needs. The report nevertheless lists 77 rows and 43 critical rows,
because several ids repeat by leg or by check: `D-HTTP-STATUS` up to three times (once per `d` leg),
`D-HTTP-STATELESS-REPLAY`, `D-STATELESS-CONTINUE`, `D-STATELESS-INPUT-ECHO` and `D-TERMINAL-STATE` twice,
and `A-USAGE-OBJECT-SHAPE` / `B-TERMINAL-RESPONSE-ID` on the paths that grade a usage block or a terminal
envelope.

`p/w/f/s` = pass / warn / fail / skipped; a `fail` decides the verdict only when its level is `critical`.
The 15 skips in a passing run are mostly structurally
unevaluable offline — an endpoint you do not control cannot be asked to return 401 or 429 on demand — and each
skip carries its reason in the report.

Two of the four documented failure modes are deliberately *warnings*: whether a `thinking`-style event leaked
into a visible channel, and whether `usage` and event-richness are complete. A gateway that runs but is merely
event-light must not be killed by a diagnostic.

### Bundled failure modes

`--mock` ships six behaviours so a failure can be read without breaking a real gateway:

| Mode | Knocks out | Verdict | Exit |
| --- | --- | --- | --- |
| `pass` | nothing | `RESPONSES-COMPATIBLE` | 0 |
| `fail-missing-events` | the SSE body (`B-CONTENT-TYPE`, `B-EMPTY-STREAM`) | `NOT-READY` | 1 |
| `fail-no-tools` | `function_call` items, so the round trip has no `call_id` | `NOT-READY` | 1 |
| `fail-bad-stream` | the Responses envelope (`A-JSON-ENVELOPE`) and the terminal event | `NOT-READY` | 1 |
| `fail-http` | the request itself (404 on the first call) | `NOT-READY` | 1 |
| `fail-streaming-continuation` | the streaming continuation replay (`D-HTTP-STATUS` on the streaming replay leg; the non-streaming replay still passes) | `NOT-READY` | 1 |

Two of the six modes' real reports are checked in under [`examples/verdicts/`](examples/verdicts/) — a
healthy run and `fail-no-tools`. See [examples/README.md](examples/README.md) for the failing assertion and
the suggested fix; the other four run with the same command and CI asserts their exit codes. All of these
come from the bundled fake server, so they are evidence about the checker, not about any real endpoint.

Each mode is scoped to the traces it declares (`FAIL_MODE_TARGETS` in `src/mock/transforms.ts`), and the scope is
enforced before the transform runs: `fail-no-tools` breaks scenario `c`'s forced tool call and leaves scenario
`d`'s continuation leg exactly as the fixture defines it, and `fail-http` touches one request rather than every
queue. The evidence a reader sees is therefore the defect under test, not that plus everything the mode happened
to match.

Those samples live in the repository, not in the npm tarball. The `codex-compat-cli@0.8.0` package ships `dist/`,
`fixtures/`, `docs/*.md` and the root documents — 63 entries, 22 of them under `dist/gui/` (the page's build
output; the gateway is compiled into `dist/cli.js`). The earlier `0.1.8` package had 36 entries and no `dist/gui/`
(both counts printed by `npm pack --dry-run --json`). Byte counts are not written down here on purpose: they move whenever a shipped
document changes, so this page would be stale the next time it is edited — `npm run check:pack` prints them for
the tree in front of you. A `--baseline examples/verdicts/pass/report.json` style command therefore needs a
checkout; the flag itself is documented in [docs/how-it-works.md](docs/how-it-works.md).

## Options

```
--base-url <url>          Responses API base URL; the /responses path is appended when missing
--model <name>            model to request (default gpt-5-codex)
--mock <scenario>         use the bundled fake endpoint instead: pass, fail-missing-events, fail-no-tools,
                          fail-bad-stream, fail-http, fail-streaming-continuation, or off (pass is used when
                          no --base-url is given)
--format <formats>        terminal, md, html or json; repeatable and comma-separated both work (default terminal)
--out <dir>               write the non-terminal formats into this directory
--out-base <name>         base file name for written reports
--fixtures <dir>          directory holding the fixture files
--only <scenario>         run exactly one scenario: a, b, c, d or e. It takes a single value, never a list:
                          `--only a,b` is rejected as unknown, and a second `--only` replaces the first rather
                          than adding to it — so `--only a --only b` measures b alone. A restricted run exits 2
                          by design (see exit codes).
--api-key-env <name>      environment variable holding the key (a key is never passed as an argument)
--max-requests <n>        request budget for this run, up to the hard ceiling of 64 (default 8)
--timeout <ms>            overall deadline for one exchange, headers and body included (default 30000, ceiling 300000)
--idle-timeout <ms>       give up when no response data arrives for this long (default 30000, ceiling 300000)
--max-response-bytes <n>  reject responses larger than this (default 2 MiB)
--include-raw-snippets    attach redacted request and response snippets to the report
--allow-private           allow a private-network (non-loopback) endpoint
--allow-remote            allow a public endpoint
--min-level <level>       exit 1 when the verdict is below this level (default RESPONSES-COMPATIBLE)
--allow-partial-exit-0    let a partial run exit 0 once it meets --min-level; the summary and every format
                          still carry the PARTIAL marker, so a pipeline that takes this must print it
--baseline <file>         compare this run against an earlier JSON report and exit 1 on a regression
--codex-smoke             also drive one real Codex CLI session and fold it into the verdict (cannot be
                          combined with --mock)
--dry-run                 print what would be sent, then stop
--verbose                 print every assertion, not just failures and warnings
--quiet                   print one summary line instead of the full report (onto stderr in JSON mode)
```

Other commands: `gui` (the local page, above), `gateway` (the local protocol gateway, below), `codex-smoke`
(detect the CLI and drive one real session), `mock` (serve the fake endpoint for manual testing), `fixes`
(list every remediation this tool can recommend), `help`.

`mock` binds `127.0.0.1` unless you say otherwise. `--host` and `--bind` (synonyms) change that, and binding
anything else — `0.0.0.0`, a LAN address — puts the fake endpoint on the network: whoever can reach that
address can watch the traces it replays, which is why it warns loudly and prints the address it bound. It
never receives a real key (the mock rejects the caller's own key). Stop it with Ctrl-C; there is no reason to
leave it running on a shared network.

`codex-smoke --detect` answers a narrower question with no endpoint at all: it reads `codex --version` and the
CLI's own help text, prints what it found, and exits 2 when there is nothing drivable — along with how to
install it. It never installs anything, never sends a request and never writes to `CODEX_HOME`; a real session
runs only when you leave `--detect` off.

`codex-smoke` goes through the same URL policy as `check`: a public endpoint needs `--allow-remote`, a
non-loopback private one needs `--allow-private`, and the refusal happens **before the CLI is looked for**, so a
machine without `codex` installed cannot mask it. `--mock` and `--codex-smoke` cannot be combined: the bundled
fake endpoint is served by this same process and the session is driven synchronously, so the run would block the
server it is talking to — and a session recorded against the fixture proves nothing about a gateway anyway.

A real session is **experimental**, and it needs a `codex` binary you already installed — this tool never
installs or upgrades the CLI for you. It creates its own throwaway `CODEX_HOME`, writes a complete `config.toml`
there (a `codex-compat` provider with `wire_api = "responses"`, pointed at the endpoint you named, key passed
through `OPENAI_API_KEY` and never written into the file), drives one text-only session, and deletes the
directory again. `--keep-logs` keeps it when you want to read the config back; the report only ever carries the
directory's basename.

## Report formats and exit codes

`--format terminal` (default) prints to stdout, and the machine-readable formats (`md`, `html`, `json`) are
written into `--out <dir>` when that is given and printed to stdout when it is not. stdout carries the report
and nothing else: scenario progress and `note:` lines go to stderr, so `check --format json | jq` parses one
document. The `--quiet` summary follows that same rule — `stdout` in terminal mode, `stderr` when the run is
JSON-only (`--format json` and no other format), because there `stdout` belongs to the document. (With
`--quiet`, only the terminal rendering is suppressed — a requested JSON document is still printed.)
The JSON document is the complete report and the other renderers work *from* it, so an archived JSON report can
be re-rendered later without rerunning anything.

| Exit | Meaning |
| --- | --- |
| `0` | the run completed and met `--min-level` |
| `1` | the run reached a verdict below `--min-level`, including an established critical failure |
| `2` | no complete decision was formed: configuration (including a missing or rejected credential), refusal, unusable mode, a restricted or partial run, or a budget that ran out having established nothing critical |

`1` beats `2`. Once a critical failure is established the endpoint has been decided, so a run whose budget then
runs out still reports `1` — the report marks itself `verdict.incomplete: true` and gives the reason in
`verdict.completenessNote`, which is what tells a reader the run was partial. A restricted (`--only`) or otherwise
partial run reports `2` by default: its level is a lower bound, so a clean narrow run is triage evidence rather
than a pass. The `--quiet` summary says so on the same line — `· PARTIAL` — and every format marks the restricted
scope, because a pipeline that greps one line must not be able to read a partial run as a pass. When a narrow run
is deliberate and its exit code has to mean "this gate passed", `--allow-partial-exit-0` opts out of the `2`: the
run then exits by `--min-level` like a complete one, while the PARTIAL marker stays in every output. The split
matters in a pipeline: `1` is a finding about the endpoint, `2` is a problem with the run itself.

Two kinds of run stop before they can say anything about the endpoint, and both exit `2`:

- **No usable credential.** A missing or empty `--api-key-env` variable, or no key anywhere, stops the run with the
  exact reason and sends nothing at all — a run without a credential would only measure the gateway's rejection of
  an empty one. No verdict line is printed. `--dry-run` is the exception: it sends nothing by definition, so it needs
  no key and it prints the URL it would call.
- **A rejected credential.** If a 401 or 403 arrives during the run, the report carries the sentence that the
  credential was rejected and the run exits `2` even when critical assertions failed: an auth rejection is a
  configuration problem, not a `NOT-READY` finding about the endpoint. No rung is reported at all — the terminal says
  `NO VERDICT`, and the level, both ceilings and the recommendation list are withheld from the JSON and from the
  Markdown and HTML reports, so no reader of any channel can take it for a compatibility finding. The assertion rows
  stay: they are what the run actually saw.

A 5xx is classified as what it is: an operational failure of the endpoint or the upstream behind it. The failure
text says so, the redacted upstream body travels with it, and the route / base-URL advice is withheld — a server
that returned 500 is not evidence about the Responses protocol.

**Advice carries its layer, and the layer is decided before the advice is written.** Every report says which layer
the run failed at: `connection` when nothing in the run reached HTTP (a refused connection, a name that would not
resolve, a deadline that expired with the socket open, a server that accepted the request and never answered),
`protocol` when an HTTP response arrived and the shape of what came back is the finding, and `none` when nothing
failed. A connection-layer run gets connection-layer advice (`F-CONNECTION-*`: is the address reachable, the port
open, the proxy or the TLS chain in the way) and no route or base-path advice — and its fix heading says so, because
"check your base path" is a wrong answer to "the connection was refused". In the JSON the layer travels as
`verdict.failureLayer`, and as `layer` on every entry of `fixes`; in the other three formats it is printed next to
each fix and named once when a whole run sits on the connection layer.

### Comparing two runs

An archived JSON report can serve as the baseline for the next run:

```bash
codex-compat check --base-url https://gateway.example/v1 --format json --out reports/
# a week and one gateway upgrade later
codex-compat check --base-url https://gateway.example/v1 --baseline reports/codex-compat-report.json
```

The report then carries a `baseline` object, and every format prints what changed: the direction, the
per-assertion diff and the ids that moved. The four directions are `regressed`, `improved`, `unchanged` and
`mixed`, and `mixed` is never rounded to "nothing changed" — two assertions fixed and three broken is reported
as `mixed`.

`--baseline` only ever raises the exit code, and only when the comparison can carry it. That needs the two runs
to be on the same rung, the current run to have covered the whole surface, and something to have actually got
worse; a `--codex-smoke` baseline compared against a protocol-only run is reported as *not comparable* and
leaves the exit code alone. A baseline that is missing, is not JSON, is not one of this tool's reports, or was
written by a different schema version stops the run at exit `2` and says which of those it was.

## Offline config check: `doctor`

`check` needs an endpoint; `doctor` needs nothing. It reads the Codex CLI config you already have — `~/.codex/config.toml`,
`$CODEX_HOME/config.toml` when that variable is set, or whatever `--config` names — and reports what the CLI would do with
it: the `base_url` (redacted if it carries credentials), the URL the CLI composes from that base URL, the `wire_api`, and
whether the variable named by `env_key` is set and non-empty — never its value.

It prints **no key value** — a `base_url` that carries credentials is redacted before it is shown — sends **no request** and needs **no network**. The error patterns it names are the ones that
still look like a working config: `/v1` doubled (`…/v1/v1`) or missing, a `base_url` that already ends in `/responses` (the
CLI appends its own, so that becomes `/responses/responses`), plain `http` to a host that is not this machine, and a
`wire_api` that is not `responses`.

```bash
codex-compat doctor                            # the default location
codex-compat doctor --config ./config.toml     # any file you name
# -> provider, base_url, wire_api, env_key (set and non-empty / not set), the composed request URL, then problems and notes
```

Exit codes: `0` no configuration problem, `1` configuration problems found, `2` the file is missing or cannot be parsed.
`doctor` never judges an endpoint: a config can be flawless and the gateway still refuse every request — that is what
`check` is for.

## Local protocol gateway: `gateway`

`gateway` (new in **0.5.0**; the Chat Completions entry below ships since **0.7.1**) is a small loopback HTTP
server that speaks the protocols this tool knows and routes each request by
model to an upstream you name. It is for pointing existing clients at a gateway that speaks another protocol —
the wire translation runs here, on this machine.

- `POST /v1/messages` — Anthropic Messages
- `POST /v1/responses` — OpenAI Responses
- `POST /v1/chat/completions` — OpenAI Chat Completions

The path fixes the entry protocol; the body never re-routes a request (a conflicting body is rejected in that
path's own error format). Supported upstream combinations: Messages → Messages (pass-through, only the model is
replaced), Messages → Responses and Messages → Chat Completions (request, response and SSE translation),
Responses → Responses (pass-through with the HTTP boundary), Responses → Chat Completions (translation),
Chat Completions → Chat Completions (pass-through, only the model is replaced), Chat Completions → Responses
(translation). Responses → Messages and Chat Completions → Messages are refused with `400` and `unsupported
protocol combination`. The translation maps `system` → `instructions`, text and tool blocks ↔ input items,
`tool_use` ↔ `function_call`, `tool_result` ↔ `function_call_output`, `tools` / `tool_choice`, `max_tokens` →
`max_output_tokens`, `stop_reason` and usage; streamed `input_json_delta` fragments are reassembled into tool
arguments. On the Chat Completions entry the client keeps the tool loop: the next request carries the assistant
`tool_calls` message and one `role: "tool"` message per result, and streamed `delta.tool_calls` fragments are
forwarded per `index` in arrival order so the client can concatenate the arguments. Both `--upstream-protocol`
and a routes file's `protocol` accept `openai-chat-completions`.

Since **0.8.1** a converted response is only presented as a normal completion when its own evidence
supports that: a terminal status that contradicts an inner item, a `tool_calls` finish without tool
evidence, or tool arguments that are not valid JSON are refused with the entry protocol's own error
(HTTP 502 or its error event) instead of being turned into an empty `{}` input or an `end_turn`.
A legal empty completion, a partial `incomplete` with `max_output_tokens`/`max_tokens`/`content_filter`,
a legal tool call and a plain one-choice response are kept. On a stream the terminal event is checked
against the tool calls and text actually observed. The request's known credentials — the inbound key,
an upstream key from the environment and a route key — are withheld wherever they would be echoed:
as raw bytes, JSON-escaped values (including Unicode escapes), URL-encoded or base64 forms, in error
bodies, native pass-through, converted output, logs and verify records. A credential shorter than six
characters cannot be replaced without damaging ordinary prose, so the gateway logs a warning and withholds
any response or stream that contains it instead; the stream boundary also holds back a short prefix of
each logical text and tool-argument channel so a credential assembled from separate SSE deltas cannot
cross it. These are guards for the known credentials of one request, not a general DLP claim.

```bash
# one shared upstream (flag mode); a loopback upstream needs no allow flag
npx codex-compat-cli@0.8.0 gateway --port 4570 \
  --upstream-url http://127.0.0.1:8080/v1 \
  --upstream-protocol openai-responses \
  --model claude-gateway

# or a routes file: [{model, upstreamUrl, protocol, upstreamModel, keyEnv?}]
npx codex-compat-cli@0.8.0 gateway --routes ./gateway-routes.json
```

It binds `127.0.0.1` only (default port 4570; `--port 0` picks a free one) and prints its two entry addresses.
An upstream on a public host needs `--allow-remote`, a non-loopback private one needs `--allow-private`; the
refusal happens before the server listens. The upstream key is read from the variable named by `keyEnv` /
`--key-env`; with neither, the inbound request's key is forwarded. Keys are never logged.

Acceptance record: [docs/acceptance-0.5.md](docs/acceptance-0.5.md) — 29 frozen rows (P01–P04, M01–M05,
T01–T07, C01–C05, S01–S03, R01–R05), the protocol-detection precedence, the SSE lifecycle matrix, and the real
Claude Code 2.1.357 end-to-end runs with their archived transcripts; and
[docs/acceptance-0.6.md](docs/acceptance-0.6.md) — the Chat Completions entry: non-streaming and streaming
tool-loop evidence, the route matrix, and the delivery contract (the client keeps the tool loop). What it is
not: a credential vault, or a claim about any hosted vendor — the end-to-end runs went through a local loopback
upstream. Known limits: `stop_sequences`, `metadata` and `thinking` are dropped when translating Messages →
Responses; since 0.8.1 a Responses `function_call` whose arguments are not valid JSON is refused with a
502 error on the Messages side instead of becoming an empty input object; WebSocket continuation is still
not implemented, and both `Responses → Messages` and
`Chat Completions → Messages` are refused rather than translated; the Chat Completions tool loop runs in the
client — the gateway forwards the assistant `tool_calls` message, each `role: "tool"` result and the streamed
argument fragments, and executes no tool itself.

## In CI

```yaml
name: codex gateway compatibility

on:
  workflow_dispatch:
  schedule:
    - cron: '0 6 * * 1'

jobs:
  gateway:
    runs-on: ubuntu-latest
    steps:
      - name: Check the gateway speaks the Responses dialect
        run: |
          npx -y codex-compat-cli@0.8.0 check \
            --base-url "$GATEWAY_URL" \
            --model "$GATEWAY_MODEL" \
            --allow-remote \
            --format json,md --out reports --out-base codex-compat --quiet
        env:
          GATEWAY_URL: ${{ secrets.CODEX_GATEWAY_URL }}
          GATEWAY_MODEL: ${{ vars.CODEX_GATEWAY_MODEL }}
          CODEX_COMPAT_API_KEY: ${{ secrets.CODEX_GATEWAY_KEY }}

      - name: Keep the report for the next incident
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: codex-compat-report
          path: reports/
```

Three things in this snippet are deliberate. The version is **pinned** — a checker that silently moves under
your gate is worse than no gate, so bump it on purpose. `--allow-remote` is written out rather than implied.
And the exit codes are left to fail the build: `1` means the endpoint was judged not ready, which is the
finding you wanted; `2` means the run was refused before it sent anything (an unusable configuration), which
is usually a workflow mistake rather than a gateway verdict. This repository does not ship a published
Action — copy this, don't depend on it.

Because `1` and `2` are distinct — and `1` outranks `2`, so an established critical failure is reported even when
the budget later runs out — a broken deployment fails differently from an incompatible gateway. This
repository runs the same idea offline in [`.github/workflows/ci.yml`](.github/workflows/ci.yml): `npm run verify`
(typecheck, lint, the unit suite under its 85/70/85/85 coverage gate, build) plus frozen mock acceptance paths, so
only a regression in this repository can turn that job red. The acceptance job pins the whole contract — a passing
mock run exits 0, every fail mode exits 1, a refusal (literal key in `argv`, unknown `--mock` name, private target
without `--allow-private`) exits 2 before any request, a partial run exits 2 and marks itself incomplete, a
stalling endpoint still ends in a verdict instead of hanging, and a key from the environment never shows up in a
report. It also regenerates the sample reports (`npm run examples`) and fails on any diff, so the checked-in
examples cannot drift away from what the current code prints.

A third job, `release-gate`, checks the two things no unit test can. That no publishing placeholder survived the
rename (`npm run check:placeholders`) — a placeholder is not a defect in code but a decision nobody made, which is
why it is a gate rather than an assertion. And that the tarball npm would upload is the package this repository
actually validated (`npm run check:pack`: required files present, no local evidence shipped, the `bin` present with
its shebang). `npm publish` runs the placeholder gate a second time through `prepublishOnly`, so a forgotten
placeholder cannot reach the registry even if CI is skipped.

## Security posture

- **The key never arrives in `argv`.** `--api-key-env <NAME>` reads that variable and only that variable —
  naming one that is unset is a refusal, not a fallback to another name. Without it, the run reads
  `CODEX_COMPAT_API_KEY`, then `OPENAI_API_KEY`. The CLI refuses to run if a literal key appears on the command
  line, and the report records only *which* variable was used.
- **Public and private endpoints need an explicit opt-in.** A public host without `--allow-remote`, or a
  non-loopback private host without `--allow-private`, stops the run with exit code 2 before the first request.
  Loopback and `*.localhost` need neither. The tool classifies; it never discovers — which cuts both ways, and
  every report says so: a hostname whose DNS answer changes, or one that resolves into loopback or private
  address space, can defeat the class it was given. The name you pass is the name you vouch for.
- **Redaction is lossy by design.** Secrets become fixed placeholders — never partial values — and redaction
  happens before anything is stored, so report evidence is safe to paste into a public issue. URLs are redacted
  by parsing, not by regex.
- **Read-only.** It sends protocol requests to the endpoint you named and writes nothing to the far side.
- **No telemetry, no account, no update check.** Two runtime dependencies (`commander`, `zod`), no analytics,
  nothing uploaded anywhere.

Details, including the redirect policy: [docs/security.md](docs/security.md).

## What a clean run still does not prove

A passing verdict is evidence about the wire format of the endpoint on the date in the report. It does not
establish that the Codex CLI completes a session (that needs `--codex-smoke`), and it says nothing about:

- tool *execution* — the tool checks that a call is handed over well-formed, it never runs one;
- streaming shapes only a broken server produces (covered by mock modes and unit tests, never by asking a
  healthy gateway to misbehave);
- stateful continuation beyond the single round scenario d exercises;
- long-context, truncation and token limits, latency and cost — none of these are thresholds anywhere in this
  tool;
- authentication failures and rate limiting against somebody else's endpoint;
- the DNS answer behind a hostname: the URL policy classifies the name as written and never resolves it, so a
  name that resolves somewhere else is a name you vouched for rather than one the tool checked;
- anything that is not the Responses API: Chat Completions, embeddings and Realtime are out of scope.

The full list, plus the gaps specific to this checkout, is in [docs/limitations.md](docs/limitations.md).
The short version of the second one: three real gateways have been tested here — one public host stopped at
`NOT-READY`, one loopback proxy came back `RESPONSES-COMPATIBLE`, and one self-hosted gateway reached
`CODEX-READY` with a real Codex CLI session (see [Tested endpoints](#tested-endpoints) and the
[L2 case](docs/cases/l2-self-hosted-gateway.md)). The `--codex-smoke` path has been driven exactly once
through that last run: exercised, not battle-tested.

## How this compares

Two tools come up whenever someone asks "can't I just use X for this?" They answer different questions, and
that difference is the point. Everything below was checked on 2026-12-18 and links to its source.

**CompatCanary** ([CognizenOrg/compatcanary](https://github.com/CognizenOrg/compatcanary), MIT) is an OpenAI-API
conformance scanner. Its default `modern` profile sends seven deterministic live probes — model discovery, Chat
Completions, streaming, tool calls, structured output, and the Responses API — and reports a score such as
`Score: 76/100` with a required-compatibility PASS/FAIL
([README](https://github.com/CognizenOrg/compatcanary/blob/main/README.md),
[npm](https://registry.npmjs.org/compatcanary)). It is deliberately general: Chat Completions is a first-class
target. It says nothing about the Codex CLI — the word "codex" does not appear in its README, compatibility
matrix, changelog or probe sources (last npm release 0.2.2 on 2026-07-10, checked 2026-12-18). `codex-compat` asks one narrower question, grades it as a four-rung readiness ladder rather than a
score, and its default run is offline.

**promptfoo** ([promptfoo/promptfoo](https://github.com/promptfoo/promptfoo), MIT, checked 2026-12-18) is an evaluation and red-teaming framework. It supports both Chat Completions
(`openai:chat:<model>`) and the Responses API (`openai:responses:<model>`), can point at a custom gateway via
`config.apiBaseUrl`, and additionally ships Codex providers (`openai:codex-sdk`) that run the local Codex CLI
through OpenAI's TypeScript SDK ([OpenAI provider docs](https://www.promptfoo.dev/docs/providers/openai/),
[Codex SDK docs](https://www.promptfoo.dev/docs/providers/openai-codex-sdk/)). Its model is an eval suite —
`prompts` + `providers` + `tests` + `assert` — scoring the content and behaviour of responses. I did not find a
documented endpoint-dialect conformance verdict in its OpenAI or Codex provider documentation; treat that as
"not found in the pages I read", not as "does not exist".

So: promptfoo asks *how good are the answers*, CompatCanary asks *how OpenAI-compatible is this API*, and
`codex-compat` asks *will Codex run on it*. The last one replays fixed SSE traces instead of driving a live
endpoint, and its ladder's top rungs require evidence the other two do not collect (a driven CLI session, and a
non-mock target).

**A naming note.** The unscoped npm name `codex-compat` was taken on 2026-10-18 by an unrelated project — a
local cross-provider rewrite proxy for Codex multi-agent requests
([registry](https://registry.npmjs.org/codex-compat),
[DefetC/codex-compat](https://github.com/DefetC/codex-compat)) — which is why this package ships as the
unscoped name `codex-compat-cli`. Its [LICENSE](https://github.com/DefetC/codex-compat/blob/main/LICENSE) is MIT
for the source, with one carve-out: the fused prompt document `config/prompts/deepseek-codex.md` carries
third-party text and is excluded from the grant, so "MIT" alone would be the wrong summary of it.

It is a **request rewriter, not a conformance checker**: it sits in front of a provider and changes Codex
multi-agent traffic, while this tool sends its own requests, judges what comes back and executes nothing. It
shares no code with this project, and it is not the package you install — `codex-compat-cli` is.

## Early real-world validation

We registered with and screened approximately 35 providers, identifying two positive cases. This was a self-selected sample, not a representative market survey, and should not be interpreted as a market-wide compatibility rate. The "approximately 35" is a **self-reported count**: no ledger survives for the registration list, so the number cannot be audited and is not a test result. The auditable part now ships in the repository — [docs/cases/screening-ledger.md](docs/cases/screening-ledger.md) records **ten numbered entries (S01–S10)**: **two of them carry a raw report**, which are the two positives [gui/d03/samples/real-callbox.report.json](gui/d03/samples/real-callbox.report.json) and [gui/d03/samples/real-apiyi.report.json](gui/d03/samples/real-apiyi.report.json) — each `RESPONSES-COMPATIBLE`, `mode: live`, with the endpoint fields emptied and a re-checkable SHA-256 — plus one historical record with no raw JSON and seven rows marked `evidence-incomplete`, whose earlier `NOT-READY` claim no evidence supports and which are therefore not counted as protocol negatives.

In a separate real-world test, the official Codex CLI drove two sessions end to end through one verified gateway: one **plain-text task**, and one session that **had to use a tool** — the prompt asked it to run `echo codex-tool-round-trip-ok`, the CLI ran it locally, the output travelled back to the model and the answer quoted it. That record earned a PASS under the tested configuration — from an independent end-to-end acceptance (written up in-repo as [docs/cases/l2-self-hosted-gateway.md](docs/cases/l2-self-hosted-gateway.md)), not from a `check` verdict. The case also records what this does **not** cover: that tool session was driven by the CLI's **built-in shell tool** rather than a Responses `function_call`, and **file reading, code modification and test execution were not exercised at all**.

This demonstrates a working integration path for the tested gateway and setup. It does not establish broad provider compatibility, multi-gateway coverage, or universal compatibility across models and configurations.

## Tested endpoints

The table stays short on purpose: only redacted, maintainer-run evidence goes here, the host is never
named, and the raw JSON stays outside the repository. It fills in from
[endpoint reports](.github/ISSUE_TEMPLATE/endpoint-report.yml) — redacted JSON only.

| Endpoint class | Gateway | Gateway version | codex-compat | Date | Verdict |
| --- | --- | --- | --- | --- | --- |
| public host | other (streaming-only Responses gateway) | — | 0.1.0 | 2026-12-18 | `NOT-READY` |
| localhost loopback proxy | OpenAI-compatible cloud gateway behind a loopback proxy | — | 0.1.0 | 2026-12-18 | `RESPONSES-COMPATIBLE` |
| self-hosted gateway | LiteLLM proxy, started locally by the maintainer | 1.114.0 | 0.1.2 | 2026-12-18 | `CODEX-READY` † |
| third-party gateway (L3) | independent relay, streaming Responses | — | probe | 2026-12-19 | `NOT-READY` (stateful continuation) |

† Measured with 0.1.2, including the since-corrected fixture-id attribution; pending re-measurement with 0.1.6.

**Contributing a report.** Run the checker against a gateway you are authorized to test, then file the
[endpoint report](.github/ISSUE_TEMPLATE/endpoint-report.yml) with redacted JSON only — the tool's redaction
layer strips keys and hosts; never paste a key. State gateway class/version, model, date and tool version.
Failing reports are as welcome as passing ones. Entries are maintainer-reviewed before joining the table;
a verdict is scoped to that gateway, model and date, not a certification.

- **L3 row.** Independent third-party relay: streaming text and first-round tool call returned 200, but
  `previous_response_id` continuation and tool-result return both failed with HTTP 400, while stateless
  replay of the same history succeeded — the fault is in the stateful continuation path. Negative sample,
  recorded 2026-12-19.
- **Public host row.** The gateway only accepts `stream: true`; the non-streaming scenario (`a`) was answered
  with HTTP 400 `stream_required`, failing `A-HTTP-STATUS`, `A-JSON-ENVELOPE` and `A-OUTPUT-ITEM-TYPE`.
  Scenarios `b` (streaming text), `d` (tool round trip) and `e` (error shapes) passed; `c` (tool call) also
  failed with no `function_call` item emitted, and one warning (`D-STATEFUL-CONTINUE`) fired. This is not a
  pass and not a certification — it is what a streaming-only gateway looks like to a client that also sends
  `stream: false`.
- **Localhost row.** Measured through a loopback proxy in front of a hosted model: all five scenarios passed
  with `RESPONSES-COMPATIBLE` and one warning (`D-STATEFUL-CONTINUE`). A loopback endpoint is not a public
  gateway, so it is listed for completeness only.
- **Self-hosted row.** The first run where the top rung is real: five of five scenarios passed, six
  warning-level checks were listed, and a real Codex CLI (`0.179.0`) completed both a text session and a
  session that ran a shell command and fed its output back to the model. The full write-up is the
  [L2 case](docs/cases/l2-self-hosted-gateway.md), and it also records the defect that run exposed in **this**
  tool: the smoke had been handing the CLI an endpoint URL that already ended in `/responses`, which the CLI
  appends itself, so the session posted to `/v1/responses/responses` and died before the first token. To
  reproduce this row locally, start a gateway of your own on loopback, point one model alias at it, then:

```bash
export CODEX_COMPAT_API_KEY=…                  # your gateway's key; never passed in argv
node dist/cli.js check \
  --base-url http://127.0.0.1:4123/v1 --model codex-golden \
  --api-key-env CODEX_COMPAT_API_KEY --codex-smoke --timeout 60000 \
  --format json,md --out reports --out-base l2-self-hosted-gateway
# -> CODEX-READY, 5/5 scenarios, 6 warnings, 7/8 requests, 0 timeouts
```

  Install the proxy's `[proxy]` extra **and** `a2a-sdk`: on LiteLLM 1.114.0 the extra alone crashes on start
  (`litellm/a2a_protocol/card_resolver.py:229`). Put `codex` on `PATH` before the smoke — the tool refuses to
  guess when it cannot confirm the CLI's flags.
- **Why one `curl` is not enough.** The self-hosted row answers a plain `curl` to `/responses` with HTTP 200,
  passes every scenario, and still fails `D-STATEFUL-CONTINUE`: a follow-up turn carrying
  `previous_response_id` is rejected with HTTP 400 (`Previous response with id … not found`, `No fallback was
  attempted`). A client that hard-requires server-side state breaks on the second round of a tool round trip;
  one that replays the whole `input` array does not, which is why the verdict stayed `CODEX-READY` — the CLI
  replayed the input instead of failing. That is the defect class a 200 cannot show you.
  **Attribution (0.1.3):** this row's `400` was produced by `codex-compat` 0.1.2 sending the fixture's template
  `previous_response_id` instead of the response id the first leg had created, so it does **not** show that this
  gateway lacks stateful support — the case file carries the full correction, and the row is re-measured from
  0.1.3 on. The lesson rests on the shape of the failure, not on that one id: a broken second round trip is
  invisible to a single `curl`.

A report is also the only way the 67 reported assertion levels stop being calibrated against the fixtures and
start being calibrated against reality.

## Repository layout

```
codex-compat/
├── src/            the tool — CLI, request runner, validators, the four report renderers
│   ├── codex-smoke/    drives a real Codex CLI session in a throwaway CODEX_HOME
│   ├── gateway/        the local protocol gateway (Messages ↔ Responses ↔ Chat Completions)
│   ├── mock/           the bundled fake endpoint and the fault transforms it can apply
│   ├── report/         terminal, JSON, Markdown and HTML renderers
│   ├── security/       request limits, redaction, URL policy
│   └── validators/     assertion registry, assertion collector, event state machine
├── tests/          the vitest suite (95 files, 1139 tests)
├── fixtures/       the hand-crafted wire transcripts each scenario replays
├── examples/       two archived runs, committed as offline evidence
├── scripts/        the Node scripts behind npm run inventory / check:* / examples
├── docs/           reference pages, an index, the case library, and the images the README embeds
└── .github/        the CI workflow (four job instances) and the issue templates
```

| Path | What it is | Who edits it |
| --- | --- | --- |
| `src/` | The tool. One module per concern: argument parsing, the request runner and its timers, SSE parsing, the validators, the report. Module-by-module detail is in [`src/README.md`](src/README.md). | Anyone adding behaviour |
| `src/codex-smoke/` | The one path that leaves the checker's own process: it runs the real Codex CLI against the endpoint in a throwaway `CODEX_HOME`, and reports only that directory's basename. | Changes to the smoke path or the probe |
| `src/gateway/` | The local protocol gateway: path-protocol detection, Messages ↔ Responses ↔ Chat Completions request/response/SSE translation, per-model routing and the loopback server. | Changing the gateway's protocol mapping |
| `src/mock/` | The bundled fake endpoint and the transforms that turn a passing trace into a failing one (`fail-no-tools`, `fail-bad-stream`, …). It is started in-process by a run and by the tests. | Adding a failure shape |
| `src/report/` | The four renderers (terminal, JSON, Markdown, HTML) and the shared coverage/redaction helpers they agree through. | Adding or changing a report field |
| `src/security/` | The guardrails: request limits and their clamps, the redaction layer, and the URL policy that classifies loopback / private / public hosts. | Touching limits, redaction or URL handling |
| `src/validators/` | The heart of the checking: `registry.ts` (every assertion id, level and fix), `assert.ts` (the collector), `state.ts` (the event state machine), `schemas.ts` (envelope schemas). | Adding an assertion id |
| `tests/` | The vitest suite that pins each of those claims, including one file per defect the tool has fixed. [`tests/README.md`](tests/README.md) says what each file pins. | Any behaviour change |
| `fixtures/` | The wire transcripts each scenario replays, generated byte-exact (including a UTF-8 split across chunk boundaries) and refused when stale. [`fixtures/README.md`](fixtures/README.md) lists them. | Only `scripts/make-fixtures.mjs` |
| `examples/` | Two archived runs — `examples/verdicts/pass/report.{json,md}` and `examples/verdicts/fail-no-tools/report.{json,md}` — kept as evidence a visitor can read without a key. | `npm run build && npm run examples` |
| `scripts/` | The Node scripts behind `npm run inventory`, `check:placeholders`, `check:pack`, `examples` and the fixture generator. [`scripts/README.md`](scripts/README.md) is the index. | Adding tooling |
| `docs/` | The reference pages, their index and `cases/` — redacted captures of real runs — plus the images the README embeds. [`docs/README.md`](docs/README.md) lists every page. | Any behaviour change that a page describes |
| `gui/` | The built local pages — `gui/d03/index.html` with its bundle and the sample manifest — committed so a reviewer can open the page without running a build. Generated from `src/gui/**` by `scripts/build-gui.mjs`; the run output `gui-reports/` is ignored. | Only by `npm run build:gui` |
| `.github/` | `workflows/ci.yml` — the `verify`, `acceptance` and `release-gate` jobs — plus `PULL_REQUEST_TEMPLATE.md` and the four issue templates in `ISSUE_TEMPLATE/`. | Changing CI or the issue forms |
| `package.json` | Name, version, the `codex-compat` bin, the published `files` list, and every `npm run` script (including `prepublishOnly`). | Adding a script or a published path |
| `package-lock.json` | The exact dependency tree `npm ci` installs in CI. | `npm install` only |
| `tsconfig.json` | TypeScript settings: `strict`, NodeNext resolution, no emit (the bundler emits). | Changing compiler strictness |
| `tsup.config.ts` | The bundler config for the two entries (`cli`, `index`) and the shebang banner. | Changing the build |
| `vitest.config.ts` | Test discovery and the coverage thresholds `npm run verify` enforces. | Changing test or coverage policy |
| `eslint.config.js` | The flat lint config, including the ban on non-null assertions. | Changing lint policy |
| `.gitattributes` | Pins every text file to LF in the repository and marks the images and tarballs binary. | Rarely — line-ending policy |
| `.gitignore` | Keeps `reports/`, `node_modules/`, tarballs and local scratch out of history. | Adding a generated path |
| `README.md`, `README.zh-CN.md` | The two entry points; they describe the same tool, and both carry this layout. | User-visible behaviour |
| `CHANGELOG.md` | Keep-a-Changelog entries per version. | Every release |
| `DECISIONS.md` | Architecture decisions with the reasons behind them, including the ones that were reversed. | A decision that changes the design |
| `ROADMAP.md` | What is in scope now and what is deliberately not. | Scope changes |
| `CONTRIBUTING.md` | How to build, test and propose a change. | Process changes |
| `CODE_OF_CONDUCT.md` | The Contributor Covenant this repository adopts. | Rarely |
| `LICENSE` | MIT, for this repository's own code and text — the naming note above explains the unrelated project that holds the npm name. | Never |

Rule of thumb: a directory that needs explaining gets its own `README.md` next to it, and the index names what
belongs in it — so a visitor who opens a folder on GitHub sees the explanation without reading the code.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the local workflow, the assertion-id convention and what a new
scenario must declare. [docs/how-it-works.md](docs/how-it-works.md) explains the pipeline,
[docs/assertion-policy.md](docs/assertion-policy.md) explains how a check gets a level,
[docs/adding-a-scenario.md](docs/adding-a-scenario.md) is the walkthrough, and
[docs/good-first-issues.md](docs/good-first-issues.md) lists five starter tasks.

Every non-obvious decision in this tool — and the reason it was made — is in [DECISIONS.md](DECISIONS.md).
Where this goes next is [ROADMAP.md](ROADMAP.md); what changed is [CHANGELOG.md](CHANGELOG.md).

## License

MIT — see [LICENSE](LICENSE).
