# How codex-compat works

`@bob/codex-compat` 1.0 exists to answer one question: can this LLM endpoint actually run Codex? It
answers it by replaying hand-crafted, Codex-style Responses API traces against an endpoint and grading
what comes back on a four-rung ladder:

```
NOT-READY  ->  RESPONSES-COMPATIBLE  ->  CODEX-SMOKE-TESTED  ->  CODEX-READY
```

It is a third-party diagnostic tool, not an OpenAI product. It does not use the OpenAI SDK: the
platform `fetch` is used on purpose, because "the OpenAI SDK hides exactly the protocol details this
tool exists to measure" (`src/runner.ts:16`). The default budget is 8 requests per run and 30 s per
request (`src/security/limits.ts:34-35`).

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
| Verdict | `src/verdict.ts` | the ladder, its reasons, the protocol ceiling |
| Fix recommendations | `src/fixes.ts` | remediation hints with a confidence level each |
| Redaction | `src/security/redact.ts` | the single masking layer |
| Report | `src/report/index.ts` plus the four renderers | terminal, markdown, HTML, JSON |
| Offline mock | `src/mock/server.ts` | bundled fake endpoint for keyless, offline runs |
| CLI smoke test | `src/codex-smoke/index.ts` | optional real Codex CLI session |

## 1. CLI arguments to configuration

`check` (the default command), `mock`, `codex-smoke` and `fixes` are the four subcommands
(`src/cli.ts:606-686`). Running with no arguments at all is the zero-config demo: it is rewritten to
`check --mock pass` (`src/cli.ts:691`).

Before the argument parser runs, `assertNoPlaintextKey` scans argv (`src/cli.ts:689`, guard in
`src/config.ts:59-78`). It refuses two things: any flag in `FORBIDDEN_KEY_FLAGS`
(`src/config.ts:43-52`) and a bare positional argument that starts with `sk-`, `sk-ant-` or `Bearer`.
The refusal message tells the operator to put the key in the environment instead. See
[security.md](security.md) for the full list and the reasoning.

`check` options (`src/cli.ts:619-652`):

| Flag | Effect |
| --- | --- |
| `--base-url <url>` | Responses API base URL; the `/responses` path is appended when missing |
| `--model <name>` | model to request (default `gpt-5-codex`, `src/constants.ts:16`) |
| `--mock <scenario>` | run against the bundled fake endpoint instead of a network target |
| `--format <formats>` | `terminal`, `md`, `html`, `json`; repeatable or comma-separated (default `terminal`) |
| `--out <dir>` | write the non-terminal formats into this directory |
| `--out-base <name>` | base file name for written reports |
| `--fixtures <dir>` | directory holding the fixture files |
| `--only <scenario>` | run a single scenario: `a`, `b`, `c`, `d` or `e` |
| `--api-key-env <name>` | environment variable holding the key |
| `--max-requests <n>` | hard ceiling on requests this run may send |
| `--timeout <ms>` | per-request timeout |
| `--max-response-bytes <n>` | reject responses larger than this |
| `--include-raw-snippets` | attach redacted request and response snippets |
| `--allow-private`, `--allow-remote` | confirm a private-network or public target |
| `--min-level <level>` | exit 1 when the verdict is below this level (default `RESPONSES-COMPATIBLE`) |
| `--codex-smoke` | also drive one real Codex CLI session and fold it into the verdict |
| `--dry-run` | print what would be sent, then stop |
| `--verbose`, `--quiet` | print every assertion, or one summary line |

`buildConfig` (`src/config.ts:165-232`) turns those into a `Config`, clamps the numeric limits with a
warning, resolves the key from the environment only, and asks the URL policy to classify the target.
If no target and no mock mode was given, it refuses to run
(`src/config.ts:194-198`). `--dry-run` prints the planned request count per scenario, the budget and
the timeout, and sends nothing (`src/cli.ts:435-465`).

## 2. Fixture traces

Fixtures are hand-crafted transcripts, not recordings: `fixtures/scenario-a.json` .. `scenario-e.json`,
listed in `fixtures/manifest.json`. Each file declares `fixture-version`, its `scenario`,
`hand-crafted: true`, `recorded: false`, a `note` and a `traces[]` array; each trace carries a
`request-body`, headers, and either a `response-body` (non-streaming) or an `sse-body` (streaming).

`FixtureStore` locates the directory, parses each file and validates it strictly
(`src/fixtures.ts:29-77`, `122-155`). A fixture whose declared `fixture-version` does not match
`FIXTURE_SCHEMA_VERSION` is refused rather than interpreted, "because a stale transcript produces a
confidently wrong verdict" (`src/fixtures.ts:11-14`). `integrityReport()` adds the namespace rules
described in [adding-a-scenario.md](adding-a-scenario.md).

