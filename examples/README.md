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
| `fail-no-tools` | `NOT-READY` | 1 | c | `C-FUNCTION-CALL-ITEM` | [report.md](verdicts/fail-no-tools/report.md), [report.json](verdicts/fail-no-tools/report.json) |

Two modes are archived: a healthy report, and the failure that matters most for Codex — a gateway that
never emits a `function_call` item, so no tool can ever run. The other three mock modes
(`fail-missing-events`, `fail-bad-stream`, `fail-http`) are one command away and CI asserts their exit
codes (`.github/workflows/ci.yml`), but their reports are not checked in: five near-identical pairs cost
about 130 kB of the published tarball for facts this page already states. `npm run examples` rebuilds the
two that are, and removes any directory an older revision left behind.

A scenario is `fail` only when a *critical* assertion inside it failed. A warning-level failure inside a
scenario does not make it fail: it stays on the assertion, and the per-mode rows under scenario d show
which continuation style was the one that did not work (`docs/assertion-policy.md`).

The assertion ids and scenario letters above are copied from the reports themselves; the
per-assertion quotes are in each report's "Assertion detail" section. Where a report suggests
a fix, the first one listed is:

| Mode | First suggested fix |
| --- | --- |
| `fail-no-tools` | `F-CALL-ID-LOST` — `call_id` is dropped, so tool results cannot be linked (`confidence: verified`) |

## How to read them

`pass` is the baseline: the bundled fake endpoint answers all five scenarios correctly, so the
verdict is `RESPONSES-COMPATIBLE` and the exit code is 0. It is the shape of a healthy report —
note that it still carries four warning-level findings (`B-DONE-SENTINEL`,
`C-PROTOCOL-VS-EXECUTION`, `E-ERROR-OBJECT-SHAPE`, `E-ERROR-MESSAGE-PRESENT`) and twelve skipped
assertions. Warnings and skips do not move the verdict; critical failures do.

`fail-no-tools` knocks out the tool protocol while leaving the text paths intact: no `function_call` item
is ever emitted (`C-FUNCTION-CALL-ITEM`), so the round trip has no `call_id` to link and carries
`D-STATELESS-INPUT-ECHO` at warning level. Only scenario c fails, and the suggested fix is
`F-CALL-ID-LOST` — the draft describes the one thing the endpoint would have to start sending.

The three modes that are not archived each knock out a different layer, land on `NOT-READY` and exit 1,
and are one command each:

```bash
npx --no-install tsx src/cli.ts check --mock fail-missing-events --format terminal
npx --no-install tsx src/cli.ts check --mock fail-bad-stream --format terminal
npx --no-install tsx src/cli.ts check --mock fail-http --format terminal
```

- `fail-missing-events` answers with JSON instead of an SSE body, so the streaming layer is gone.
- `fail-bad-stream` returns a Chat-Completions envelope to the basic request and dies without a terminal event.
- `fail-http` never lets the request land at all (HTTP 404 on the first call).

The semantics that ties them together: **any failing critical assertion is enough to drop the
verdict to `NOT-READY`.** The reports say so in their own words — "a critical check decides the
verdict, so this run stops at NOT-READY — the failures above are protocol gaps rather than proof
that every path is broken." A single broken layer is not scored as a partial success, and the
warnings that survive in the `pass` report show the converse: warning-level findings alone never
move a verdict.

These reports exercise the bundled fake server, so they verify that the checker and the fixture
agree — not that any particular endpoint works. Reports carry only redacted material; no API key
appears in any file here.

## Adding a sample

Samples are generated, not written by hand: edit `scripts/make-examples.mjs`, then run
`npm run build && npm run examples`. The generator drives the **built** CLI (`dist/cli.js`) against the bundled
fake endpoint with a pinned port and normalised timestamps — so a file edited by hand here will simply be
overwritten, and a run against a stale `dist/` will quietly stamp the wrong version into the sample. Keep new
samples mock-only: this directory is the offline evidence a visitor can reproduce without a key or a network.
