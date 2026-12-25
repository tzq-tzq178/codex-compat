# The local page

A page you start yourself, on your own machine, that shows what `codex-compat` found — and can start a run for
you. It is part of this repository, not a service: nothing here listens on anything but loopback, nothing leaves
your machine, and it sends no telemetry. Since 0.2.0 the page ships inside the npm tarball (`dist/gui/**`); the
published 0.1.8 does not carry it and has no `gui` command at all.

## Starting it

```bash
# from a checkout
npm run build      # builds dist/ (the CLI), gui/ and dist/gui/server.js (the page's server)
npm run gui        # prints GUI_PORT=<n> and GUI ready: http://127.0.0.1:<n>/

# from the packaged CLI (0.2.0 and later)
npx codex-compat-cli@0.8.0 gui
node dist/cli.js gui        # same thing from a checkout that has been built
```

`npm run gui` runs `scripts/gui-run.mjs`; `codex-compat gui` starts the built server `dist/gui/server.js` and
prints the address it bound. Both bind `127.0.0.1` only and take `--port` (default `4517`; a busy port is replaced
by a free one and the address actually bound is the one printed). There is no configuration file and no daemon:
closing the process closes the page.

Dependencies are the repository's own: Node (the version in `package.json`) and, for `npm run gui` only, the
already-declared `tsx` dev dependency. The packaged route needs nothing beyond Node, because it runs the built
server. No network access is needed for a mock run; a real run makes exactly the requests the CLI would have made,
because it *is* the CLI that made them.

## What it costs

A live run spends real quota. It sends up to `--max-requests` (default 8) real `POST …/responses` calls, plus
whatever the individual checks issue, all to the address you typed. The same real run also sends one minimal
non-streaming text request to `…/v1/chat/completions` and one to `…/v1/messages` (Anthropic Messages), so the result
page can say whether those two protocols answer; the Responses detector stays the only full compatibility grade.
The first screen's model-list lookup sends one request to that address when you leave the address field. Those
calls may bill you, rate-limit you or consume your plan. `--mock`, `doctor` and the offline DEMO send nothing and
cost nothing, and a demo run starts no protocol probe.

## What the page can and cannot touch

The call boundary is the point of the whole thing, so it is worth stating plainly:

- **The argv is built by the view model, never by the request.** The preview shown on the start page and the argv
  the execution side spawns come from the same `buildD01View` call. Nothing a browser sends is turned into a
  command, an option name or a path.
- **The key you type lives in the process, not in a file.** The start form takes the key value; the page hands it
  to the execution side on the same loopback host, which puts it in the child process's environment
  (`CODEX_COMPAT_API_KEY`). It never reaches the command line, a log, a response or a run snapshot — the record
  written beside a run keeps the variable *name*, not the value. The two protocol probes read the same in-memory
  value only to put it in their own request headers; their result records keep no key and no host.
  `codex-compat check` itself still refuses `--api-key` outright; there the value comes from
  `--api-key-env <NAME>`.
- **Loopback only.** The server binds `127.0.0.1`. It is not a shared service and has no authentication, because
  keeping it off every other interface is the boundary instead.
- **Run output stays local.** A run's report lands in `gui-reports/<runId>/`, which `.gitignore` ignores for the
  same reason `reports/` is ignored: a report from a real endpoint is the one artefact that must never be
  published.
- **Stopping is honest.** Stop kills the local process and reports what it knows. It never claims the in-flight
  request was cancelled, because a request already in flight may still land on the endpoint. If the stop arrives
  before the run starts, the run never starts and the page says exactly that.
- **No fabricated state.** Counters come from the report's own rows; a counter the report does not carry reads
  `未提供`, never `0`. A check the tool cannot perform reads `跳过 · 不适用`; a check that ran but left no trace
  reads `跳过 · 未验证`. Those are three different statements and the page keeps them apart.

## Page map