A scenario replays only the traces it names in `SCENARIO_DEFINITIONS[].liveTraces`
(`src/scenarios.ts:90-121`). The remaining traces in a fixture file (empty answer, minimal-event
stream, two calls in one response, unknown model) are extended shapes used by the unit tests and the
mock, because a healthy endpoint cannot be asked to produce them on command.

## 3. Replay engine

`Runner.post` (`src/runner.ts:74-79`) reserves one slot from the shared `RequestBudget` before sending;
exhaustion throws a `RunnerError` of kind `budget` rather than sending anyway. Per request the engine:

- sends the fixture body with the scenario headers through platform `fetch` with `redirect: 'manual'`
  (`src/runner.ts:109-115`);
- arms an `AbortController` timer for `timeoutMs` and counts timeouts separately (`src/runner.ts:105-129`);
- follows at most `maxRedirects` (3) redirects itself, and on an origin change deletes
  `authorization`, `api-key`, `x-api-key`, `cookie` and `proxy-authorization` before continuing, then
  drains the redirect body so the socket is not left half-read (`src/runner.ts:133-161`);
- reads the body incrementally and aborts with kind `too-large` as soon as the byte cap is crossed
  (`src/runner.ts:204-234`, `174-180`);
- returns an `HttpCapture` whose URL, JSON body and frames have already passed through the redactor,
  and whose response headers are limited to the `SAFE_RESPONSE_HEADERS` allow-list
  (`src/runner.ts:45-58`, `164-197`);
- keeps a request or response snippet only when `includeRawSnippets` was set, truncated on a character
  boundary to `maxSnippetBytes` (`src/runner.ts:96-98`, `182-184`, `245-248`).

Retries: `Limits` declares `maxRetries` and `scenarioTimeoutMs`, but in this build the runner reads
only `maxRedirects`, `timeoutMs` and `maxResponseBytes` (`src/runner.ts:104`, `106`, `222`). There is
no blind retry loop; a transport failure is reported as evidence (not verified beyond that: no code
path in `src/` reads `maxRetries`).

## 4. SSE parser

`SseParser` (`src/sse.ts:18-212`) is incremental, and its header names the three rules naive
implementations get wrong: a chunk boundary is not a frame boundary, a chunk boundary is not a
character boundary, and `data:` may appear several times in one frame.

- `push(chunk)` decodes with `TextDecoder({ stream: true })` so a multi-byte character split across two
  network reads is reassembled instead of turning into U+FFFD (`src/sse.ts:19`, `28-31`).
- CRLF is normalised, frames end on a blank line, and a frame's data is its `data:` lines joined with
  `\n` (`src/sse.ts:85-141`).
- `end()` flushes the decoder and emits a legal trailing frame without its blank-line terminator, and
  records truncation when characters are left inside an unterminated frame (`src/sse.ts:38-59`).
- Comment frames (`:heartbeat`) produce no event but are counted; unknown field names are ignored;
  frames with data but no `event:` field, or with non-JSON data, are recorded as parse issues rather
  than thrown (`src/sse.ts:114-141`, `191-208`).
- `parseIssues` and `collected` are the parser's public output, which is what makes the streaming
  warnings in [assertion-policy.md](assertion-policy.md) evidence-based.

The runner replays the recorded chunk boundaries through this parser on the streaming path
(`src/runner.ts:186-193`), so the streaming code under test is exercised exactly as it would be against
a live stream.

## 5. Validators

- `src/validators/schemas.ts` parses the non-streaming envelope and the stream event payloads.
- `src/validators/state.ts` is the event state machine: it assembles deltas, tracks output items,
  counts replacement characters, classifies the terminal event and reports ordering anomalies.
- `src/validators/registry.ts` holds all 54 assertion ids with their level, statement, expected value
  and optional fix id. Scenarios refer to these ids and never invent one inline.
- `src/validators/assert.ts` collects outcomes per scenario. `resolve()` throws
  `unknown assertion id "<id>" used by scenario "<scenario>"` for anything not in the registry
  (`src/validators/assert.ts:13-17`), and `tagHttpStatus` stamps the HTTP status of the exchange onto
  every assertion produced from it so the verdict can answer "did anything answer at all?" from
  evidence rather than by pattern-matching a human-readable string (`src/validators/assert.ts:64-80`).

Every assertion carries an id, a level, a status, the scenario, a name, the expected value, the actual
value, an evidence summary and optionally a fix id (`src/validators/assert.ts:19-31`).

## 6. Scenarios a-e, and why five scenarios cost up to eight requests

