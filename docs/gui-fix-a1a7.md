# The A1–A7 revision (local GUI)

The independent acceptance report at `docs/gui-acceptance.md` (commit `034a4c2`, baseline `6b7f318`)
returned the local GUI for rework. This page records what changed and how each item was verified
against the code in the revision commit. The full dossier —摘要, requirement matrix, P0 checklist,
open issues, evidence — lives beside the acceptance record in `gui-acceptance/99-final/`.

## Item by item

| Item | Finding | Change (code) | Evidence |
|---|---|---|---|
| **A1** | `/report/<id>` was a styleless fragment with a dead sample control | `scripts/gui-run.mjs` `/report/<id>` now wraps the fragment in a full document (`<!DOCTYPE html>`, `<style>${CSS}</style>`, title, back links); `src/gui/d03/render.ts` `headerBlock(view, withSamplePicker)` stops rendering the picker on a page that has no script | `tests/gui-run.test.ts` asserts the DOCTYPE, `<style>`, `<meta charset="utf-8">`, the title and the `/run/s2t03` link |
| **A2** | R02/R03 were a demo seed read as a real chain, and a direct POST could confirm behind the UI's stop point | `src/gui/r02r03-view.ts` gains `BOUNDARY_NOTE` and a `boundaryNote` field on both views; `src/gui/r02r03/render.ts` prints the static-boundary banner; `scripts/gui-run.mjs` `/api/r02/op` asks the same view the page renders and answers **409** when it is blocked | `tests/gui-run.test.ts`: the page says 静态边界; a direct `confirm` POST → 409 + `确认被拒绝：隐私缺陷未关闭…`; the page still reads 预览完成，等待确认 |
| **A3** | R04 had no add/edit/rebind entries and no frame ↔ step location | `src/gui/r04/render.ts`: step cards get `id="step-N"`, an `edit` form, a `rebind` form (empty = unbind, never a nearby frame), a frame index table linking back to `#step-N`, and an `add` form; `scripts/gui-run.mjs` `/api/r04/op` gains `add`, writing a full `R04StepInput` | `tests/gui-run.test.ts`: three ops present; `add` raises the step count by one; empty rebind prints 该步没有证据; `edit` takes effect |
| **A4** | R06 was read-only, the four formats were never re-checked, and the page contradicted itself about privacy | `src/gui/r06-view.ts` adds `R06Confirmation` (three lines), `R06ExportRunner` and a dependency note; `src/gui/r06/render.ts` renders the three lines and an export form (no button without an execution side); `scripts/gui-run.mjs` adds `POST /api/r06/export`, which checks the flag, checks the runner, runs `rec2sop export`, and compares the source SOP before/after; the fixture now carries this revision's verified records and a privacy fact marked 未确立 | `gui-acceptance/05-R06/evidence/A4-EXPORT-VERIFICATION.md`; `tests/gui-r06-view.test.ts`; `tests/gui-run.test.ts` |
| **A5** | The dossier was incomplete and the resume claimed completion | new dossier under `gui-acceptance/99-final/` plus `90-rollback/CHECKPOINTS.md`, `06-Windows/environment.txt`, `06-Windows/regression-matrix.md`; the resume states the real progress | this page plus the dossier |
| **A6** | `npm run verify` wrote test records into a clean copy's run history | `scripts/gui-run.mjs` takes its history root from `GUI_REPORT_ROOT` and hands the CLI a relative or absolute path accordingly; `tests/gui-run.test.ts` points it at a temporary directory and asserts the workspace history is unchanged | `tests/gui-run.test.ts`; the workspace keeps only real runs (`s2r01`, `stage6a`, `40a0157f`, `d3a552b6`) |
| **A7** | D02's `lastError` was the last stderr line, so a success showed `note:` and a failure lost its cause | `scripts/gui-run.mjs` accumulates `stderrTail` line by line, keeps only lines that look like a CLI error in `lastError`, clears it when the CLI exits 0, and maps it into the snapshot | `tests/gui-run.test.ts`: a failing run keeps the real error (not a `note:`), a successful one reports `lastError: null` while `stderrTail` still carries the note |

## Gate and reproduction

- `npm run verify` → **exit 0** (typecheck, lint, tests with coverage, build); `npx vitest run` → **45 files / 423 tests** (baseline 45 / 414).
- Reproduction: `npm run gui -- --port <port>` then walk `06-Windows/regression-matrix.md` row by row; the export rows need `REC2SOP_PYTHON`, `REC2SOP_ROOT` and `REC2SOP_EXPORT_SAMPLE` to run a real export, and refuse cleanly when they are absent.

## What this revision does not claim

