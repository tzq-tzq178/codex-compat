# 0.8 acceptance record — one setup wizard, configuration-bound results, honest history

Status: **implementation complete for the 0.8 work order, local delivery only**. No
version bump, tag, publish or Release was made for this record (`package.json` stays
`0.7.1`; 0.7.1 is the released version). Everything below was executed on 2026-12-25
on this repository, and is reproducible from the commands quoted in each section.
The baseline is `0b74955fdf6901367b4d4ef6f25dba3b5bbe2676` (v0.7.1).

The 0.8 work order starts from the 0.7.1 result page and adds the one path a new user
was missing: a single place to enter the address, the API key and the model, a button
that reuses `init`'s own planner and verification, and a result that belongs to that
configuration — not to whichever result happens to be on disk.

## Frozen acceptance table

Status symbols: 🟢 Green = executed with passing evidence; 🔴 Red = executed and
failing; ⬜ Pending; 🟡 Blocked; `未验证` = no execution evidence in this round.

| ID | Item | Pass criterion | State | Evidence |
|---|---|---|---|---|
| S1 | One setup entry for URL, key and model | the first screen (`/`) and the result page both lead to `/setup`; the wizard's single form holds `setupBaseUrl`, `setupApiKey` and `setupModel`; a saved configuration opens the wizard pre-filled | 🟢 | `tests/gui-setup-server.test.ts` (`opens from the result page and holds the three fields in one form`); `src/gui/v5/render-setup.ts`; `src/gui/v5/render.ts` (`#setupLink`, `#setupEntryLink`) |
| S2 | Model name is always typeable | the list loads when asked, an empty or failed list is explained where the list lives, and a typed model still verifies | 🟢 | `tests/gui-setup-server.test.ts` (`model list: loads when available, explains when not, and a typed model still verifies`) |
| S3 | Saved key is masked, never stored | the page shows `sk-••••••••01`-style masks only; `setup/config.json` carries `keyMask` + a 16-hex fingerprint and no key; the key is held in memory for the run only; no file under the report root contains the key | 🟢 | `tests/gui-setup-server.test.ts` (the `filesContaining(ROOT, key) === []` assertions in the verify / invalid-key / edit tests) |
| S4 | Saving a change returns the configuration to 待验证 | editing URL, key or model produces a new `configId`, the page reads 待验证, and the previous result stays in `/history` | 🟢 | `tests/gui-setup-server.test.ts` (`editing URL, key or model sends the current configuration back to 待验证 while the result stays in history`) |
| S5 | The wizard reuses `init` | a wizard verification runs `planCodexInit` (the planner the local config-write page uses) + `verifyCodexConfig`'s minimal `POST /responses`, the same check order and failure stage as a direct `verifyCodexConfig` call, and the record stores the outcome kind | 🟢 | `tests/gui-setup-server.test.ts` (`verifies through init's planner and verifyCodexConfig, and stores no key on disk`; `the wizard and init verifyCodexConfig agree on the same configuration: same verifyKind, checks and failure stage`); `src/gui/v5/setup.ts` (`checksFromVerify`) |
| S6 | Failure prompt follows execution evidence | an unreachable URL fails at 连通, an invalid key at 认证, a rejected model at 模型; the wizard page and the result page name that stage and offer a retry with the current configuration | 🟢 | `tests/gui-setup-server.test.ts` (`unreachable URL…`, `invalid key…`, `rejected model…`) |
| S7 | A retry uses the submitted configuration | fixing a field and pressing 带当前配置重试 writes a new record under the corrected configuration; the earlier failure stays in history | 🟢 | `tests/gui-setup-server.test.ts` (same three tests; each retries in the same form and checks the new state / config id) |
| S8 | A result belongs to the configuration it was started for | current state is derived from records whose `configId` equals the current one; a late response for an old configuration never moves the current view — both orders (edit while in flight, and new-verification-first) — and a same-configuration concurrent retry keeps the retry's result when the older response returns last | 🟢 | `tests/gui-setup-server.test.ts` (`a late response only moves the configuration it was started for`; `a concurrent retry of the same configuration keeps the retry result when the older response returns last`) |
| S9 | Legacy records stay readable | a record without `configId` / missing checks still renders its usable fields; missing items read 未知 / `data-missing`, the current state is untouched, and the missing fields are named in the history report | 🟢 | `tests/gui-setup-server.test.ts` (`a missing-field legacy record shows what it has and marks the rest 未知, without moving the current state`) |
| S10 | Evidence export and history report | `/report/:id/export.json|.md` and `/setup/export.json|.md` carry schema `codex-compat-setup-evidence/1`; `/history/export.json|.md` carries `codex-compat-history-report/1`; exported fields match the page; no key, header or response body; mask + fingerprint only | 🟢 | `tests/gui-setup-server.test.ts` (export assertions in the verify test and the legacy test); `src/gui/v5/setup.ts` (`buildSetupEvidence`, `renderSetupEvidenceMarkdown`) |
| S11 | Mobile / keyboard / performance self-check | narrow-screen and keyboard-only passes recorded with browser and viewport; frame timings recorded, or marked 未验证 with the reason | 🟢 | real-browser self-check 33/33 (`browser-selfcheck-0.8.mjs`, Edge 159 headless via CDP; 390×844 and 390×360 mobile, 1440×900 desktop) — see "Second-round self-check" below |
| S12 | Documentation matches behaviour | README (EN/ZH), `docs/gui-local.md`, CHANGELOG and this page describe the real entry, state words, model typing and commands | 🟢 | `README.md`; `README.zh-CN.md`; `docs/gui-local.md`; `CHANGELOG.md`; this page |

### Second-round self-check (executed 2026-12-25)

All runs below executed in this round on the local checkout, against the built GUI
(`dist/cli.js gui --port 0`) with a loopback stub for the upstream
(`GET /v1/models` and `POST /v1/responses`). Browser: **Microsoft Edge 159.0.4402.78,
headless, driven over CDP** (no screen reader / assistive technology attached; keyboard
checks are raw CDP `Input.dispatchKeyEvent` Tab/Enter plus DOM focus and ARIA inspection —
a real screen reader was **not** exercised and is marked 未验证).

- **First round — main path (executed):** conclusion page `/` → `#setupEntryLink` →
  `/setup` (single form, empty state 待验证) → fill URL / key / model → 验证接入 →
  `planCodexInit` + `verifyCodexConfig` → record `kind: verify` → `/report/<id>` shows
  "接入验证记录 / 通过" with all four checks (`config`, `connect`, `auth`, `model` →
  `passed`) and both exports. Evidence: `browser-selfcheck-0.8.mjs` run log
  `browser-selfcheck-0.8.log` (PASS lines S1/S5/S6), plus `tests/gui-setup-server.test.ts`
  (12 passed).
