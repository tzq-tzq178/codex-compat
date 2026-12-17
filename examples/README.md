# Sample reports

These directories hold real `codex-compat check` output, checked in so a visitor can see
what the tool prints without running it.

They are **generated, never hand-edited**. One command rebuilds all of them from the repository root:

```bash
npm run build && npm run examples
```

`scripts/make-examples.mjs` runs the built CLI once per mode against the bundled fake endpoint
(`--mock`), with a **pinned** mock port (`--port 8790`) so every sample quotes the same address.
It then normalises the two fields a real run cannot reproduce on demand: `generatedAt` becomes
`2026-01-01T00:00:00.000Z`, and every measured duration becomes `1ms` — two runs of the same trace
on the same machine report 14ms and 15ms, and a sample that pretended otherwise would fail its own
diff check. Nothing else is rewritten, and the tool itself never invents a time or a latency.

CI runs the same command and then `git diff --exit-code examples/`, so these files are either a
fresh run of the current code or the build fails.

`--out` is a directory; `--out-base report` names the files inside it, and `--format md,json`
emits both in a single run. `--quiet` only trims the terminal summary — the files are still
written. The exit codes below are the real ones, driven by the default
`--min-level RESPONSES-COMPATIBLE` (a verdict below that level exits 1), and nothing here is
evidence about any real server.

## Verdicts

| Mode | Verdict | Exit | Failing scenarios | Critical assertions that failed | Files |
| --- | --- | --- | --- | --- | --- |
| `pass` | `RESPONSES-COMPATIBLE` | 0 | none (a–e all PASS) | none — 0 critical failures | [report.md](verdicts/pass/report.md), [report.json](verdicts/pass/report.json) |
| `fail-missing-events` | `NOT-READY` | 1 | b, c | `B-CONTENT-TYPE`, `B-EMPTY-STREAM`, `C-FUNCTION-CALL-ITEM` | [report.md](verdicts/fail-missing-events/report.md), [report.json](verdicts/fail-missing-events/report.json) |
| `fail-no-tools` | `NOT-READY` | 1 | c | `C-FUNCTION-CALL-ITEM` | [report.md](verdicts/fail-no-tools/report.md), [report.json](verdicts/fail-no-tools/report.json) |
| `fail-bad-stream` | `NOT-READY` | 1 | a, b, c | `A-JSON-ENVELOPE`, `A-OUTPUT-ITEM-TYPE`, `B-TERMINAL-SUCCESS`, `C-FUNCTION-CALL-ITEM` | [report.md](verdicts/fail-bad-stream/report.md), [report.json](verdicts/fail-bad-stream/report.json) |
| `fail-http` | `NOT-READY` | 1 | a, b, c | `A-HTTP-STATUS`, `A-JSON-ENVELOPE`, `A-OUTPUT-ITEM-TYPE`, `B-CONTENT-TYPE`, `B-EMPTY-STREAM`, `C-FUNCTION-CALL-ITEM` | [report.md](verdicts/fail-http/report.md), [report.json](verdicts/fail-http/report.json) |

A scenario is `fail` only when a *critical* assertion inside it failed. A warning-level failure inside a
scenario does not make it fail: it stays on the assertion, and the per-mode rows under scenario d show
which continuation style was the one that did not work (`docs/assertion-policy.md`).

The assertion ids and scenario letters above are copied from the reports themselves; the
per-assertion quotes are in each report's "Assertion detail" section. Where a report suggests
a fix, the first one listed is:

| Mode | First suggested fix |
| --- | --- |
| `fail-missing-events` | `F-SSE-BUFFERED` — the stream is buffered or reassembled before it is forwarded (`confidence: likely`) |
| `fail-no-tools` | `F-CALL-ID-LOST` — `call_id` is dropped, so tool results cannot be linked (`confidence: verified`) |
| `fail-bad-stream` | `F-CHAT-COMPLETIONS-ONLY` — the endpoint speaks Chat Completions, not Responses (`confidence: verified`) |
| `fail-http` | `F-CHAT-COMPLETIONS-ONLY` — the endpoint speaks Chat Completions, not Responses (`confidence: verified`) |

## How to read them

`pass` is the baseline: the bundled fake endpoint answers all five scenarios correctly, so the
verdict is `RESPONSES-COMPATIBLE` and the exit code is 0. It is the shape of a healthy report —
note that it still carries four warning-level findings (`B-DONE-SENTINEL`,
`C-PROTOCOL-VS-EXECUTION`, `E-ERROR-OBJECT-SHAPE`, `E-ERROR-MESSAGE-PRESENT`) and twelve skipped
assertions. Warnings and skips do not move the verdict; critical failures do.

The four `fail-*` modes each knock out a different layer, and all four land on `NOT-READY`:

- **`fail-missing-events`** — the endpoint answers with JSON instead of an SSE body. The
  streaming layer is gone (`B-CONTENT-TYPE`, `B-EMPTY-STREAM`), and because no tool call ever
  arrives, scenario c falls with it. Scenario d only loses a warning-level finding — its stateless
  leg has nothing to link (`D-STATELESS-INPUT-ECHO`) — so it is not reported as a failed scenario.
  Suggested fix: `F-SSE-BUFFERED`.
- **`fail-no-tools`** — the text paths are fine, but no `function_call` item is ever emitted
  (`C-FUNCTION-CALL-ITEM`), so the round trip has no `call_id` to link and carries
  `D-STATELESS-INPUT-ECHO` at warning level. Only scenario c fails. Suggested fix: `F-CALL-ID-LOST`.
- **`fail-bad-stream`** — the endpoint returns a Chat-Completions envelope to the basic
  non-streaming request (`A-JSON-ENVELOPE`, `A-OUTPUT-ITEM-TYPE`), and the stream dies without a
  terminal event (`B-TERMINAL-SUCCESS`). Scenarios a–c fail. Suggested fix:
  `F-CHAT-COMPLETIONS-ONLY`.
- **`fail-http`** — the request itself never lands: HTTP 404 on the non-streaming call
  (`A-HTTP-STATUS`), which drags the JSON envelope, the SSE checks and everything downstream
  with it. Six critical assertions fail. Suggested fix: `F-CHAT-COMPLETIONS-ONLY`.

The semantics that ties them together: **any failing critical assertion is enough to drop the
verdict to `NOT-READY`.** The reports say so in their own words — "a critical check decides the
verdict, so this run stops at NOT-READY — the failures above are protocol gaps rather than proof
that every path is broken." A single broken layer is not scored as a partial success, and the
warnings that survive in the `pass` report show the converse: warning-level findings alone never
move a verdict.

These reports exercise the bundled fake server, so they verify that the checker and the fixture
agree — not that any particular endpoint works. Reports carry only redacted material; no API key
appears in any file here.