P0-07 has no source text (the frozen matrix holds six P0 rows); the R-series placement inside this repository still needs a ruling; R05 and D05 stay deferred as frozen; the real send path does not exist yet, so the privacy binding is 未确立 rather than passed. See `99-final/OPEN-ISSUES.md`.


## 8. Second round: the four items the re-acceptance returned (A3, A4, A5, A7)

The re-acceptance report (`docs/gui-acceptance.md`, commit `27922b8`, built on `6b7f318`) returned four items. What changed, and how each one is checked:

| Item | What the report found | What changed | How it is checked |
|---|---|---|---|
| A3 | Sorting was dead: the page posted `op=move-up` while the runner only knew `op=move`, so every sort answered 400; a rebind naming a frame the document does not have was stored and shown as valid evidence | `src/gui/r04/render.ts` posts `move`; `src/gui/r04-view.ts` refuses a rebind to a frame outside `1..frames` and says so, instead of pointing at another frame | `tests/gui-run.test.ts`: the page carries `value="move"`; `move 3 -> 1` answers 303 and the page drops `未知的编辑操作`; `frame=999` answers with the refusal text and never `画面 999` |
| A4 | Four formats and the three-line confirmation held, but the failure paths and R-A08 had not been run, so the page said `未提供` | Four formats re-run through the page entry; the missing-keyframes failure run for each format; cancel without confirmation; R-A08 by removing write permission from the export root and restoring it | `gui-acceptance/05-R06/evidence/A4-FAILURE-PATHS.md` plus `a4-success/`, `a4-failures/` and the page itself |
| A5 | The dossier was incomplete and the status file claimed `COMPLETE` while listing unfinished work; the "three supplementary tests" were called "not named by the report" although the report names them | Status file corrected; open-issues item 10 corrected; a twelfth item records the raw 500 shape; summary, delivery and checkpoint files updated | `gui-acceptance/99-final/*.md`, `90-rollback/CHECKPOINTS.md` |
| A7 | A real failure still showed `lastError: null` on a run that exited 1; the page said "see the log" | `absorbReport` distils the failure from the run report (level, incompleteness, failed scenarios, reasons) and the exit handler fills `lastError` from it; the D02 page gained a 失败原因 panel and an exit-code note that separates a low verdict from a failed run | `tests/gui-run.test.ts`: a real transport failure asserts `执行未通过` in `lastError`, that it is not a `note:`, and the panel text |

One measurement correction: PDF and ZIP embed generation timestamps, so their bytes are not reproducible — only their sizes are stable. The page and its fixture now say so.

## 9. Third round: the A5 dossier closure

The re-acceptance of `44736ec` (`docs/gui-acceptance.md`, commit `86a1cea`) closed A1, A2, A3, A4, A6 and A7 and returned A5 alone: the dossier still described work that had already been run as "not run", and the status file said `COMPLETE`. Documentation only — no code changed, and `npm run verify` still exits 0 (45 files / 427 tests).

| File | What was wrong | What it says now |
|---|---|---|
| `99-final/RESUME.md` | `:9` claimed `COMPLETE`; `:25` still listed the three supplementary tests as remaining | status is `二轮返工完成，等待豆包复验` (never `COMPLETE`); the remaining list is empty and points at `06-Windows/ACCEPTANCE.md` and the A4 evidence |
| `99-final/SUMMARY.md` | `:26` recorded R-A08 and the failure paths as "not run this round, the page says 未提供" | the first round is labelled history; the second round is recorded as run, with the evidence path |
| `99-final/OPEN-ISSUES.md` | item 1 contradicted item 5 about R-A08 | both say the A4 run happened; 12 items, not 11 |
| `99-final/P0-CHECKLIST.md` | P0-X2 and the P0-07 note still said R-A08 was not run | both point at `05-R06/evidence/a4-failures/` |
| `99-final/DELIVERY.md` | the header still carried the first round's `60bbbfb` / `1d58b3a` without saying so | the first round is marked history and the current tip is named |
| `05-R06/evidence/A4-EXPORT-VERIFICATION.md` | §6 said the failure paths had not been re-run and were still `未提供` | marked as first-round history, with the second-round run appended |
| `05-R06/evidence/A4-FAILURE-PATHS.md` | the three supplementary tests lacked an explicit expected result | each now records scope, steps, expected result, actual result and the evidence path |

The three supplementary tests, with their expectations: the four formats each answer 200 and write `sop.<ext>` while the source SOP stays at 22 files / 788,090 bytes (md and html hash-reproducible, pdf and zip size-stable); R-A08 fails visibly with `EPERM` when the export root is not writable and returns 200 with the previous hash once the permission is back; a submission without the confirmation box answers 400 `没有勾选确认：未执行导出。` and touches neither directory.