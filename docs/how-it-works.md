# How codex-compat works

`codex-compat-cli` exists to answer one question: can this LLM endpoint actually run Codex? It
answers it by replaying hand-crafted, Codex-style Responses API traces against an endpoint and grading
what comes back on a four-rung ladder:

```
NOT-READY  ->  RESPONSES-COMPATIBLE  ->  CODEX-SMOKE-TESTED  ->  CODEX-READY
```

It is a third-party diagnostic tool, not an OpenAI product. It does not use the OpenAI SDK: the platform
`fetch` is used on purpose, because "the OpenAI SDK hides exactly the protocol details this tool exists
to measure" (`src/runner.ts:16`). The default budget is 8 requests per run and 30 s per request
(`src/security/limits.ts:34-35`).

## Pipeline at a glance

| Stage | Source | Responsibility |
| --- | --- | --- |
| Command line | `src/cli.ts` | argv guard, subcommands, orchestration, exit codes |
| Config and safety | `src/config.ts`, `src/security/url-policy.ts` | limit clamping, environment-only key resolution, URL classification |
| Fixtures | `src/fixtures.ts`, `fixtures/*.json` | load and validate hand-crafted transcripts, select live traces |
| Replay engine | `src/runner.ts` | request budget, timeout, redirects, byte cap, capture |
| SSE parser | `src/sse.ts` | incremental frames, UTF-8 across chunk boundaries |
| Validators | `src/validators/schemas.ts`, `state.ts`, `registry.ts`, `assert.ts` | envelope parsing, event state machine, assertion ids and levels |
| Scenarios | `src/scenarios.ts` | scenarios a-e, live trace selection, per-scenario assertions |
| Verdict and fixes | `src/verdict.ts`, `src/fixes.ts` | the ladder, its reasons, the protocol ceiling; remediation hints with a confidence level each |
| Redaction and report | `src/security/redact.ts`, `src/report/*` | the single masking layer; terminal, markdown, HTML and JSON rendering |
| Offline mock and smoke | `src/mock/server.ts`, `src/codex-smoke/index.ts` | bundled fake endpoint; optional real Codex CLI session |

## 1. CLI arguments to configuration

`check` (the default command), `mock`, `codex-smoke` and `fixes` are the four subcommands
(`src/cli.ts:606-686`). Running with no arguments at all is the zero-config demo: it is rewritten to
`check --mock pass` (`src/cli.ts:691`). Before the parser runs, `assertNoPlaintextKey` scans argv
(`src/cli.ts:689`, guard in `src/config.ts:66-85`) and refuses any forbidden key flag
(`src/config.ts:50-59`) or a bare positional argument starting with `sk-`, `sk-ant-` or `Bearer`. See
[security.md](security.md).

`check` options (`src/cli.ts:619-652`):

| Flag | Effect |
| --- | --- |
| `--base-url <url>` | Responses API base URL; the `/responses` path is appended when missing |
| `--model <name>` | model to request (default `gpt-5-codex`, `src/constants.ts:16`) |
| `--mock <scenario>` | run against the bundled fake endpoint instead of a network target |
| `--format <formats>` | `terminal`, `md`, `html`, `json`; repeatable or comma-separated (default `terminal`) |
| `--out <dir>`, `--out-base <name>` | directory and base file name for written reports |
| `--fixtures <dir>` | directory holding the fixture files |
| `--only <scenario>` | run a single scenario: `a`, `b`, `c`, `d` or `e` |
| `--api-key-env <name>` | environment variable holding the key |
| `--max-requests`, `--timeout`, `--idle-timeout`, `--max-response-bytes` | budget, overall deadline per request, body stall deadline, response size cap |
| `--include-raw-snippets` | attach redacted request and response snippets |
| `--allow-private`, `--allow-remote` | confirm a private-network or public target |
| `--min-level <level>`, `--codex-smoke` | exit-code floor (default `RESPONSES-COMPATIBLE`); also drive one real CLI session |
| `--dry-run` | print what would be sent, then stop |
| `--verbose`, `--quiet` | print every assertion, or one summary line |

`buildConfig` (`src/config.ts:172-239`) clamps the numeric limits with a warning, resolves the key from
the environment only, and asks the URL policy to classify the target. With neither a target nor mock
mode it refuses to run (`src/config.ts:201-205`). `--dry-run` prints the planned request count per
scenario, the budget and the timeout, and sends nothing (`src/cli.ts:435-465`).

