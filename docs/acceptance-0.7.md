# 0.7 acceptance record — the three protocols on the detect screen and the result page

Status: **implementation complete, 0.7 milestone only**. No version bump, tag,
publish or Release was made for this record (`package.json` stays `0.5.0`;
0.5.0 is the released version). Everything below was executed on 2026-12-24
on this repository, and is reproducible from the commands quoted in each
section.

The 0.7.0 delivery is commit `e717a60` (parent `a854d8f`, 18 files changed,
+1236/−50). An independent read-only acceptance on 2026-12-24 returned FAIL on
three missing requirements (S1–S3) and three defects (DEF-1, DEF-2, DOC-1);
the 0.7.1 repair rows (`J1`–`J3`, `DEF-1`, `DEF-2`, `DOC-1`) below record what
changed and the evidence. Nothing in 0.7.1 changes the verdict a run produces:
the original top-level protocol verdict (`headline` / `verdictKind`) is left
exactly as it was, and the access conclusion is a separate, user-readable
summary next to it.

This page replaces nothing in [acceptance-0.5.md](acceptance-0.5.md) or
[acceptance-0.6.md](acceptance-0.6.md); it records what the local page's
three-protocol surface does and the evidence for each acceptance row in the
0.7 work order.

## Frozen acceptance table

Status symbols: 🟢 Green = executed with passing evidence; 🔴 Red = executed and
failing; ⬜ Pending; 🟡 Blocked.

| ID | Item | Pass criterion | State | Evidence |
|---|---|---|---|---|
| S01 | Detect screen names the three protocols | the first screen lists OpenAI Responses, OpenAI Chat Completions and Anthropic Messages side by side, each with what its check does, and says the two minimal probes only confirm a conversation can start (no tool loop, no streaming, no grade) | 🟢 | `tests/gui-v5-protocols.test.ts` (`detect first screen names all three protocols with their capability wording`); `tests/gui-v5-protocols.test.ts` (`a demo run records Responses as not-run and never fakes a probe`); `scripts/gui-acceptance-probe.mjs` (0.7 protocol checks, 72/72) |
| S02 | Probes run with the rest of a real run | a real run sends one `POST …/chat/completions` (Bearer) and one `POST …/messages` (`x-api-key` + `anthropic-version`) concurrently through the product's entry; records are redacted (no key, no host); a stop is honoured; a demo or a run without a key/model records both probes as `not-run` | 🟢 | `tests/gui-v5-protocols.test.ts` (`chat: Bearer auth, non-streaming body, reply text makes it passed`; `messages: x-api-key + anthropic-version, text block makes it passed`; `probes both protocols concurrently: exactly two requests`; `non-2xx is failed, names the HTTP status and never leaks the key`; `a 2xx without reply text is no-result, not a success`; `a missing model sends nothing and reports not-run`); `tests/gui-first-flow-server.test.ts` (a real run starts both probes; the typed-model regression); `tests/gui-record-redaction.test.ts` |
| S03 | Result page lists the three protocols before folded evidence | the result page carries a row per protocol with its own status (passed / failed / running / no-result / not-run), HTTP status, duration and model; partial failure keeps whatever the other probes returned; a demo never reports a probe as passed | 🟢 | `tests/gui-v5-protocols.test.ts` (`result page lists three protocol rows with status chips outside the evidence fold`; `maps Responses from the report and the two probes from their own states`; `running with no report yet shows the two probes at their own states`); `tests/gui-v5-access-server.test.ts`; browser self-check rows `responses:passed / chat:failed / messages:passed` |
| S04 | One spring motion for every real interaction | buttons, folds, page switches and state changes share `--v5-spring`; reduced motion keeps text state feedback with transitions collapsed and the spinner hidden; the protocol band joins the 390 / 320 / 1440 layout and contrast floors | 🟢 | `tests/gui-v5-protocols.test.ts` (`CSS: protocol band/chips/rows exist and all motion uses the one spring curve`); `scripts/gui-acceptance-probe.mjs` (contrast ≥ 4.5, no overflow at 390/320/1440); 0.7 browser self-check (`motion`, `reduced motion`) |
| J1 | Four user-readable conclusions (0.7.1) | the result page states, in plain words, one of 原生兼容 / 兼容层接入成功 / 有限兼容 / 失败或无法确认 (plus 检测中 while a probe still runs), and keeps the original verdict untouched: native fail + converted success still shows the native verdict and the 兼容层接入成功 conclusion next to it | 🟢 | `tests/gui-v5-access.test.ts` (`a live run whose native checks pass is 原生兼容, with no fallback used`; `native checks failed but the converted path talked: 兼容层接入成功, original verdict kept`; `a limited native verdict is 有限兼容; no fallback is claimed as used`; `native failed and converted failed is 失败或无法确认; a demo never claims a confirmation`) |
| J2 | Native and converted are shown separately (0.7.1) | the page names the native Responses row and the converted Chat Completions row on their own, so a run whose native path failed and whose converted path talked is readable at a glance; a native pass stays 检测中 while any probe is still running, then settles to 原生兼容 | 🟢 | `tests/gui-v5-access.test.ts` (`a converted conclusion names both rows and marks the fallback as used`; `probes still running read 检测中, and a pending run does too`; `a native pass waits for a probe still running, then reads native (DEF-1)`); `tests/gui-v5-access-server.test.ts` (`uses modelManual when the select value is empty` · the converted/manual case; `prefers the manually typed model over the pick, the way the run itself does`) |
| J3 | Fallback use and its cost are marked (0.7.1) | when the converted path is what worked, the page says the fallback was used and lists its real costs; when it was not used (native, limited, failed, checking, demo), the page says so and does not list costs | 🟢 | `tests/gui-v5-access.test.ts` (`a converted conclusion names both rows and marks the fallback as used`; `a native or unconfirmed conclusion says no fallback was used`); the costs are stated qualitatively (extra local hop, full history resent each turn, no native reasoning forwarded) with no measured numbers claimed |
| DEF-1 | A probe row never stays 检测中 forever (0.7.1) | a record read from disk, or a run that already ended past the probe timeout, closes a `running` probe as failed and says the probe did not complete before the run ended; the result page polls the run while a live probe is still running and reloads once it settles, with a 45 s poll timeout and an error stop; a settled page carries no polling script | 🟢 | `tests/gui-v5-access-server.test.ts` (`closes a disk record's running probes as failed and stops the page waiting`; `a record read from disk never carries a poll path`; `keeps a live probe row when the run can still finish it`); `tests/gui-v5-access.test.ts` (`the page polls the run while a probe is still running, and stops when it is not`) |
| DEF-2 | A manually typed model still hands back a config snippet (0.7.1) | `configViewFor` reads `modelManual` first, then `model`, for both the live and the record branches, the same way the run and the probes resolve the model; a typed model now produces `#codex-config-text` | 🟢 | `tests/gui-v5-access-server.test.ts` (`uses modelManual when the select value is empty`; `prefers the manually typed model over the pick, the way the run itself does`) |
| DOC-1 | Acceptance record and index (0.7.1) | `docs/acceptance-0.7.md` exists (this page), is listed in `docs/README.md`, and the CHANGELOG link resolves | 🟢 | this file; `docs/README.md`; `CHANGELOG.md` (0.7.0 entry); `tests/docs.test.ts` |

