# codex-compat 0.2.1 返修自验记录

对应返修工单：`[P0][REPAIR] 修复 codex-compat 0.2.1 豆包复验两处 critical 漏判，并同步校正 OBS README 与探针统计`。
本记录随修复提交一起入库；0.2.1 仍未发布（`package.json` 仍为 `0.2.0`，无新 tag、无 publish）。

## 代码版本与环境

- 修复基线：`fd7a3a70b182cde2bccd412195677aec57e49539`（`test(gui): pin D03 sample counters to the regenerated 0.2.1 example`）
- 修复版本：本文件所在的提交（`main` 分支，基线 `fd7a3a7` 之后的首个提交）
- 执行环境：Microsoft Windows NT 10.0.26200.0；Node `v26.13.1`；npm `11.20.0`

## 缺陷与修复

| 缺陷 | 根因（Observed） | 修复 |
|---|---|---|
| `C-FUNCTION-CALL-ITEM` 对 `status` 缺失 / `null` / 空串 / 非字符串判 PASS | `collectCToolCall` 只在 `doneStatus !== null && doneStatus !== 'completed'` 时失败，`status` 缺失或 `null` 被当成“没有状态”放行 | 关闭项 `output_item.done` 自身按必填字段逐个校验：`id` / `type` / `name` / `call_id` / `arguments`（非空合法 JSON）/ `status` 必须为字符串 `"completed"`，否则 fail 并给出具体原因 |
| `B-OUTPUT-ITEM-DONE` 对 done-only 幽灵 item、重复 `added` 判 PASS | 生命周期只统计 `output_item.added`；`added` 数为 0 时直接 skip；未知 item 的 `done` 被忽略；`added` 次数不计数；不同 id 占用同一 `output_index` 会被合并进已有 item | `ItemLifecycle` 记录 `addedCount` / `doneCount` / `addedAt` / `doneAt` / `missingIdEvent` / `missingTypeEvent`；`output_item.added` 与 `output_item.done` 都要求非空字符串 `item.id`、`item.type`；`added` 未 done、done-only、重复 added、重复 done、done 早于 added、done 后 delta、done 晚于 completed、未知 item type（含未知 `item.type`）全部 fail |

判定改动文件：`src/validators/state.ts`、`src/scenarios.ts`。失败行仍带 `B-OUTPUT-ITEM-DONE` / `C-FUNCTION-CALL-ITEM` 的断言 id 与具体 reason（例如 `status is missing`、`without a prior response.output_item.added`、`response.output_item.added 2 times`）。

## 红 → 绿证据（同一输入）

1. **RED（基线 `fd7a3a7`，未修复代码）**：把新回归测试与 stub-gateway 测试支持复制到 `fd7a3a7` 的检出（`%TEMP%\cc-repair-red`），运行 `vitest run tests/item-contract-repair.test.ts` → **30 failed | 10 passed (40)**，记录在 `%TEMP%\cc-repair-evidence\red-fd7a3a7.log`。其中：
   - `status missing fails` → `expected 'pass' to be 'fail'`
   - `status null fails` → `expected 'pass' to be 'fail'`
   - `done without any added (done-only ghost) fails` → `expected 'skip' to be 'fail'`
   - `duplicate added for the same item fails` → `expected 'pass' to be 'fail'`
2. **基线豆包矩阵探针复现**（`%TEMP%\cc-repair-evidence\doubao-fd7a3a7\acceptance-evidence-fd7a3a7-final\probes\matrix-probe.json`）：`C/missing-status`、`C/null-status`、`B/done-only-ghost`、`B/duplicate-added` 四个用例 `status=pass`，与豆包 FAIL 结论一致。
3. **GREEN（修复后代码）**：同法运行适配后的矩阵探针（`%TEMP%\cc-repair-evidence\probes-fixed\matrix_probe.ts`，调用生产 `runScenario` + 本地 stub gateway）→ **35 个用例：9 pass / 26 fail**，与基线相比只有上述 4 个用例从 `pass` 变为 `fail`，其余 31 个用例结果不变（合法输入仍 pass）。输出 `%TEMP%\cc-repair-evidence\fixed-run\probes\matrix-probe.json`。
4. **永久回归**：`tests/item-contract-repair.test.ts`（40 例）进入默认回归（`vitest run` / `npm run verify`），每个 FAIL 用例都断言失败原因文本。

## 关键用例结果（修复后）

### C-FUNCTION-CALL-ITEM