## 2. Fixture traces

Fixtures are hand-crafted transcripts, not recordings: `fixtures/scenario-a.json` through
`scenario-e.json`, listed in `fixtures/manifest.json`. Each file declares `fixture-version`, `scenario`,
`hand-crafted: true`, `recorded: false`, a `note` and a `traces[]` array; each trace carries a
`request-body`, optional headers and either a `response-body` (non-streaming) or an `sse-body`
(streaming).

`FixtureStore` locates the directory, parses each file and validates it strictly
(`src/fixtures.ts:29-77`, `122-205`). A fixture whose declared `fixture-version` does not match
`FIXTURE_SCHEMA_VERSION` is refused rather than interpreted, "because a stale transcript produces a
confidently wrong verdict" (`src/fixtures.ts:11-14`). `integrityReport()` adds the namespace rules
described in [adding-a-scenario.md](adding-a-scenario.md).

A scenario replays only the traces named in `SCENARIO_DEFINITIONS[].liveTraces`
(`src/scenarios.ts:90-121`); the rest are extended shapes used by the tests and the mock.

## 3. Replay engine

`Runner.post` (`src/runner.ts:74-79`) reserves one slot from the shared `RequestBudget` before sending;
exhaustion throws a `RunnerError` of kind `budget` rather than sending anyway. Per request the engine:

- sends the fixture body with the scenario headers through platform `fetch` with `redirect: 'manual'`
  (`src/runner.ts:109-115`);
- arms an `AbortController` timer for `timeoutMs` and counts timeouts separately (`src/runner.ts:105-129`);
- follows at most `maxRedirects` (3) redirects itself, and on an origin change deletes `authorization`,
  `api-key`, `x-api-key`, `cookie` and `proxy-authorization` before continuing, then drains the redirect
  body so the socket is not left half-read (`src/runner.ts:133-161`);
- reads the body incrementally and aborts with kind `too-large` as soon as the byte cap is crossed
  (`src/runner.ts:204-234`, `174-180`);
- returns an `HttpCapture` whose URL, JSON body and frames have already passed through the redactor, and
  whose response headers are limited to the `SAFE_RESPONSE_HEADERS` allow-list
  (`src/runner.ts:45-58`, `164-197`);
- keeps a request or response snippet only when `includeRawSnippets` was set, truncated on a character
  boundary to `maxSnippetBytes` (`src/runner.ts:96-98`, `182-184`, `245-248`).

Retries: there are none. `Limits` carries only what the runner enforces — `maxRequests`, `timeoutMs`,
`maxResponseBytes`, `maxRedirects`, `maxSnippetBytes` (`src/security/limits.ts:7-19`) — and a transport
failure is reported as evidence, never retried blindly (`DECISIONS.md`).

## 4. SSE parser

`SseParser` (`src/sse.ts:18-212`) is incremental, and its header names the three rules naive
implementations get wrong: a chunk boundary is not a frame boundary, a chunk boundary is not a character
boundary, and `data:` may appear several times in one frame.

- `push(chunk)` decodes with `TextDecoder({ stream: true })`, so a multi-byte character split across two
  network reads is reassembled instead of turning into U+FFFD (`src/sse.ts:19`, `28-31`).
- CRLF is normalised, frames end on a blank line, and a frame's data is its `data:` lines joined with a
  newline (`src/sse.ts:85-141`).
- `end()` flushes the decoder and emits a legal trailing frame without its blank-line terminator, and
  records truncation when characters are left inside an unterminated frame (`src/sse.ts:38-59`).
- Comment frames (`:heartbeat`) produce no event but are counted, unknown field names are ignored, and
  frames with data but no `event:` field, or with non-JSON data, become parse issues rather than throws
  (`src/sse.ts:114-141`, `191-208`).

`parseIssues` and `collected` are the parser's output, which is what makes the streaming warnings in
[assertion-policy.md](assertion-policy.md) evidence-based. The runner replays recorded chunk boundaries
through this parser on the streaming path (`src/runner.ts:186-193`), so the streaming code under test is
exercised exactly as it would be against a live stream.

## 5. Validators