- **Second round — clean session (executed):** first access with an empty config, then
  failure → fix → retry on an existing configuration: unreachable URL fails at 连通,
  invalid key fails at 认证 (key stays masked, `filesContaining(root, key) === []`), a
  rejected model fails at 模型; each corrected retry passes under a new `configId`
  (`cfg-…`). Recovery flow run twice (desktop 1440×900 and mobile 390×844). Baseline
  check commands: `npm run verify` → exit 0, 87 files / 992 tests; `npm run build` →
  exit 0; `node dist/cli.js gui --port 0` → serves on loopback.
- **Mobile (executed, 390×844, `mobile: true`):** no horizontal overflow on `/setup`,
  `/history` or `/report/<id>` (`scrollWidth - innerWidth = 0`); the three fields are
  308 px wide and both buttons 98×44; long lede text wraps (`scrollWidth <= clientWidth`);
  an unreachable URL shows 「失败阶段：连通」 with a visible retry (`inViewportX: true`);
  fixing the URL and retrying on the narrow screen passes (`mobile-model`, `cfg-fc6fa340…`);
  history list renders 12 rows without overflow. Soft-keyboard height approximation at
  **390×360**: with focus on `setupModel` the field is in the viewport
  (`inViewport: true`), the failure text is locatable after scrolling into view and fits
  its width (`locatable: true, fitsWidth: true`). A real on-device soft keyboard / IME
  was not available in headless Edge and is marked 未验证.