| Scenario | Asks | Live traces replayed | Requests |
| --- | --- | --- | --- |
| a `Non-streaming text` | does a plain Responses call return the documented envelope and a text item | `a1-non-stream-text` | 1 |
| b `Streaming text` | does streaming arrive as SSE and assemble correctly across chunk boundaries | `b1-stream-text-full-events` | 1 |
| c `Tool call` | does a forced tool call produce a well-formed `function_call` item | `c1-single-tool-call` | 1 |
| d `Tool round trip` | do both continuation styles work: `previous_response_id` and a stateless replay | `d0-first-leg-tool-call`, `d1-stateful-continuation`, `d2-stateless-continuation` | 3 |
| e `Error shapes` | is a deliberately invalid request rejected in a parseable way | `e1-bad-request` | 1 |

That is 7 planned requests; the default ceiling is 8, one request of headroom
(`src/security/limits.ts:24-34`). The arithmetic is deliberate: a, b, c and e cost exactly one request
each, and d costs three because it is three genuinely different requests (first leg, stateful
continuation, stateless continuation), not one request inspected three ways. The extended traces are
not replayed live because a healthy endpoint cannot be asked to lose a `call_id` or truncate a stream,
so testing those over the wire would test the mock rather than the endpoint.

A budget stop is detected from the reason a scenario was skipped, not from its status, and is reported
as a gap in coverage rather than as a defect (`src/cli.ts:277-281`, `src/scenarios.ts:166`).

## 7. Verdict

`computeVerdict` (`src/verdict.ts:103-212`) derives the level from assertion results alone, never from a
scenario setting it directly. Any failing critical assertion ends the run at `NOT-READY`; failure ids
`A-HTTP-STATUS` and `B-CONTENT-TYPE` decide whether the headline blames the transport or the dialect
(`src/verdict.ts:63-70`). `D-NO-FALSE-GLOBAL-FAILURE` is treated as a self-check: if it fails, the tool
fails closed with "the checker itself reported a self-consistency failure" rather than publishing a
verdict about somebody else's endpoint (`src/verdict.ts:123-128`).

`realCliTested` is what separates rung 2 from rungs 3 and 4, so a protocol-only run can never print
`CODEX-READY` (`src/verdict.ts:32-35`, `165`). `protocolCeiling` is reported separately and always
satisfies `rank(protocolCeiling) <= rank(level)` (`src/verdict.ts:189-199`). The scope caveats are put
inside `reasons` so a summary that quotes only the verdict cannot drop them (`src/verdict.ts:9-11`).

Exit codes are part of the contract (`src/cli.ts:14-15`, `55-57`): `0` met the `--min-level` floor, `1`
completed below it, `2` could not run or ran out of budget, `3` is reserved.

## 8. Fix recommendations, redaction, report

`fixesForFailures` maps failed assertion ids to remediation hints from the 18 entries in
`src/fixes.ts`, sorted most-triggered first so two runs of the same failure produce byte-identical
reports (`src/fixes.ts:243-263`). Each hint carries `verified`, `likely` or `unverified` confidence,
describes an observable symptom, and never names a vendor as defective (`src/fixes.ts:6-23`).

Every string that can reach a terminal, a file, a report or a log line passes through the single
`Redactor` (`src/security/redact.ts:1-11`); no other module implements its own scrubbing.

The report envelope (`src/cli.ts:291-315`) carries the schema version, tool version, timestamp, model,
endpoint block, mode, verdict, scenario rows, all assertions, suggested fixes, scope text, counters and
optional raw snippets. `src/report/index.ts` dispatches to the terminal, markdown, HTML and JSON
renderers; `--out <dir>` writes the non-terminal ones, and the JSON file can be re-read and re-rendered
because the renderer resolves each scenario's assertions from the flat list when the summary rows no
longer carry them.

## 9. Offline mock and the CLI smoke rung

`src/mock/server.ts` serves a fake Responses endpoint on `127.0.0.1` so the whole pipeline can be
demonstrated with no key and no network: `codex-compat check --mock pass` reaches
`RESPONSES-COMPATIBLE` from a cold start. It splits streaming writes and can split inside a CJK
character, so a client that is not streaming-safe fails `B-MULTI-BYTE-UTF8`. It answers in FIFO order
per scenario, and it rejects a request that carries the CLI's own key
(`src/mock/server.ts:17-25`, `165-171`).

`src/codex-smoke/index.ts` is the only path to the two upper rungs. `--codex-smoke` probes for a Codex
CLI, refuses to guess flags when the installed CLI does not expose the expected subcommand shape, and,
when it does run a session, reports it as `scope.cliSmoke` and sets `realCliTested` only if the session
actually succeeded (`src/cli.ts:261-264`, `409-433`).