`src/validators/schemas.ts` parses the non-streaming envelope and the stream event payloads;
`src/validators/state.ts` is the event state machine (delta assembly, output items, replacement
characters, terminal classification, ordering anomalies); `src/validators/registry.ts` holds all 68
assertion ids with their level, statement, expected value and optional fix id; and
`src/validators/assert.ts` collects outcomes per scenario.

`AssertionCollector.resolve` throws `unknown assertion id "<id>" used by scenario "<scenario>"` for
anything outside the registry, and `tagHttpStatus` stamps the HTTP status of the exchange onto every
assertion produced from it, so the verdict can answer "did anything answer at all?" from evidence
rather than by pattern-matching a human-readable string (`src/validators/assert.ts:20-24`, `71-87`).

## 6. Scenarios a-e, and why five scenarios cost up to eight requests

| Scenario | Asks | Live traces replayed | Requests |
| --- | --- | --- | --- |
| a `Non-streaming text` | does a plain Responses call return the documented envelope and a text item | `a1-non-stream-text` | 1 |
| b `Streaming text` | does streaming arrive as SSE and assemble across chunk boundaries | `b1-stream-text-full-events` | 1 |
| c `Tool call` | does a forced tool call produce a well-formed `function_call` item | `c1-single-tool-call` | 1 |
| d `Tool round trip` | do both HTTP continuation replay legs work: a **streaming** replay and a plain JSON replay of the full ordered transcript | `d0-first-leg-tool-call`, `d1-streaming-replay`, `d2-nonstream-replay` | 3 |
| e `Error shapes` | is a deliberately invalid request rejected in a parseable way | `e1-bad-request` | 1 |

That is 7 planned requests against a default ceiling of 8, one request of headroom
(`src/security/limits.ts:24-34`). The arithmetic is deliberate: a, b, c and e cost one request each, and
d costs three because it is three genuinely different requests (first leg, streaming replay,
non-streaming replay), not one request inspected three ways. The extended traces are not replayed live
because a healthy endpoint cannot be asked to lose a `call_id` or truncate a stream, so testing those
over the wire would test the mock rather than the endpoint.

Both continuation legs are **stateless** HTTP replay legs: `store: false`, no `previous_response_id`, and the
full ordered transcript — system instructions, the first user turn, the assistant reply, the `function_call`,
the `function_call_output`, and a further user turn — with the real ids the first leg created. The streaming
leg is sent as a `text/event-stream` request, the non-streaming leg as a plain JSON body; each is graded by
`D-HTTP-STATELESS-REPLAY` and must answer 2xx. A leg answered with a non-2xx status fails `D-HTTP-STATUS`
(critical), so a 400 there ends the run at `NOT-READY` and a passing second replay cannot average it away.
Because the HTTP boundary strips any non-null `previous_response_id` and forces `store: false` on every
outgoing request, the three stateful continuation ids (`D-STATEFUL-*`) are reported as `not-applicable`
on this scenario: that shape belongs to WebSocket continuation, not to these HTTP requests. The WebSocket
state matrix those ids document is: the first request of a session does not send `previous_response_id`;
only a later request on the same session sends it, with the incremental items; an id never crosses to
another session; and a custom provider defaults to `supports_websockets: false`. A leg that
could not be linked to a real first leg stays an `unverified` skip, because a status problem in front of it
is not evidence about continuation support.

A budget stop is detected from the reason a scenario was skipped, not from its status, and is reported
as a gap in coverage rather than as a defect (`src/cli.ts:277-281`, `src/scenarios.ts:166`).

## 7. Verdict

`computeVerdict` (`src/verdict.ts:103-212`) derives the level from assertion results alone, never from a
scenario setting it directly. Any failing critical assertion ends the run at `NOT-READY`; failure ids
`A-HTTP-STATUS` and `B-CONTENT-TYPE` decide whether the headline blames the transport or the dialect
(`src/verdict.ts:63-70`). `D-NO-FALSE-GLOBAL-FAILURE` is treated as a self-check: if it fails, the tool
fails closed with "the checker itself reported a self-consistency failure" rather than publishing a
verdict about somebody else's endpoint (`src/verdict.ts:123-128`).

`realCliTested` separates rung 2 from rungs 3 and 4, so a protocol-only run can never print
`CODEX-READY`, and `protocolCeiling` always satisfies `rank(protocolCeiling) <= rank(level)`
(`src/verdict.ts:32-35`, `165`, `189-199`). Scope caveats sit inside `reasons` (`src/verdict.ts:9-11`).