- **Keyboard (executed, 1440×900, headless Edge 159, no assistive technology):** Tab from
  `/` reaches `#setupEntryLink` in 6 presses with a visible focus outline; Enter opens
  `/setup`; Tab order inside the form is
  `setupHomeLink → setupHistoryLinkTop → setupResultLink → setupHistoryLink → setupBaseUrl → setupApiKey → setupModel → setupFetchModels → setupSave → setupVerify → setupCancel → setupExportJson → setupExportMd → setupHistoryLink2 → setupHomeLink`
  — the three fields before 保存修改 before 验证接入, every focusable element reports a
  visible outline/box-shadow (the loop's wrap-around to `BODY` is excluded). Each field's
  `aria-describedby` points at an element that exists (`[true]`). Live state is exposed
  through `#setupState[data-setup-state]`, `#setupModelStatus[aria-live]` and
  `#setupErrors[role=alert]`; `#setupStateHeadline` / `#setupProgress` / `#setupPoll`
  provide state updates. **未验证:** real screen-reader announcement (NVDA / JAWS) —
  only DOM attributes were checked.
- **Performance (executed, 1440×900, headless Edge 159, same data set as the run):**
  rAF frame-interval sampling with `PerformanceObserver('longtask')` and navigation timing:
  wizard idle — 97 frames / 1611 ms, avg 16.7 ms, p95 16.8 ms, max 16.8 ms, 0 frames over
  33 ms, `longtasks: []`; state panel scroll (待验证 → 验证中 transition) — 72 frames /
  1214 ms, avg 16.7 ms, p95 16.7 ms, max 16.8 ms, 0 over 33 ms; export fetch — 48 frames /
  807 ms, avg 16.7 ms, p95 16.8 ms, 0 over 33 ms; `longtaskSupported: true`; navigation
  timing `domContentLoaded 25 ms / load 27 ms`. No prior 0.8 baseline exists, so no
  comparison is claimed; headless on this machine is the recorded environment.
  **未验证:** a real display/compositor frame-drop measurement and a mobile-device GPU run.
- **Evidence export & history report (executed):** `/history/export.md` and
  `/history/export.json` (schema `codex-compat-history-report/1`) carry row ids,
  kinds, checks, `missingFields`, `headline`; neither contains the typed key or the bad
  key. A legacy record without `configId` and a legacy verify record without `checks`
  were written into the report root and opened in the browser: the list marks
  `data-missing="配置关联"` / `data-missing="检查项"`, the text reads 未知, the JSON rows
  carry the same `missingFields`, and `/api/setup` is unchanged before and after
  (`stateUnmoved: true`). At the end of the run no file under the report root contains
  either typed key (`filesContaining` over config, records and exports = 0).
- **Evidence and docs:** the same verify record is cross-checked on `/report/<id>`,
  `/history` (`data-kind="verify"`, `data-verdict="verify-passed"`), both exports and
  `tests/gui-setup-server.test.ts`; one item — `checks` — reads `passed` in all four.
  The entry, state words, model typing and local re-run commands were re-read against
  `README.md`, `README.zh-CN.md`, `docs/gui-local.md` and CHANGELOG 0.8 section.

Raw artifacts are outside the repository: `codex-compat-0.8-evidence\browser-selfcheck-0.8.mjs|.log|.json`, `browser\*.png`, `verify-0.8-run2.log`. The script is a local evidence harness, not a package script.

## What the surface shows

### First screen and wizard

`/` now carries a **接入配置** entry (`#setupEntry`) that names the current
configuration's state and links to `/setup`; the result page keeps its `#setupLink`.
`/setup` renders one form (`#setupForm`, posted to `/setup/save`, with a
`/setup/verify` submit):

- `setupBaseUrl` — the address Codex would use (for example `https://网关/v1`);
- `setupApiKey` — a password field that never echoes the value; leaving it empty keeps
  the saved key, typing a new one replaces it; the saved key is shown only as a mask;
- `setupModel` — a free-text model name with an optional list (`POST /api/setup/models`);
  list loading / empty / failure states are explained in place and never block a
  typed model.

A verification record is `run/<id>/run.json` with `kind: "verify"`, `entry: "wizard"`,
`configId`, `checks`, `failureStage`, `keyMask`, `keyFingerprint` and `source`
(`loopback-control` or `remote-service`). The record carries no key, no request header
and no response body.

### States

`deriveSetupState` in `src/gui/v5/setup.ts` derives the page state from the saved
configuration and the verify records whose `configId` matches it:

| Word | Meaning |
|---|---|
| `待验证` (`unvalidated`) | the current configuration has no verification record |
| `验证中` (`running`) | its latest record is `running` / `pending` |
| `通过` (`passed`) | the latest record completed with `ok: true` |
| `失败` (`failed`) | the latest record completed with `ok: false` (or was interrupted) — the failure stage is named |
| `未知` (`unknown`) | a record exists but lacks the evidence for that check |

The four checks are ordered 配置校验 → 连通 → 认证 → 模型 (`config`, `connect`, `auth`,
`model`). A stage that did not run stays `未验证` (or `未知` for a record missing its
check list); it is never turned into a pass.

### History and exports

`/history` now lists verify records next to run records (tag 接入验证), shows their
check list, and marks missing fields (`data-missing`) instead of guessing. Two export
links sit under the list: `/history/export.json` (`codex-compat-history-report/1`) and
`/history/export.md`. A single verification or the current setup can be exported from
`/report/<id>/export.json|.md` and `/setup/export.json|.md`; both carry the
`codex-compat-setup-evidence/1` schema and state, in the markdown, that no API key,
request header or response body is included.

## Test commands

```bash
npx vitest run tests/gui-setup-server.test.ts tests/gui-v5-matrix.test.ts
npx tsc --noEmit
npx eslint src tests scripts
npm run verify
```

## Results

- Targeted: `tests/gui-setup-server.test.ts` — 12 passed (one process per file, real HTTP
  port, controllable upstream: 401 → 认证, 400 `bad-model` → 模型, delayed `slow-model`
  for the late-response orders, `retry-race` for the same-configuration concurrent retry,
  plus a direct `verifyCodexConfig` comparison against the wizard on the same
  configuration).
- `npx tsc --noEmit`: 0 errors. `npx eslint src tests scripts`: clean.
- Full `npm run verify`: exit 0, **87 files / 992 tests**, coverage 88.73 / 77.44 / 95.64 / 88.73 (log kept outside the repository).
- Real-service first access with a real credential: not executed in this round (no
  credential supplied); the equivalent controllable-upstream cases are green, and the
  affected rows are marked accordingly in the return note.

## S12 revision (review fixes)

- **Claims aligned with code** (S12): the README (both languages), `tests/README.md`,
  `docs/gui-local.md`, `CHANGELOG.md` and this record no longer describe a CLI verification
  subcommand that does not exist; the wizard runs `planCodexInit` (the planner the local
  config-write page uses) and then `verifyCodexConfig`'s minimal `POST …/responses`. Test counts and
  coverage were re-measured on this tree.
- **OBS-1**: a verify record that reports `ok: true` without a check list is shown as `未知`
  (`unknown`) in the state, on the result page (with `#verifyMissingNote`), in history
  (`data-verdict="verify-unknown"`) and in the evidence export (`records[].resultWord` and the
  markdown `结果` line); it is never read as `通过`.
- **OBS-2**: an empty model list hides the list and says so in place; a typed model still verifies.
  The other `state === 'empty'` consumers (`d01` and `v5` detect pages) already handled it.
- **Atomic writes**: `run.json` (run and verify records), `setup/config.json` and the scratch
  verification TOML are written to a sibling temp file and renamed over the target, so a page
  polling `/api/setup` (800 ms) or a concurrent verification never reads a half-written file. The
  concurrent-retry test in `tests/gui-setup-server.test.ts` exposed the race before this change.
- Re-run on the fixed tree: `tests/gui-v5-setup.test.ts` (18) and `tests/gui-setup-server.test.ts`
  (12) passed; full `npm run verify` exit 0, 87 files / 992 tests, coverage
  88.73 / 77.44 / 95.64 / 88.73.

## OBS-3 revision (a record's own export)

- **Problem**: `/report/<id>/export.json|.md` built its evidence against the configuration saved
  at download time, so exporting a record whose configuration was no longer the saved one
  produced an empty export (and a header naming the current configuration instead of the
  record's).
- **Fix**: `configFromVerifyRecord` (`src/gui/v5/setup.ts`) rebuilds the configuration a record
  was produced under from the record's own fields (`configId`, `baseUrl` / `config.baseUrl`,
  `model`, `keyMask`, `keyFingerprint`); `scripts/gui-run.mjs` builds
  `/report/<id>/export.json|.md` from it and labels the markdown with the record's configuration.
  A record without a configuration association exports `config: null` and still lists the
  record instead of falling back to the saved configuration. `/setup/export.*` and
  `/history/export.*` are unchanged (they are about the current setup and the whole history).
- **Tests**: `tests/gui-v5-setup.test.ts` (`rebuilds a record export against the record own
  configuration, not the saved one`; `keeps an export of a record without a configuration
  association, with config: null`) and `tests/gui-setup-server.test.ts` (`an export of a record
  from an older configuration keeps that record own configuration`; `an export of a verify
  record without a configuration association still carries the record`). The same file's
  `slow-model` late-response test now holds the upstream answer until the test releases it
  instead of a 3-second wall-clock delay: under a coverage run the GUI child process could
  start slower than that delay assumes, which was the single failing case across two verify
  runs.
- **Red → green**: on baseline `b0e1ecc` the new export cases fail (`red.log`: `expected
  'cfg-3241b70f' to be 'cfg-0da9e968'`, `expected { configId: 'cfg-3241b70f', … } to be null`,
  3 failed / 30 passed across the two files); on the fixed tree the same two files pass 33
  tests and full `npm run verify` exits 0 with **87 files / 995 tests**, coverage
  88.73 / 77.52 / 95.65 / 88.73.

## Deviations and limits

- The setup wizard stores only a mask and a one-way fingerprint of the key; the key
  value exists in process memory while a verification runs and is handed to the
  verifier through the environment, never through argv, a log or a report.
- The old-field handling is conservative: a record that lacks `checks` is shown as
  all-four `未知` and is never mapped onto the current configuration.
- Mobile, keyboard and performance rows are part of the second-round self-check and
  are recorded separately from the automated evidence above.
- 0.8 carries no version bump, tag, publish or Release; those remain the repository
  owner's decision.