| 用例 | 结果 |
|---|---|
| `status` 缺失 | FAIL（`status is missing`） |
| `status: null` | FAIL（`status is null`） |
| `status` 空字符串 | FAIL（`status is an empty string`） |
| `status` 未知值（`incomplete`、`in_progress`） | FAIL（`only a completed tool call is executable`） |
| `status` 非字符串（number / boolean / object） | FAIL（`status is not a string`） |
| `status: "completed"` 且其余字段合法 | PASS |
| `id` / `name` / `call_id` 缺失、空串、错误类型 | FAIL |
| `arguments` 缺失、错误类型、空串、非法 JSON | FAIL |
| `item.type` 不是 `function_call`（缺失或错值） | FAIL（`never closed with output_item.done`，不被识别为已关闭的 tool call） |
| 并行 tool call（`c2-parallel-tool-calls`）trace | 该 trace 的 `C-FUNCTION-CALL-ITEM` 行按既有设计记 skip（`covered by the single-call trace`），本 trace 只判 `C-MULTI-TOOL`；fixture 两个并行项均为完整的 `status: "completed"` 项 |

### B-OUTPUT-ITEM-DONE

| 用例 | 结果 |
|---|---|
| 只有 `done`、没有对应 `added`（done-only 幽灵） | FAIL（`without a prior response.output_item.added`） |
| 合法 item 之后再出现幽灵 `done` | FAIL（引用幽灵 item id） |
| `done` 在已占用的 `output_index` 下换了不同 id | FAIL（不并入已有 item，引用幽灵 id） |
| `added` 后 `done` | PASS |
| 多个不同 item 各自 `added` 后 `done`（事件交错） | PASS |
| 同一 item 重复 `added` | FAIL（`response.output_item.added 2 times`） |
| `done` 之前已有 `added`、之后再 `added` | FAIL（`response.output_item.added 2 times`） |
| `done` 后再次 `done` | FAIL（`output_item.done 2 times`） |
| `done` 早于 `added` | FAIL（`closed with output_item.done before it was added`） |
| `added` 后从未 `done` | FAIL（`never closed with output_item.done`） |
| item id 在 `added` 或 `done` 上缺失 / 空串 / 非字符串 | FAIL（`carried no usable item.id`） |
| item type 在 `added` 上缺失 | FAIL（`carried no usable item.type`） |
| 未知 item type | FAIL（`not a known Responses item type`） |
| 空事件流 | `B-OUTPUT-ITEM-DONE` 记 `skip`（not-applicable：没有 item 可判），空流本身由既有 `B-EMPTY-STREAM` 判 FAIL |

说明：事件名未知（未知 SSE event name）按既有 `B-UNKNOWN-EVENT-TOLERATED` 契约容忍、不判 FAIL；本工单 §4.2 表中的“未知事件类型”按 item 的 `type` 未知落地为 FAIL（上表最后一条）。delta 事件仍按既有 `B-DELTA-ASSEMBLY` / item 生命周期校验，done 后 delta 由生命周期违背规则判 FAIL。

## 同类全扫

- C 类（`tests/item-contract-repair.test.ts` 的 22 例，加既有 `contract-calibration.test.ts` 等）：必填字段缺失、null、空串、错误类型、未知枚举（`incomplete` / `in_progress`）、默认值/宽松判断路径、`doneItem` 与累计字段分离；`collectCToolCall` 校验单 tool trace 的关闭项，并行 tool-call trace 按既有设计只判 `C-MULTI-TOOL`。
- B 类（18 例 = 16 个生命周期用例 + 2 个幂等/入口一致性用例，加既有 `created-event-split.test.ts`、`scenario-gates.test.ts` 等）：创建/追加/完成/终结全生命周期、缺失 added、重复 added、重复 done、未知 item、id 缺失/空/错类型、乱序（done 前于 added、added 后于 done）、多 item 交错、空事件流、重复事件重放（重复 added / 重复 done）、同一帧序列重复 `analyzeStream` 结果一致（幂等）、`analyzeStream` 与 `runScenario` 对同一事件序列判同一结论。
- 探针侧：`scripts/contract-probe.mjs` 额外钉住修复回归 40/40 与 6 个具名关键用例。
- 未覆盖项/偏差：没有专门为“不同 HTTP 入口（流式 vs 非流式 JSON）”增加 B 的 JSON 生命周期用例——B 的 item 生命周期只存在于流式；非流式路径的 item 结构由既有 A 组断言（`A-OUTPUT-ITEM-TYPE` 等）覆盖。C 无 JSON 入口；C 的并行 tool-call trace 不单独判 `C-FUNCTION-CALL-ITEM`（该行记 skip `covered by the single-call trace`，既有设计）。

## 自验命令与统计