Exit codes are part of the contract (`src/cli.ts:14-15`, `55-57`, `375-390`): `0` met the `--min-level` floor, `1`
reached a verdict below it (including an established critical failure), `2` formed no complete decision because
the run could not start or ran out of budget with nothing critical established, `3` is reserved. `1` outranks `2`,
so an established critical failure is reported as a finding even when the budget then runs out.

## 8. Fix recommendations, redaction, report

`fixesForFailures` maps failed assertion ids to remediation hints from the 18 entries in `src/fixes.ts`,
sorted most-triggered first so two runs of the same failure produce byte-identical reports
(`src/fixes.ts:243-263`). Each hint carries `verified`, `likely` or `unverified` confidence, describes an
observable symptom, and never names a vendor as defective (`src/fixes.ts:6-23`). Every string that can
reach a terminal, a file, a report or a log line passes through the single `Redactor`
(`src/security/redact.ts:1-11`); no other module implements its own scrubbing.

The report envelope (`src/cli.ts:291-315`) carries the schema version, tool version, timestamp, model,
endpoint block, mode, verdict, scenario rows, assertions, fixes, scope text, counters and optional raw
snippets. `src/report/index.ts` dispatches to the terminal, markdown, HTML and JSON renderers; `--out`
writes the non-terminal ones, and a JSON report can be re-rendered because the renderer resolves each
scenario's assertions from the flat list.

## 9. Offline mock and the CLI smoke rung

`src/mock/server.ts` serves a fake Responses endpoint on `127.0.0.1`, so the pipeline can be demonstrated
with no key and no network: `codex-compat check --mock pass` reaches `RESPONSES-COMPATIBLE` cold. It
splits streaming writes, can split inside a CJK character, answers in FIFO order per scenario, and
rejects a request carrying the CLI's own key (`src/mock/server.ts:17-25`, `165-171`).

`src/codex-smoke/index.ts` is the only path to the two upper rungs: `--codex-smoke` probes for a Codex
CLI, refuses to guess flags when it does not expose the expected subcommand shape, and sets
`realCliTested` only when a session actually succeeded (`src/cli.ts:261-264`, `409-433`).

Both entry points that can drive a session — `check --codex-smoke` and the `codex-smoke` command — pass the URL
policy first, before the CLI is probed, so the refusal is a property of the URL rather than of the machine. `--mock`
cannot be combined with either: the fake endpoint is served by the checker's own process and the session is driven
synchronously, so the run would block the server it is talking to. A mock run also never publishes a CLI rung —
`cliVerified` and `cliLevel` are withheld — because a session recorded against the fixture is evidence about the
checker, not about a gateway.

## 10. Comparing two runs: `--baseline`

A report answers "does this endpoint speak the dialect today?". After a gateway upgrade the question is a
different one — "is it worse than the report I archived last month?" — and answering it by eye means
diffing two lists of assertions. `check --baseline <file>` does that diff:
`src/report/baseline.ts` reads an earlier JSON report, matches the two assertion sets by id, and returns
`regressed`, `improved`, `unchanged` or `mixed` together with the per-assertion changes
(`src/report/baseline.ts:124-215`). Every renderer prints the same block, and the JSON report carries it as
a `baseline` object (`src/report/json.ts`).

Three properties are deliberate. It only raises the exit code, never lowers it, and only when the
comparison can carry the claim: the two runs must be at the same rung, both complete, and something must
actually be worse. A `mixed` result is never rounded to "no change", because "two things got better and
one got worse" is not a clean bill of health. And an unusable baseline — missing, not JSON, not one of
this tool's reports, or written by another schema version — stops the run at exit 2 with the reason
instead of comparing nothing (`src/cli.ts`, the `--baseline` branch of `commandCheck`).

Four more rules keep the diff honest about what it is comparing (BUGHUNT B7). A check that passed and is
`skip` now counts as a regression, because a skip means "unverified" everywhere else in this tool and the
endpoint is no longer verified where it was. An id that vanished from the registry counts as neither better
nor worse: the check was dropped, not fixed — including the case that used to read as good news, a failing
id that is simply gone. A mock baseline is never comparable to a live run: the ids match but the endpoint
does not. And an incomparable pair prints no direction word: the per-assertion diff is still listed, but
"regressed" beside "not comparable" is a contradiction the reader resolves the wrong way.
