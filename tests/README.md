# `tests/`

The vitest suite: 70 files, run by `npm test`, gated together with lint, typecheck, coverage and the build by
`npm run verify`. Files are grouped by the kind of claim they pin, not by the module they happen to import.

| File | What it pins |
| --- | --- |
| `pipeline.test.ts` | The whole pipeline in one process: scenarios -> assertions -> verdict -> the four renderers, driven by the in-process fake endpoint. |
| `demo.test.ts` | The zero-config path — `codex-compat` with no arguments — because that is the first command in the README and the first thing a visitor runs. |
| `entry.test.ts` | The bin's entry-point guard as npx starts it: a symlink (POSIX) or a junction (Windows), where `argv[1]` is the link path while Node resolves the module through it — the `0.1.0` defect that made a packaged install print nothing. |
| `verdict.test.ts` | The ladder itself: any failing critical assertion ends at `NOT-READY`, warnings never move a verdict, skips never fail, and exit 1 outranks exit 2. |
| `registry.test.ts` | The registry as data: no scenario emits an undeclared id, and no declared id has become unreachable. |
| `validators.test.ts` | The envelope parsing and the event state machine: what counts as a Responses stream, what is merely SSE, and how a tool call is accumulated. |
| `sse.test.ts` | The parser's three hard cases: chunk boundaries are not frame boundaries, multi-line `data:` blocks, and byte offsets inside CJK text. |
| `security.test.ts` | Key and URL handling: refused plaintext-key arguments, URL classification, and the planted secret shapes (`sk-`, `AKIA`, `ghp_`, PEM) that must never reach a report. |
| `redaction.test.ts` | Regression for the redaction bypass (review work order T2): text built *from* captures — transport errors above all — is redacted too. |
| `redirect.test.ts` | Regression for the redirect surface (T13): the URL policy is re-evaluated on every hop, and `Authorization` is dropped when the origin changes. |
| `timeout.test.ts` | Regression for the deadline defect (T1): the overall timer and the idle timer are separate, exercised against a real stalling socket. |
| `mock-bind.test.ts` | Where the fake endpoint listens: the resolved bind address is reported, and a non-loopback bind is warned about even when it answers. |
| `codex-probe.test.ts` | `codex-smoke --detect` (by exit status, never by matching shell text) and one real session in a throwaway `CODEX_HOME`, including the `--keep-logs` path. |
| `codex-smoke.test.ts` | The endpoint URL the smoke writes for the CLI: the trailing `/responses` is stripped, because the CLI appends that path itself — the `0.1.2` defect a real session exposed. Driven through a stub CLI on `PATH`, so no real `codex` is needed. |
| `codex-smoke-url-policy.test.ts` | The URL gate in front of `codex-smoke` (0.1.6, four-way audit 6.3): a public endpoint and a private-network endpoint are refused with exit 2 unless the operator opts in, the gate is reached before the CLI is looked for, loopback still needs no flag, and `--mock` + `--codex-smoke` is refused. Spawns the real entry point, so the exit code a shell would see is part of the pin. |
| `baseline.test.ts` | The `--baseline` comparison: reading an earlier report, the per-assertion diff, the direction word, and refusing a report of the wrong shape. |
| `release.test.ts` | The publishing gates, tested by exit code: a planted placeholder makes `scripts/check-placeholders.mjs` exit non-zero, and the pack gate reports the files it expects. |
| `docs.test.ts` | The facts `docs/assertion-policy.md` restates: which ids are `critical`, which are `warning`, and each fix's confidence and scope — so the page cannot silently drift from the code. |
| `item-contract-repair.test.ts` | The 0.2.1 repair regressions (55 cases): `C-FUNCTION-CALL-ITEM` closes only on a `done` item carrying `status: "completed"` plus `id`/`name`/`call_id`/parseable `arguments`; `B-OUTPUT-ITEM-DONE` rejects done-only ghosts, duplicate `added`, unknown items, repeated `done`, out-of-order lifecycle events, two ids sharing one `output_index`, one id changing `output_index`, and an item `type` that is unknown or changes between `added` and `done`. |
| `gui-d03-view.test.ts` | The D03 view model over the committed samples: the level is quoted rather than recomputed, counters come from the assertion rows (58/4/0/15 for the bundled pass sample), "not applicable" and "not verified" stay separate, and an absent field stays missing instead of becoming a zero. |
| `gui-d03-render.test.ts` | What a reader actually sees: the four questions in order, a mock run carrying the simulated badge and a real report never carrying it, the rank-only ceiling note, and three exception states that keep every answer at `未提供`. |
| `gui-page.test.ts` | The built page against its sources: every embedded sample still matches the sha256 in `gui/d03/manifest.json`, the body is baked in so a reader without JavaScript sees a page, the page makes no network request, and neither page nor manifest carries an absolute path from the building machine. |
| `gui-d01-view.test.ts` | The start page's model: the previewed argv is the argv the execution side runs, a real endpoint needs an explicit confirmation flag, an unclassifiable endpoint is shown as unconfirmed rather than blocked, a literal key is refused and never reaches the argv, and a limit outside its range blocks the start. |
| `gui-d02-view.test.ts` | The run page's model: the six lifecycle states in words, a missing counter reads `未提供` (never a fabricated zero), an unselected scenario is not a failure, and the recovery list never offers "continue" where the capability does not exist. |
| `gui-r01-render.test.ts` | What the cross-project page prints: the five rows with `未提供` where a dimension was not measured, the expired banner that offers no action, an empty snapshot that draws no table, and a snapshot value escaped instead of reaching the markup. |
| `gui-r01-view.test.ts` | The cross-project view: the five dimensions stay separate and in order, a missing one reads `未提供` and never a pass, an unknown key is labelled rather than crashing, a snapshot past the window is not actionable, and an empty snapshot shows no placeholder projects. |
| `gui-runs-history.test.ts` | The workspace list and the reconnect path, against records on disk: a fresh record is listed with a way back in, a record past its window is marked expired and offers none, an unparsable record is reported rather than hidden, a record with no live process cannot be polled or stopped, and the report it points at still opens. |
| `gui-r04-view.test.ts` | The editor's document model: add, edit, delete, move, undo and redo with the cursor and the stale flag recomputed, a rebound step whose quality result expired and whose verification went back to `pending`, a frame the file does not carry rebound to nothing, the 1–500 bounds refused at the edge, and the deferred operations named rather than silently absent. |
| `gui-r04-render.test.ts` | What the editor prints: the document's own quality block, mock-run markers carried through, three unusual evidence kinds shown as unusual rather than as base fields, the shared-frame call-out, the legacy-field note, and the file-mode hint when no execution side is attached. |
| `gui-r02r03-view.test.ts` | The import-and-confirm model: the three privacy layers stay separate, a framing preview is never called redacted, `无法核实` is written where the sent copy cannot be shown, the confirm label carries the outbound meaning, an edit or a regeneration invalidates the old confirmation, and the preview/edit/cancel paths keep model calls at zero. R03 reads the same task id and fingerprint as R02. |
| `gui-r02r03-render.test.ts` | What those two pages print: the layers and the framing label, the outbound meaning on the confirm control (disabled while a blocker stands), the failing stage with only workable recoveries, the shared fingerprint, and no banned redaction promise anywhere in the markup. |
| `gui-d04-view.test.ts` | The degraded history's model: the snapshot configuration stays apart from the current inputs and the build writes nothing back, a simulated run keeps its badge, the two ceilings stay levels, a missing report file and an expired record both lose their action, and a report that outlived its record is explained rather than hidden. |
| `gui-d04-render.test.ts` | What the history page prints: no search box, tag control or bulk action anywhere in the markup, the badge on a simulated row, a missing report shown as missing with no open link, an expired row dimmed with none, and the detail pane carrying both panels plus the recheck link that goes through D01. |
| `gui-r06-view.test.ts` | The export panel's model: a format nobody measured reads `未在本版复核` instead of available, a baseline artifact never borrows this round's label, an absent size or hash stays `未提供`, an unestablished recovery or privacy fact stays `未提供`, and the not-delivered list is carried through so the page cannot stay silent about it. |
| `gui-r06-render.test.ts` | What the export panel prints: each format with its basis, the file-not-the-page and no-merge sentences, baseline artifacts labelled pre-fix, an unestablished fact as `未提供`, the not-delivered section, no input control anywhere, and a hostile basis string escaped instead of reaching the markup. |
| `gui-run.test.ts` | The execution side against a real server on loopback: D01 renders, a start before the preview is refused, a mock run reaches its terminal state and its report is absorbed into the snapshot, stopping never claims the in-flight request was cancelled, and an unknown run is a 404. |
| `doctor.test.ts` | The offline command: where the config path comes from (`--config`, then `$CODEX_HOME`, then the default), the small TOML reader (a `#` inside a string survives, three malformed lines are reported with their numbers), the seven fixture classes under `tests/fixtures/doctor/` and the finding each one produces, exit codes 0/1/2, and a sentinel key value that must never appear in the report, the printed text or the JSON. |

Conventions every new test follows:

- No external network and no API key. The fake endpoint runs in-process (`src/mock/server.ts`), and the only
  sockets are loopback ones the suite opens itself.
- Windows and Linux both have to pass; nothing may depend on a shell's wording, a locale's error message or an
  absolute path.
- A new assertion id needs a `CHECK_REGISTRY` entry (`src/validators/registry.ts`) and a test that would fail if
  the id stopped being emitted.
- `!` non-null assertions are lint-banned (`?? ''` or an explicit throw instead), and assertions use the
  two-argument form `expect(actual, message)` so a failure explains itself.
