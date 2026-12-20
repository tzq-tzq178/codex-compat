# `src/`

The tool itself. Nothing here is generated and nothing here is scratch work: every module is imported by
`dist/cli.js` or by the test suite. The layering is one-directional — `cli.ts` may import everything below it,
and no lower layer may import the CLI layer (`src/constants.ts:1-3` states that rule for the shared vocabulary).

| File | Responsibility | Edit it when |
| --- | --- | --- |
| `cli.ts` | Argument parsing, the subcommands (`check`, `mock`, `codex-smoke`, `doctor`, `fixes`), file writing, exit codes. | A flag is added, or a command's behaviour changes. |
| `config.ts` | Turns parsed arguments into one validated `Config`: limit clamping, environment-only key resolution, the URL-policy verdict. | A default, a ceiling or a refusal rule changes. |
| `constants.ts` | The shared vocabulary: tool name, report and fixture schema versions, scenario ids, default model, candidate key variables. | A constant changes for every module at once. |
| `runner.ts` | The replay engine: one request per attempt, the request budget, the overall and idle deadlines, redirect handling, SSE capture. | Anything about *how* a request is sent, timed or retried. |
| `scenarios.ts` | The five scenarios: `(fixture trace, captured exchange) -> assertions`, with no id invented inline. | A scenario gains or changes a check — see `docs/adding-a-scenario.md`. |
| `sse.ts` | The incremental SSE parser: chunk vs frame boundaries, multi-line `data:`, CJK-safe text. | The wire parsing rules change. |
| `fixtures.ts` | Fixture loading, with the strict schema-version and hand-crafted guards. | The fixture format changes — see `docs/fixture-format.md`. |
| `fixes.ts` | The remediation library: one entry per failure id, each carrying a confidence and its scope. | A failure gains or loses a recommendation. |
| `verdict.ts` | The four-rung verdict, the scope text shipped in every report, the evidence ceiling that clamps the published level to what the run can justify, and the fail-closed `unregisteredIds` gate. | The ladder, its invariants or the incompleteness rule changes. |
| `types.ts` | The shared type vocabulary (config, captures, assertions, verdict). Type-only, so no import cycle can form. | A shape two modules share changes. |
| `index.ts` | The library entry point that re-exports the public API for embedders. | Something becomes part of that embedder-facing surface. |
| `codex-smoke/index.ts` | The optional real `codex` CLI session, run in a throwaway `CODEX_HOME` that is deleted afterwards. | The Codex CLI invocation or its probe changes. |
| `doctor/index.ts` | `codex-compat doctor`: reads a Codex CLI config and reports what the CLI would do with it — `base_url` (redacted if it carries credentials), the composed request URL, `wire_api`, whether the `env_key` variable is set and non-empty (never its value) — plus the patterns that look working (`/v1` doubled or missing, `/responses` already present, plain `http`, `wire_api` not `responses`). Prints no key value and sends no request. | A config pattern, its wording, or an exit code changes. |
| `doctor/toml.ts` | The small in-tree TOML reader (tables, quoted strings, booleans, numbers, arrays) — no dependency, and anything outside that subset is reported with its line number instead of guessed at. | The reader's accepted subset or its problem reporting changes. |
| `mock/server.ts` | The offline fake endpoint behind `--mock`: loopback-bound, no network, no key. | A mock mode or its response shape changes. |
| `mock/transforms.ts` | The pure fixture transforms that inject each mock failure mode, each scoped to the traces `FAIL_MODE_TARGETS` declares. | A failure mode must inject a different defect, or must touch a different trace. |
| `report/index.ts` | The renderer entry point; the four formats are selected here and never touch the filesystem. | A new output format is added. |
| `report/shared.ts` | Display width (CJK-aware) and the ANSI decision shared by all renderers. | Alignment or colouring comes out wrong. |
| `report/terminal.ts` | The terminal report — the shape most users actually see. | The default output's wording or order changes. |
| `report/markdown.ts` | The markdown report, written to survive being pasted into an issue or committed next to a job log. | The archived samples or their wording change. |
| `report/json.ts` | The stable, diffable JSON envelope. | The report schema changes — bump `REPORT_SCHEMA_VERSION` too. |
| `report/html.ts` | The self-contained HTML report: inline styles, no scripts, no external links, one `file://` open. | The HTML page's content or styling changes. |
| `report/baseline.ts` | Reads a report from an earlier run and turns the pair into a per-assertion diff (`--baseline`). | The comparison or its schema check changes. |
| `security/limits.ts` | The hard guards: request budget, class sizes, response-size ceiling. | A ceiling moves. |
| `security/redact.ts` | The single redaction layer; every string that can be printed goes through `Redactor`. | A new secret-bearing field appears anywhere. |
| `security/url-policy.ts` | Classifies the target (loopback, private network, public) and refuses what it must, from the name as written — it never resolves the host, and every report says so. | The classification or confirmation rules change. |
| `validators/registry.ts` | The assertion registry: every id exactly once, with its level and fix. | An assertion is added, removed or re-levelled. |
| `validators/assert.ts` | The collector that resolves every id against the registry and audits both directions of drift. | Collection or the drift audit changes. |
| `validators/schemas.ts` | Deliberately permissive zod schemas for the envelopes actually inspected. | A gateway field must become required. |
| `validators/state.ts` | The event state machine answering "Responses stream, or merely SSE?" | Event handling or the tool-call accumulator changes. |
| `gui/d03-view.ts` | The D03 view model: a verdict report in, a page-shaped structure out — level quoted not recomputed, absent fields as `未提供`, counters straight from the assertion rows. | The page must show a field differently, or a report field is renamed. |
| `gui/d03/render.ts` | The D03 renderer: pure string → HTML, four questions in a fixed order, source badge, rank-only ceiling comparison, exception banners. | The page's wording, order or markup changes. |
| `gui/d03/main.ts` | The browser entry point: sample selection, the DOM shim (this project has no DOM lib), container fill. | Sample switching or the page's bootstrapping changes. |
| `gui/shared/view-helpers.ts` | Escaping, status words (`通过` / `注意` / `失败` / `跳过 · 不适用` / `跳过 · 未验证`) and the yes/no rendering shared by the GUI pages. | A status needs a different word or glyph. |
| `gui/d01-view.ts` | The D01 view model: the start form in, a page-shaped structure out — mode, endpoint attribution, key *reference* (never a key), limits, scenario list, and the exact argv the execution side will use. | A field is added to the form, or a preview rule changes. |
| `gui/d01/render.ts` | The D01 renderer: the options form, the attribution and consent lines, the previewed argv, and the start button. | The form's wording, grouping or markup changes. |
| `gui/d02-view.ts` | The D02 view model: one run snapshot in, the six lifecycle states and the per-scenario rows out, with missing counters reported as `未提供` rather than zero. | A lifecycle state or a counter's wording changes. |
| `gui/d02/render.ts` | The D02 renderer: state pill, lifecycle timeline, per-scenario counters, failure detail and the recovery options (which never offer "continue" where it cannot work). | The run page's order or markup changes. |
| `gui/r01-view.ts` | The R01 view model: a cross-project snapshot in, five separate dimensions out — a missing dimension reads `未提供` and is never a pass, and staleness past the 24-hour window makes a project non-actionable. | A dimension is added or renamed, or the expiry rule changes. |
| `gui/r01/render.ts` | The R01 renderer: five rows per project (维度 / 状态 / 值 / 依据), a banner that says the snapshot expired and no action is offered, and no summary badge. | The cross-project page's wording or markup changes. |
| `gui/shared/r01.css` | The dimension table and the `未提供` / `已过期` pill colours, kept deliberately plain so the page does not look like a scoring dashboard. | A table or pill style changes. |
| `gui/shared/forms.css` | The form and lifecycle styles the D01/D02 pages need on top of `tokens.css` and `components.css`. | A form or status element is added. |

Sub-directories, each a separate concern: `codex-smoke/` (the optional real-client smoke test), `doctor/` (the
offline config check, `codex-compat doctor`), `mock/` (the
offline endpoint), `report/` (the four renderers), `security/` (limits, redaction, URL policy), `validators/`
(registry, collector, schemas, state machine), `gui/` (the local result pages and their fixture samples — built
into `gui/` at the repository root by `scripts/build-gui.mjs`, and kept out of the npm tarball).

Line numbers in `docs/` point into these files, so a change that inserts or removes lines here has to update the
`src/<file>.ts:<line>` citations in `docs/*.md` with it.