| Page | Path | What it shows |
| --- | --- | --- |
| 检测 (v5 entry) | `/` | One asked question — does this gateway run Codex — with three fields (address, key, model) and one primary button. The first screen names the three protocols side by side: OpenAI Responses (full detector), OpenAI Chat Completions and Anthropic Messages (one minimal text probe each in a real run). The model list is fetched once from the address when it is left, is searchable, and can always be typed by hand if the lookup fails. Offline demo or real endpoint is an explicit choice; real runs need the consent line. Advanced options (env name, mock scenario, limits, scenario selection) stay folded. Above the form, `#setupEntry` names the current saved configuration's state (`待验证` / `验证中` / `通过` / `失败`) and links to the wizard. |
| 接入向导 (setup, 0.8) | `/setup` | One form for address, key and model (`setupBaseUrl`, `setupApiKey`, `setupModel`). Saving writes `setup/config.json` with a mask and a one-way fingerprint of the key (never the key itself) and a new `configId` when URL, key or model changed; leaving the key field empty keeps the saved key. 验证接入 runs `planCodexInit` (the planner the local config-write page uses) + `verifyCodexConfig` (its minimal `POST …/responses`) — and records `kind: "verify"` with `configId`, four checks (`config`, `connect`, `auth`, `model`), a failure stage and a masked key. The state shown belongs to the saved configuration: `待验证` until a matching record exists, `验证中` while it runs, `通过` / `失败` after, and a late response for an older configuration never moves the current view. The page is also where a saved key is replaced (never echoed; the saved key is shown only as `sk-••••••••01`). |
| 我的 API (v5 entry) | `/my-api` | An honest empty state: a local page keeps no saved API list and has no account, so nothing is shown instead of a placeholder list. Run history lives on its own page (`/history`), not here. |
| 消息 (v5 entry) | `/messages` | An honest empty state for the same reason: no account, no server, no notifications. |
| 结果 (v5 result) | `/report/<runId>` | The v5 result page built from one result model: the conclusion in human words (proto pass / proto fail / limited / account blocked / operational), the three protocol rows (each with its own status, HTTP status, duration and model; a run that did not probe Chat/Messages reads `未执行`, never a fake pass), three answered questions (can it work / what is the problem / what to use), one next step, the folded evidence (steps, counts, tested/not-tested lists, assertions) and the diagnostic report in Chinese and English with preview-then-confirm copy. The Codex config snippet appears only when the protocol conclusion allows it and the snapshot is still current; when it does, a link opens the write-preview page for `/init/<runId>`. |
| 运行历史 | `/history` | Finished runs and setup verifications on this machine, newest first, read from the same records the /runs page shows. Each row quotes the result model's headline (verifications show their check list and a 接入验证 tag), compares with the previous run of the same masked endpoint and model using the CLI's baseline rules (direction and per-assertion changes), offers a one-click mock rerun and, for a real run, a link back to the detect form with the model pre-filled — address and key are never carried back. A record that lacks `configId` or its check list still shows what it has and marks the missing items `未知` (`data-missing`). Two export links sit under the list: `/history/export.json` and `/history/export.md` (`codex-compat-history-report/1`, masks only). |
| Codex 配置 init | `/init/<runId>` | Preview of the change to `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`): a line diff of the managed keys only — `model`, `model_provider`, `[model_providers.codex-compat]` — with every unrelated key and table carried through. Writes only after the operator clicks apply, backs the old file up as `.bak-<stamp>`, and is a no-op when the file already matches. The preview carries a signed plan token with the semantic fingerprint of the shown plan; apply rebuilds the plan from current state and refuses with 409 `STALE_PLAN` (no write, no backup, no temp file) when the confirmed plan and the current one differ — a missing, tampered, foreign-route or expired token is refused too. Afterwards the page offers one consent-gated minimal `POST …/responses` against the written file (key from the form for that request or from the `env_key` variable; never stored). |
| D01 — start (legacy) | `/d01` (legacy query routes kept) | The previous start surface: detection mode, attribution, address/key/model, hard limits, scenario list, and the exact argv. |
| D02 — run (legacy) | `/run/<runId>` | The run's lifecycle state in words, a timeline, per-scenario counters, failure detail, and recovery options (the v5 run page shows the same facts in the new shell, plus the two protocol probe rows while a real run is in flight). |
| D03 — result (legacy sample view) | `/d03` | The archived sample page: the conclusion the report itself reached (usable / operational / unusable / not measured), what it rests on, what it cannot prove, the four counts, the untested list, the failures, and the Codex config panel. `/d03` opens the committed samples without running anything. See [gui-d03-field-map.md](gui-d03-field-map.md). |
| R01 — workspace | `/runs` | The workspace the frozen matrix asks for: every run record on disk (`gui-reports/<runId>/run.json`, written by the execution side on each transition), with its state, mode, start time, exit code and a way back in. A record past its 24-hour window is kept for the archive and offers no reconnect; a record that cannot be parsed is counted and reported, never hidden; the page starts nothing and re-runs nothing. |
| R01 — projects | `/projects` | The cross-project view: one panel per project, five dimensions printed separately (processing, privacy, verification, documentation, export) with the basis for each value. It reads `gui-reports/projects.json` — written by `npm run snapshot:projects` — and never collects on demand; a dimension the snapshot did not measure reads `未提供`, and a snapshot older than 24 hours is marked expired and offers no action. |
| R04 — editor | `/r04` | The document and evidence surface: the steps of a `steps.json`, each with its evidence reference, its verification state and its location, plus the file's own quality block, the shared-frame call-outs and the legacy-field note. `?sample=` picks the sample the page opens. Edits (`POST /api/r04/op`: add, edit, delete, move, undo, redo, rebind) go through one commit path — onto the undo stack, the quality result expired, and a rebound step's verification set back to `pending`. Steps a later stage owns (merge, split, gap-filling) are named, not offered. |
| R02 — import and confirm | `/r02` | The import, preview and confirmation surface: the three privacy layers (framed preview / sent copy / outbound scope) printed separately, a framed original labelled `加框预览（原图未打码）` and never as a redacted image, `无法核实` where the real sent copy cannot be shown, and a confirm control whose own label carries the outbound meaning. Editing the preview invalidates the earlier confirmation instead of leaving it standing. |
| R06 — export and privacy | `/r06` | The export confirmation panel the frozen matrix keeps (with the requirement for a standalone top-level page cut): the four formats each with the evidence behind their availability — and `未在本版复核` wherever this round did not re-run one — the archived artifacts kept apart as pre-fix baselines, the recovery facts (F-02 rollback, F-03 pre-redaction, R-01 redaction survival, PDF pagination, preview race) each naming the audit test that establishes them, and the privacy facts showing where the confirmation is bound and where the real-endpoint claim stays `未提供`. It repeats the two rules it cannot bend: the file is what gets checked, and the report-export and privacy-export vocabularies are never merged. R05 and D05 are listed as not delivered instead of implied. |
| D04 — history | `/d04`, `/d04?run=<runId>` | The degraded history the frozen matrix asks for, and nothing beyond it: the reports on disk (`gui-reports/<runId>/codex-compat-report.json`, plus a report directory whose run record is gone), each row carrying the snapshot configuration written beside the run and the report's already-redacted endpoint view. A record whose report file is missing, or that is past its 24-hour window, keeps its row and loses its action. The snapshot and the current inputs are printed in separate panels and opening a report writes nothing back. No search box, tags, bulk actions or filtering: the page names what it does not deliver instead of implying it. |
| R03 — processing and recovery | `/r03` | The processing surface over *the same* task state: the stage word, the progress as far as it is actually known, the stage that actually failed with its reason, and only the recovery options this build can carry out. It prints the same content fingerprint R02 confirms, so a reader can see the two pages are one task. Preview, edit, cancel and confirm all keep the model-call counter at zero. |

