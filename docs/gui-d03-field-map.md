# D03 field map — which report field每个页面元素 quotes

The D03 page (`gui/d03/index.html`) is a read-only view over one archived verdict report. This page is the
table a reviewer checks it against: for every element the page shows, which field of `report.json` it comes
from, and what the page does when that field is absent.

Baseline: `codex-compat 0.1.6`, schema `1.0`. The samples it renders are committed under `gui/d03/samples/`
with their sha256 in `gui/d03/manifest.json`; the pages are built by `npm run build:gui`.

## 1. Elements and their fields

| Element on the page | Field in the report | Source label the page prints | When the field is missing |
|---|---|---|---|
| Title block (`codex-compat 0.1.6 · 生成时间 … · schemaVersion … · mode …`) | `tool.name` / `tool.version` / `generatedAt` / `schemaVersion` / `mode` | — | `未提供` per field |
| Source banner (`模拟来源` / `真实来源`) | `mode` and `verdict.source` | `verdict.source` / `mode` | treated as unconfirmed: the page says the source is not confirmed and does not call it a real verification |
| Endpoint line | `endpoint.baseUrl` (redacted by the report) / `endpoint.class` | `endpoint.baseUrl` | `未提供` |
| Verdict line (`判定：…`) | `verdict.level` — quoted verbatim | `verdict.level` | `未提供`; the page never substitutes another level |
| Badges (`范围` / `完整性` / `真实 Codex CLI`) | `verdict.scope` / `verdict.incomplete` + `verdict.completenessNote` / `verdict.realCliTested` | the same field names | boolean unknowns print `未提供`, never `否` |
| CLI line (`CLI 会话`) | `verdict.cliVerified` / `verdict.cliLevel` | `verdict.cliVerified` | `未提供`; a mock run withholds the CLI rung by design |
| Q① conclusion | `verdict.level`, `mode` | `verdict.level` / `mode` | paragraph states the level is missing |
| Q② evidence | `verdict.source`, `mode`, `tool.version`, `endpoint.*` | the same field names | `来源未确认` — the page does not promote an unknown source |
| Q③ what the conclusion at most supports | `verdict.protocolCeiling`, `verdict.evidenceCeiling` | both field names | states that the relation is unknown and refuses to infer a difference |
| Ladder (`协议上限` / `证据上限`) | the two ceiling fields | — | no rung is marked active |
| Ceiling note | derived from the rank of the two ceilings | — | the note says the relation cannot be read |
| Counters (`通过 / 注意 / 失败 / 跳过`) | each assertion row's `status` | `assertions[].status` | counts print `未提供` (a report with no rows is not "0 of everything") |
| Skip split (`不适用` / `未验证`) | `assertions[].skipKind` (`not-applicable` / `unverified`) | `assertions[].skipKind` | `未提供`; the two are never merged |
| Duplicate-row note | `verdict.duplicateIdRows` | `verdict.duplicateIdRows` | `未提供` |
| Unverified block | `verdict.criticalUnverified` / `criticalUnrecorded` / `criticalNotApplicable`, `scope.unrecordedIds` | the same field names | `未提供`; "not applicable" is labelled as *not* verified |
| Un-tested list (`未测试清单`) | `scope.notTested[]` | `scope.notTested` | the list is empty with a note; it is never folded into the skip counter |
| Failure blocks (five parts) | `assertions[]` rows whose `status` is `fail`/`warn`, joined to `fixes[]` by `fixId` | `assertions[].expected/actual/evidence`, `fixes[].action` | `原因未确定` / `影响未提供` / `复现建议未提供` — the page never invents a cause |
| Scenario sections | `assertions[].scenario`, grouped | `assertions[]` | groups are labelled with the scenario id and title from the report |
| Counters footer (`requests / maxRequests / timeouts / skippedScenarios`) | `counters.*` | `counters.*` | `未提供` |
| Sample picker and provenance | `gui/d03/manifest.json` (`file`, `sha256`, `origin`) | the manifest | when the page was opened without a manifest record, it says so instead of guessing |

Two rules the table is really testing, both straight from the freeze: **a level is quoted, never recomputed**,
and **an absent field is `未提供`, never a plausible value**.

## 2. The three exception states

| Sample | What is wrong | What the page must do |
|---|---|---|
| `malformed-empty.json` (0 bytes) | there is no report at all | banner `文件为空`, every answer `未提供`, no verdict line carrying a level |
| `malformed-junk.json` | bytes that are not JSON | banner names the parse failure and keeps the parser's own message |
| `malformed-wrong-shape.json` | valid JSON, no `verdict` / `assertions` | banner `不是报告` and lists the top-level keys it did find |

All three render a body even without JavaScript, and none of them borrow a level from the ladder legend.

## 3. Sample ledger

Seven samples, hashed in `gui/d03/manifest.json` and re-checked by `tests/gui-page.test.ts`:

| Key | Bytes | Source |
|---|---|---|
| `example-pass` | 34 373 | `examples/verdicts/pass/report.json` (bundled example, mock) |
| `example-fail-no-tools` | 35 879 | `examples/verdicts/fail-no-tools/report.json` (bundled example, mock) |
| `real-callbox` | 35 393 | external AI Callbox positive report (2026-12-19), archived at `src/gui/d03/samples/` |
| `real-apiyi` | 37 399 | external API易 `0.1.6` re-test, archived at `src/gui/d03/samples/` |
| `malformed-empty` | 0 | `src/gui/d03/fixtures/empty.json` |
| `malformed-junk` | 24 | `src/gui/d03/fixtures/junk.json` |
| `malformed-wrong-shape` | 53 | `src/gui/d03/fixtures/wrong-shape.json` |

## 4. Replaying the page

```bash
npm run build:gui                       # writes gui/d03/{index.html,d03.js,manifest.json,samples/}
npx vitest run tests/gui-d03-view.test.ts tests/gui-d03-render.test.ts tests/gui-page.test.ts
```

Rendered evidence for the stage-1 acceptance lives in `gui-acceptance/01-D03/` (screenshots per sample plus
the acceptance record). The page is opened from `file://` — it embeds its own CSS, its own bundle and its own
sample bytes, and makes no network request; the sample is chosen with the fragment (`index.html#real-callbox`),
which is also what the screenshot command uses.