## What the surface shows

### Detect screen

The first screen asks one question — 你的 API，三种协议都能跑吗？ — and shows three
protocol cards with their own wording: Responses is the full run (text,
streaming, tool calls, multi-turn continuation, error shapes); Chat Completions
and Messages are one minimal non-streaming text probe each, which only confirms
a conversation can be established and does not claim full compatibility.

### Result page

Above the folded evidence, the result page renders a **能不能接入 Codex** panel
(`#access`) computed from the protocol rows (`buildAccessConclusion` in
`src/gui/v5/result.ts`):

- one of the four conclusions as `#accessConclusion`; while any probe is still
  running (even when the native checks already passed) the panel reads 检测中
  and only settles once every row has finished — a native pass then reads
  原生兼容, a native fail plus a passing conversion reads 兼容层接入成功;
- the native Responses row and the converted Chat Completions row on their own
  (`data-access-row="responses"` / `"chat"`);
- a fallback block (`data-fallback="used"` / `"unused"`): when the converted path
  is what worked, it names the conversion (本机兼容层把 Responses 请求翻成 Chat
  Completions 再发往网关) and lists its costs — one extra local hop, the full
  history resent each turn (more time and tokens as history grows), and no
  native reasoning forwarded; otherwise it says no fallback was used.

The original `#protocols` block keeps its three rows with the protocol's own
status, HTTP status, duration and model, and the top-level verdict is not
rewritten by the access panel.

### Polling (DEF-1)

`GET /report/:id` adds `pollPath` only when a live probe is still running. The
page then renders `<script id="resultPoll">` that asks `/api/run/:id` every
700 ms and reloads once no probe is running (or after 45 s, or on a failed
read, in which case the conclusion says 失败或无法确认 and the stop note is shown).
A run read from disk never polls. A row that says 检测中 is closed as failed when
the record is read from disk, or when a live run ended more than 30 s ago
(the probe's own timeout is 20 s).

## Test commands

```bash
npx vitest run tests/gui-v5-access.test.ts tests/gui-v5-access-server.test.ts tests/gui-v5-protocols.test.ts
npx tsc --noEmit
npx eslint src tests scripts
npm run verify
```

## Results

- Targeted: `tests/gui-v5-access.test.ts` 9 passed, `tests/gui-v5-access-server.test.ts` 5 passed, `tests/gui-v5-protocols.test.ts` 15 passed.
- `npx tsc --noEmit`: 0 errors. `npx eslint src tests scripts`: clean.
- Full `npm run verify`: exit 0, 85 files / 962 tests, coverage All files 87.84 / 76.4 / 95.23 / 87.84 (log kept with the 0.7.1 return note).
- Real browser self-check (`browser-selfcheck.mjs`, Edge headless + CDP against the built GUI): **12/12 passed** — slow chat/messages probes show 检测中 with the poll script, the page reloads itself to 原生兼容 without a manual refresh, the converted scenario reads 兼容层接入成功 next to the untouched 协议检测未通过 verdict with the fallback costs, the demo reads 失败或无法确认, the typed-only model produces `#codex-config-text`, and the key never appears in the DOM. Script and log are kept outside the repository with the 0.7.1 return note.

## Deviations and limits

- The access panel is a summary computed in the local page; it adds no test, no
  request and no verdict change. Every conversion claim rests on the existing
  Responses run and the minimal Chat Completions probe.
- The fallback cost text is qualitative on purpose: the local page has no
  measured latency or token figures for a conversion, so none are printed.
- 0.7.1 carries no version bump, tag, publish or Release; those remain the
  repository owner's decision.