## What it deliberately does not do

- It does not reimplement the checks. Anything about compatibility is the CLI's answer, quoted. The Chat and
  Messages protocol probes each send one minimal text request and say only whether that protocol answers; they
  never run a tool loop, never stream and never grade a result.
- It does not show a progress ring, a percentage or an estimate it cannot derive. A pending run reads as pending.
- It does not offer "continue" where resuming is not supported, and does not present an expired or evicted run as
  something you can still act on.
- It does not claim a connection succeeded where only an address was readable: a persisted record keeps the
  address in a readable form on purpose, and a private host is masked by the same scheme the CLI reports use.
- It does not become a second product: the rec2sop side stays its own interface, and the cross-project view is a
  degraded, separated one rather than a merged one.

## Conventions

- The page is built, not served from source at view time: `src/gui/**` is compiled and inlined into `gui/` by
  `scripts/build-gui.mjs`, including the default sample's body so the page still reads without JavaScript.
  `scripts/build-gui-server.mjs` bundles the server the `gui` command spawns into `dist/gui/server.js`.
- Markup and wording live in `src/gui/*/render.ts`; the view models (`src/gui/d0*-view.ts`) decide *what* the page
  may say, and are unit-tested without a browser.
- The execution side (`scripts/gui-run.mjs`) is covered by `tests/gui-run.test.ts`, which starts a real server on
  loopback and drives it end to end. `check:gui-acceptance` (`scripts/gui-acceptance-probe.mjs`) drives the
  packaged page through a real browser instead of a DOM stub.