| 项目 | 命令 | 结果 |
|---|---|---|
| 默认全量 `verify` | `npm run verify`（typecheck + lint + vitest --coverage + build） | **exit 0**；`Test Files 70 passed (70)`，`Tests 707 passed (707)`，Duration 368.03s（日志 `%TEMP%\cc-repair-evidence\verify-final.log`） |
| 新回归 | `npx vitest run tests/item-contract-repair.test.ts` | 40/40 passed（`npm run verify` 内，Contract probe 日志 `%TEMP%\cc-repair-evidence\contract-probe.log`） |
| 契约探针 | `npm run check:contract-probe`（`node scripts/contract-probe.mjs`） | **10/10 checks passed**：README.md 70/707、README.zh-CN.md 70/707、tests/README.md 70、repair 40/40、6 个具名关键用例 passed |
| GUI 验收探针 | 后台跑 `scripts/gui-acceptance-probe.mjs`（真实浏览器） | **45/45 checks passed**；7 帧共 **3054** 行对比度，最低 4.73，低于 4.5 的行数 0；日志 `%TEMP%\cc-repair-evidence\gui-probe.log`，证据 `%TEMP%\gui-acceptance-probe\gui-acceptance-probe.json` |
| 豆包矩阵探针等价复验 | 适配版（仅 import 路径）`tsx probes-fixed/matrix_probe.ts` | 35 例：9 pass / 26 fail；4 个目标缺陷全部 `pass → fail`（见 RED/GREEN 段） |

### OBS README 与探针同步

| 文档 / 位置 | 旧值 | 新值 | 由谁产生 |
|---|---|---|---|
| `README.md:650` | 68 files, 648 tests | **70 files, 707 tests** | `vitest list --json` 实际计数（`%TEMP%\cc-repair-evidence\vitest-list.json`） |
| `README.zh-CN.md:387` | 68 个文件、648 个用例 | **70 个文件、707 个用例** | 同上 |
| `tests/README.md` | 23 files；无 repair 测试行；gui-d03 样本 51/4/0/12 | **70 files**；新增 `item-contract-repair.test.ts` 行（40 例）；58/4/0/15 | `vitest list` + 样本报告实际计数 |
| GitHub Release `v0.2.0` 正文（外部） | `2858 行` | **3054 行（7 帧合计）** | GUI 验收探针 7 帧行数求和；已通过 API 更新（release id 492862748，`updated_at 2026-12-23T05:23:37Z`） |
| `scripts/contract-probe.mjs`（新增） | — | 10 项自动核对（README 三处测试数、repair 40/40、6 个具名用例） | 新建探针；`package.json` 新增 `check:contract-probe` |

`npm run inventory`：assertions 68（36 critical / 32 warning），fixes 21，scenarios 5。
本次提交未动 `package.json` 版本（仍 0.2.0）、未建 tag、未 publish；`CHANGELOG.md` 只在 `[Unreleased]` 段追加，`ci.yml` 未改。

## 验收结果（按工单模板）

```text
codex-compat 0.2.1 返修验收结果

代码版本：基线 fd7a3a7 + 本次修复提交（main）
执行环境：Windows 10.0.26200.0 / Node v26.13.1 / npm 11.20.0

C-FUNCTION-CALL-ITEM
- status 缺失：FAIL（修复后）
- status 为 null：FAIL（修复后）
- 未知状态：FAIL
- 错误类型：FAIL

B-OUTPUT-ITEM-DONE
- done-only 幽灵 item：FAIL（修复后）
- 重复 added：FAIL（修复后）
- 未知 item：FAIL
- 重复 done：FAIL
- 合法 added -> done：PASS

同类全扫
- 执行命令：npm run verify；npm run check:contract-probe；适配矩阵探针
- 用例总数：707（全量）/ 40（新增永久回归）/ 35（矩阵探针）
- 通过数：707 / 40 / 9（矩阵探针中按预期判 FAIL 的 26 例）
- 失败数：0（预期 FAIL 用例均按预期 FAIL）
- 未覆盖项：B 的非流式 JSON 生命周期（无此入口）；未知 SSE event name 按既有契约容忍；C 并行 tool-call trace 的 C-FUNCTION-CALL-ITEM 按既有设计记 skip

永久回归
- 红色前置证据：%TEMP%\cc-repair-evidence\red-fd7a3a7.log（基线 30 failed | 10 passed）
- 修复后绿色结果：40/40 passed（npm run verify 内）
- 是否纳入默认回归：是

探针
- 探针命令：npm run check:contract-probe；node scripts/gui-acceptance-probe.mjs；矩阵探针
- 探针行数：GUI 验收 7 帧共 3054 行对比度（0 行低于 4.5）
- 探针结果：contract 10/10；GUI 45/45；矩阵 9 pass / 26 fail（符合预期）

OBS README
- README 测试数量：70 files / 707 tests
- 实际测试数量：70 files / 707 tests
- README 探针行数：Release 正文 3054 行（7 帧合计）
- 实际探针行数：3054 行（7 帧合计）
- 是否一致：是

最终结论
- 是否通过豆包复验：待豆包对本次修复提交复验；等价自验见上（矩阵探针 + contract probe + verify）
- 是否允许关闭工单：自验侧满足，待豆包复验确认
- 遗留问题：无已知同类漏判；0.2.1 发布仍待 Bob 确认
```
