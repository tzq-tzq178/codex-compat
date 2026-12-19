# GUI A1–A7 修订复验报告（豆包 · 独立复验）

- 复验日期：2026-12-20（Asia/Shanghai）
- 复验方：豆包（总验收方）
- 被验对象：`tzq-tzq178/codex-compat` 远端 `gui` 分支
- 被验指纹：`gui @ 1d58b3abb33a85e3fffb529793237272bb4a6d64`（代码修订 `60bbbfb`，文档提交 `1d58b3a`）
- 上一轮依据：`docs/gui-acceptance.md @ 034a4c2`（结论“退回修订”，列出 A1–A7）与工单 `workorder-dsh-gui-fix-a1a7-v2.md`
- 复验方式：全新隔离克隆 + 独立 `npm ci`/`npm run verify` + 两台隔离 GUI 服务实跑（未配置执行端 / 已配置 rec2sop 执行端）+ HTTP 接口核对 + Edge 无头浏览器截图走查 + 只读代码/卷宗核对；未修改被验代码与配置

## 一、结论

**退回修订（不通过）。**

不是“待验受阻”：A1、A2、A6 已关闭；但 **A3、A4、A5、A7 均未达到工单/原验收报告的关闭条件**，其中 A3 的“移动”表单在页面提交即 400、A7 在真实连接失败路径上仍把失败原因丢掉，属于可由 dsh 直接修订的阻断缺陷。因此不能判“全部按工单要求完成”，也不能关闭 A1–A7 退回修订单。

| 项 | 结论 | 一句话依据 |
| --- | --- | --- |
| A1 | **通过** | 动态 `/report/<id>` 已套完整文档壳与同一套样式，截图与 `/d03` 静态页一致，无死样本控件 |
| A2 | **通过** | R02/R03 有“静态边界（演示种子）”横幅，无“已保存/已更新”误导字样；直接 POST `confirm` 返回 409，页面仍停在等待确认 |
| A3 | **退回** | 新增/编辑/重绑定/画面索引可用，但“移动”表单 `op=move-up` 与服务端只认的 `op=move` 不匹配，提交返回 `400 未知的编辑操作。`；越界画面 999 也被当作有效证据接受 |
| A4 | **退回** | 配置执行端后 md/html/pdf/zip 四格式真实导出均成功、三行确认与取消/未配置校验成立；但指定失败用例与 R-A08“目标不可写”未在页面级实跑，页面仍写“未提供” |
| A5 | **退回** | 卷宗文件已补齐，但 `RESUME.md` 仍写 `当前状态：COMPLETE`，且声称“报告未明确列出三项补测”与原报告原文不符；三项补测未逐项完成 |
| A6 | **通过** | 干净克隆执行 `npm run verify` 后无 `gui-reports/`；首次访问 `/runs`、`/d04` 无 `s2t03`/`s2t04` 假记录 |
| A7 | **退回** | 真实模式连接失败时仍 `lastError=null`、`stderrTail` 只有 `note: wrote …html`，D02 不显示 5 个场景失败原因；修复只覆盖了 stderr 里形如 `error:` 的行 |

## 二、复验指纹与环境

| 项 | 值 |
| --- | --- |
| 复验前远端 `gui` | `1d58b3abb33a85e3fffb529793237272bb4a6d64` |
| 复验前远端 `main` | `ae5b8804d7241ab785e93b5e5875cb015b639f19`（未动） |
| 隔离副本 | `C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-20261220`（branch `gui`，起点 `1d58b3a`） |
| 隔离副本 `npm ci` | 243 packages，exit 0 |
| 隔离副本 `npm run verify` | **exit 0**；`vitest` **45 Test Files / 423 Tests 全过**；覆盖率 89.21% statements / 79.54% branches / 95.44% functions；build 成功 |
| 校验后工作区 | `git status --porcelain` 为空，且无 `gui-reports/` 目录（A6） |
| 源仓 | 未改动，仍 `gui @ 1d58b3a`、工作区干净 |
| 隔离服务 1 | 端口 `60931`，未配置 `REC2SOP_*`；用于 A1/A2/A3/A6/A7 与未配置导出校验 |
| 隔离服务 2 | 端口 `60932`，`GUI_REPORT_ROOT` 独立，已配置 `REC2SOP_PYTHON`/`REC2SOP_ROOT`/`REC2SOP_EXPORT_SAMPLE`；用于 A4 真实导出与干净 R04 截图 |

复验完成后再次核对远端：`refs/heads/gui = 1d58b3abb33a85e3fffb529793237272bb4a6d64`，`refs/heads/main = ae5b8804d7241ab785e93b5e5875cb015b639f19`；本报告提交之前二者未变。未合并 main、未发布、未打 tag。

## 三、逐项核对

### A1（通过）D03 动态页样式完整

- 现场：隔离服务 1 用 mock 预检并 `POST /run` 生成 `reacc1`，状态 `completed`、exit 0、5/5 场景 done；`GET /report/reacc1` 返回 **200 / 55,408 B**。
- 文档结构：以 `<!DOCTYPE html>` 开头，含 `<html>`、`<head>`、`<meta charset="utf-8">`、`<style>…</style>`，无 `<script>`；不再出现 `sample-select`/`id="sample"` 样本选择死控件。
- 视觉证据：Edge 无头截图 `doubao-reaccept-shots\d03-dynamic-reacc1.png`（312,451 B）与静态 `/d03` 截图 `d03-static.png`（315,391 B）逐段对比，标题、判定、四问卡片、上限、四类计数、未测清单、失败事项等样式与布局一致，仅动态页多出外层“检测结果（D03）”标题与运行来源说明，属预期外壳。
- 代码与 dsh 单测（`/report/<id>` 包装文档壳、`headerBlock(view, withSamplePicker)`）与实际表现一致；原报告指出的 D03 样式与死控件问题关闭。

### A2（通过）R02/R03 接口来源与 UI/API 一致

- `GET /r02`、`GET /r03` 均有横幅：“静态边界：本页数据来自演示种子（`demo/recording.mp4`），未接 rec2sop 的真实导入 / 预览 / 确认 / 处理接口；页面上的操作只改变本进程内的演示状态，不落盘、不外发、不调用模型。”
- 对两页正文全文检索：`已保存` 0 次、`已更新` 0 次、`保存成功` 0 次、`已持久化` 0 次；未发现把演示状态说成持久化成功的反馈。
- 直接 `POST /api/r02/op {op=confirm}` 返回 **409**，正文为 `确认被拒绝：隐私缺陷未关闭且无法确认真实发送副本：正式外发路径不得作为已通过隐私验收的功能交付`；随后 `GET /r02` 仍为“预览完成，等待确认”，不含“已确认，等待开始处理”。
- 静态边界方案与 UI/API 行为一致；原报告指出的直接 POST 绕过 UI 停点问题关闭。

### A3（退回）R04 编辑与重绑定入口

已通过的部分（隔离服务 1 与干净的隔离服务 2 均核对）：

- 页面表单枚举：样本载入、新增（`op=add`，含位置/标题/说明/画面号）、排序（`op=move-up`）、删除、撤销、重做；每张步骤卡有独立的编辑表单（`op=edit`，预填当前标题/说明）与重绑定表单（`op=rebind`，预填当前画面号/帧 id，并写明“画面号与帧 id 都留空＝解绑”）。
- 画面 ↔ 步骤索引：`GET /r04` 含“画面索引（画面 ↔ 步骤）”表，每行步骤号链接到 `#step-N`，步骤卡有 `id="step-N"` 与“第 N 步 → 画面 M”的反向定位行；干净样本文档 10 步 ↔ 10 画面。
- 实际提交 `op=add {at=3,title=验收新增步骤,detail=验收新增说明,frame=2}`：步数 10 → 11，新步骤位于第 3 位（第 2 位仍是画面 2，第 4 位是原画面 3），其余步骤顺延。
- 实际提交 `op=edit {at=3,title=验收编辑后,detail=编辑后的说明}`：第 3 步标题与说明被替换。
- 实际提交 `op=rebind {at=2,frame=7,frame_id=frame_x}`：第 2 步证据变为“帧 7 · 帧 id frame_x”，反向定位为“第 2 步 → 画面 7”，页面提示“该画面同时被第 2、3、8 步引用，需要人工确认先后”“同一画面被 3 步引用……一帧多步不做自动归属”；核验状态回 `pending` 并显示“原核验结果已失效”；画面索引同步显示画面 7 由第 2、3、8 步引用。
- 实际提交 `op=delete {at=1}` 后步数 11 → 10，再 `op=undo` 恢复为 11 步且第 1 步回到原内容；`op=redo` 等后端分支本身可执行。

**阻断缺陷 1：页面“移动”操作不可用，稳定返回 400。**

- 代码：`src/gui/r04/render.ts:148` 的排序表单 `<input type="hidden" name="op" value="move-up">`；`scripts/gui-run.mjs:1103` 服务端只处理 `op === 'move'`。
- 实测：在默认样本文档页面按表格提交 `op=move-up&from=3&to=2`、`from=3&to=1`、`from=1&to=3`、`from=2&to=1`，全部返回 **400**，正文 `未知的编辑操作。`；所有排序请求都落不到 `moveStep()`，步骤顺序不变。
- 影响：原验收报告 A3 的复验标准明确要求“通过真实浏览器点击完成新增→编辑→删除→移动→撤销→重做→重绑定”；本轮 423 个单测未覆盖这个页面表单值与服务端分支不一致，dsh 的 A3 证据只测了 `add`/空 `rebind`/`edit`，漏了页面“移动”。因此 A3 不能判通过。修复应统一 `op` 值（表单改 `move` 或服务端兼容 `move-up`），并补一条从页面表单提交排序的回归。

**次要缺陷 2：无效画面号未被明确处理。**

- 实际提交 `op=rebind {at=2,frame=999,frame_id=frame_nope}`（样本文档只有 10 个画面）：返回 200，页面把第 2 步显示为“帧 999 · 帧 id frame_nope”，反向定位与画面索引新增“画面 999 → 第 2 步”，没有任何“画面不存在/无效”的拒绝或提示。工单 A3 要求“无效、缺失或已失效的关联对象有明确处理，不得静默指向其他记录”；这里虽未改指别的已有画面，但把不存在的画面号当作有效证据展示，仍不满足“明确处理”。建议按文档可用画面范围校验，或明确标注为无效引用并拒绝写入。

**结论：A3 退回。** 新增/编辑/重绑定/双向索引大部分成立，但核心排序入口坏、无效画面对象未处理，未达到复验标准。

### A4（退回）R06 导出确认与证据一致

已通过的部分（隔离服务 2，配置 `REC2SOP_*`；样本目录 `_lab/rec2sop-bb/run/a4-src`，导出前 22 文件 / 788,090 B）：

- `GET /r06` 返回 **200 / 27,595 B**：三行确认逐行可见（导出对象：SOP 文档本体（步骤与画面索引），不含原始录像与 frames 原始图像；格式与范围：本次只导出一种格式；导出后的处理：写入目标文件，源 SOP 目录、steps.json 与 frames 保持不变，导出结束后核对文件清单与哈希）；页面含导出表单 `POST /api/r06/export`，格式可选项 Markdown/ZIP 包/HTML/PDF，确认勾选框 `required`。
- 四格式逐一点击参数提交 `POST /api/r06/export {confirm=on, format=<fmt>}`：

| 格式 | HTTP | 页面显示退出码 | 产出文件 | 大小 | 本次实跑 sha256（磁盘与页面一致） | 首部魔数 |
| --- | --- | --- | --- | --- | --- | --- |
| md | 200 | 0 | `…\r06-export-b1d764ba\sop.md` | 2,453 B | `9A0FD071D19CB312BDFA3DE15E4F3C342C207F44B8294F908DA1EBBE3BCDB5F1` | `# …` |
| html | 200 | 0 | `…\r06-export-7807718c\sop.html` | 595,600 B | `AD5579E9EB2BD498E48D5F23409747AC806899A4DF01FCB1663305476BDDACF1` | `<!DOCTYP` |
| pdf | 200 | 0 | `…\r06-export-043bc632\sop.pdf` | 695,685 B | `AFA0B3556B84ED18C3B5B4F3CAB5202AB769D3BE235554467CFCE3CEFB39F3CF` | `%PDF-1.4` |
| zip | 200 | 0 | `…\r06-export-9d28d7a6\sop.zip` | 253,266 B | `31C006CAC48BBB59C1C20CDC6831429E102D6418D062FC536C3DA97CAC627181` | `PK` |

- 页面回显的产出文件名、大小、sha256 与磁盘文件独立重算值一致；md/html 的 sha256 与 dsh 留档一致（dsh 用不同样本副本导出的 md 2,513 B 属另一产物；本轮页面真实导出的 md 即 `a4-src` 的 2,453 B）。pdf/zip 大小与 dsh 留档一致但字节哈希不同（PDF/ZIP 含生成时间/归档元数据，非字节级可复现），不作为缺陷，仅说明单次哈希不能当跨轮恒等基线。
- 源 SOP 目录核对：导出前 22 文件 / 788,090 B，四轮导出后仍 22 文件 / 788,090 B；独立对目录逐文件清单+sha256 快照比对 `SOURCE_UNCHANGED=True`。
- 取消/校验：`confirm` 缺失或为空 → **400** `没有勾选确认：未执行导出。`，输出目录数不变；`format=docx` → **400** `未知的导出格式。`，输出目录数不变；未配置服务 1 上 `POST /api/r06/export` 带 `confirm=on` → **409** `未配置导出执行端：拒绝执行，也不会报告成功。`，且页面不渲染导出表单。每次有效 POST 只新增一个输出目录，一次提交只执行一次导出。
- 隐私自相矛盾已修正：页面“隐私确认的绑定状态”把“隐私确认绑定实际发送范围”标为 `未提供`，并新增说明该依赖在本版无法确立；与“实际发送内容与声明一致：未提供”一致。

**未关闭：失败路径与 R-A08 未实跑，页面与卷宗自认“未提供”。**

- 配置执行端后的 `/r06` 页面“失败恢复与‘目标不可写’”小节原文：`未提供  目标文件不可写时保留文档与人工修改（R-A08） — 本版没有实跑这一条，未取得证据`。
- dsh 卷宗 `99-final/OPEN-ISSUES.md` 第 5、6 条：`R-A08「目标文件不可写」本版未实跑，页面写 未提供`、`四格式失败路径 本轮只跑成功路径…未跑"目标不可写"`；`05-R06/evidence/A4-EXPORT-VERIFICATION.md` §6 同样写四格式失败路径本轮未重跑、R-A08 未实跑。
- 原验收报告 A4 复验标准明确要求“对四格式执行正常导出 + 指定失败用例 + R-A08 实跑，记录最终文件路径/哈希与失败前后不变证据”；工单 A4 也要求“覆盖四种导出格式的实际行为”“提供四种格式的复核记录或样例文件”。本轮只完成四格式成功导出与三行确认/取消，未能证明四种格式的失败路径、失败后源目录与既有产物不被破坏、目标不可写时的可恢复行为；故 A4 仍不能关闭。修复后应把页面与卷宗中的“未提供”替换为逐格式失败用例（含失败前后清单/哈希、退出码、错误文本、是否产出）与 R-A08 实跑证据，并说明失败后再次导出成功的条件。

### A5（退回）补交付卷宗与三项补测

卷宗补齐情况：`C:\Users\tzq\Downloads\gui-acceptance\` 中确已出现 `99-final/SUMMARY.md`、`REQUIREMENTS-MATRIX.md`、`P0-CHECKLIST.md`、`OPEN-ISSUES.md`、`DELIVERY.md`、`RESUME.md`、`90-rollback/CHECKPOINTS.md`、`06-Windows/environment.txt`、`06-Windows/regression-matrix.md`、`05-R06/evidence/A4-EXPORT-VERIFICATION.md` 及截图 `05-R06/screenshots/r06-confirm-a4.png`；卷宗覆盖面本身比上一轮完整，这是实质改进。

但 A5 的关闭条件仍未满足：

1. **状态仍写 `COMPLETE`。** `99-final/RESUME.md` 第 9 行仍为 `当前状态：COMPLETE（本地 + gui 已推送）`，同文件第 21 行“尚未完成项”却明确列出 R-A08 与四格式失败路径未做、“三项补测”具体条目待指定等未完成项。原验收报告 A5 复验标准要求“把状态改为真实状态”，工单 A5 要求“报告中不得将未执行项目写成通过”；在存在未执行/未闭环项时写 `COMPLETE` 与事实不符。`SUMMARY.md` 的 A4 摘要也只说“四格式本轮实跑复核”，未在同一摘要中明确失败路径/R-A08 未跑（只在文末“明确不做/未做”提）。
2. **“报告未列出三项补测”的说法不实。** `99-final/OPEN-ISSUES.md` 第 10 条写 `验收报告 §6 的“三项补测” | 报告未明确列出是哪三项 | … A5 已按报告明确的复验步骤（§6 步骤 1–6）执行并逐条留证；未自行猜测测试范围`。但上一轮 `docs/gui-acceptance.md @ 034a4c2` 的 A5“复现/核对”第 3 条直接引用了旧 `RESUME.md` 的未完成项原文：**“四格式正常导出+指定失败用例、R-A08 目标不可写、字面三行确认块”**；§6 复验标准第 5 条又写 **“R06 三行确认、四格式导出、指定失败用例与 R-A08 实跑并核对最终文件哈希”**。三项补测并非“未明确”，dsh 以此为由不逐项执行/逐项记录不成立。
3. **三项补测未逐项做完并留证。** 三行确认与四格式正常导出现在成立；但“指定失败用例”“R-A08 目标不可写”未在页面级实跑（dsh 自述只在 CLI 级做过一次删 frames 的失败实验，且 `RESUME.md` 第 21 行明确写“页面写未提供”），没有按工单 A5 要求对每项记录“测试范围、步骤、预期结果、实际结果、证据位置”。因此不能判 A5 通过。

### A6（通过）测试不污染运行记录

- 干净隔离克隆执行 `npm ci` 与 `npm run verify` 后，检查克隆根目录不存在 `gui-reports/`（`Test-Path` 为 False），`git status --porcelain` 为空。
- 在该状态下用隔离服务启动并访问 `/runs`、`/d04`：页面不含 `s2t03`/`s2t04`；初始 `/d04` 无假记录。
- 代码核对：`scripts/gui-run.mjs` 的 `REPORT_ROOT` 支持 `GUI_REPORT_ROOT` 覆盖；`tests/gui-run.test.ts` 使用临时根目录与前后集合断言，避免再向仓内写测试运行记录。
- 本轮复验自己产生的 `reacc1`、`reaccfail3` 与 `r06-export-*` 均在隔离服务/隔离 `GUI_REPORT_ROOT` 中，仅是复验运行产物；源仓未受影响。

### A7（退回）D02 保留失败原因

- 成功路径已改善：mock 成功运行 `reacc1` 的 API 快照为 `state=completed`、`cliExitCode=0`、`lastError=null`、`stderrTail="note: wrote …codex-compat-report.html"`，不再把正常 `note:` 当成错误。
- **真实失败路径仍未修复（原问题可复现）**：在隔离服务 1 以真实模式提交预检并运行 `runId=reaccfail3`：
  - 预检返回 `ready: true`、`blockers: []`，argv 为 `check --model gpt-5-codex --api-key-env DOUBAO_UNSET_KEY_X --base-url http://127.0.0.1:9/v1 --allow-private --out gui-reports/reaccfail3 --format json,md,html`；`POST /run` 返回 200。
  - 最终 `GET /api/run/reaccfail3`：`state=completed`、`cliExitCode=1`、`scenarioStatus={a:failed,b:failed,c:failed,d:failed,e:failed}`、`counts.requests=5`，但 **`lastError=null`**，`stderrTail` 只有 `note: wrote C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-20261220\gui-reports\reaccfail3\codex-compat-report.html`。
  - 实际报告 `codex-compat-report.json` 里有失败原因：`verdict.level=NOT-READY`、`verdict.incomplete=true`、每个场景 `skippedReason` 为 `the scenario could not be executed: transport: scenario-a/a1-non-stream-text: TypeError: fetch failed (Error: bad port)`（其余场景同类）；但 GUI 没有把它提炼为 `lastError`，D02 也未展示。
  - D02 页面（截图 `doubao-reaccept-shots\d02-reaccfail3.png`）只写“场景 a（失败）：执行侧报告该场景失败；失败阶段与原因见日志。”；生命周期日志只有“进程正常退出（退出码 1）：执行结束，是否通过看结果页判定。”；页底写“执行侧退出码 1：运行结束，但判定低于 --min-level（不代表执行失败）”。用户/复核者在这一页看不到实际失败原因，且“进程正常退出（退出码 1）”“不代表执行失败”与 5 个场景全部失败、NOT-READY 的事实相冲突。
- 根因：新逻辑只在 stderr 中匹配 `/^(error|Error|Traceback|…)/` 的行写入 `lastError`；真实连接失败时 CLI 把错误写进报告 JSON（`scenarios[].skippedReason`），stderr 仍只输出 `note: wrote …html`，所以 `lastError` 永远为 null。dsh 单测用的是“输出路径已存在→exit 2”的合成/特定路径，clap 风格错误行走 stderr 才被捕获，漏掉了原验收报告指向的“真实模式连不上端点”路径。
- 修复要求：不要只依赖 stderr 前缀；在 `absorbReport` 或退出处理中读取报告的 `verdict`/`scenarios[].skippedReason` 等失败证据，生成与运行关联的 `lastError`/失败摘要并在 D02 可读；区分 `cliExitCode=1` 的“判定未通过”与执行传输失败语义，修正“正常退出（退出码 1）”/“不代表执行失败”这类误导文案；补真实故障（坏端点/未设置密钥）与成功两条回归。

## 四、对工单停止点与范围的核对

- 工单要求“全量 verify 退出码 0”：满足（隔离副本 exit 0，45 文件 / 423 用例）。
- 工单要求“最终 push `gui` 即停，不得动 main/发布/tag”：`gui` 已到 `1d58b3a`，`main` 仍 `ae5b880`，未发现合并 main、发布或 tag 操作；停点遵守。
- 工单要求“仅处理 A1–A7，不重构无关模块”：提交范围 13 文件 +616/−52，集中在 GUI 脚本/视图/测试与文档，未见 CLI 判定逻辑或断言注册表改动。
- 但工单总目标“A1–A7 全部关闭”未达到：A3/A4/A5/A7 四项仍退回（详见上节）。另 `OPEN-ISSUES.md` 中 P0-07 原文/豁免、R 系列建仓位置书面批准、R05/D05 边界、npm token、rec2sop PDF emoji 作者侧等未决项仍无总工书面裁决，本报告不替总工裁决，仅确认它们未被 dsh 单方写成通过（但 RESUME 的 `COMPLETE` 与之矛盾，见 A5）。

## 五、返工最小清单（供 dsh 下一轮）

1. **A3**：把排序表单 `op` 与服务端统一（建议表单 `value="move"`，或服务端兼容 `move-up`），补“页面表单提交 from/to 改变步骤顺序”的回归测试；修复无效画面号重绑定（按样本文档实际画面范围拒绝或明确标记无效），补 1–500 步边界与 legacy/refined/共享帧提示的页面级证据。
2. **A4**：执行并记录四格式的失败路径与 R-A08“目标文件不可写”页面级实跑：每项记录测试范围、步骤、预期、实际、证据位置、失败前后源目录文件清单/哈希、退出码、错误摘要、是否有残留；把 `/r06` 的 `未提供` 改为实测结果；修复后展示再次导出成功条件。
3. **A5**：把 `RESUME.md` 状态改为真实未完成/待复验（不得写 `COMPLETE`），删除“报告未明确列出三项补测”的不实表述，按原报告 A5/§6 的三项补测逐项执行并逐项留证；同步修正 `SUMMARY.md`、`DELIVERY.md`、`REQUIREMENTS-MATRIX.md`、`OPEN-ISSUES.md` 的状态口径。
4. **A7**：按真实失败路径（`baseUrl=127.0.0.1:9`、未设置密钥 env、5 场景全失败）补齐 `lastError`/D02 可见原因；不要只靠 stderr 正则；修正退出码 1 的“正常退出/不代表执行失败”文案；补成功+真实失败回归测试。

## 六、复验证据位置（本机，仅供总工复核）

- 隔离副本：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-20261220`
- 全量 verify 日志：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-verify.txt`（45 文件 / 423 用例，exit 0）
- 隔离服务日志：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-server.log`（60931）与 `doubao-gui-reaccept-r06server.log`（60932）
- HTTP/DOM 证据：`C:\Users\tzq\AppData\Local\Temp\doubao-reaccept-http\`（`r02.html`、`r03.html`、`r04.html`、`r06.html`/`r06-configured.html`、`r06-export-result-{md,html,pdf,zip}.html`、`a1-report-reacc1.html`、`d02-reaccfail3.html` 等）
- 截图证据：`C:\Users\tzq\AppData\Local\Temp\doubao-reaccept-shots\`（`d03-dynamic-reacc1.png`、`d03-static.png`、`d02-reaccfail3.png`、`r02.png`、`r03.png`、`r04.png`、`r06.png`）
- A4 独立导出件：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-r06reports\r06-export-*\sop.*`（及对应页面结果 HTML）
- dsh 卷宗：`C:\Users\tzq\Downloads\gui-acceptance\`（本轮更新于 07:28–07:34）

## 七、验收方边界声明

- 本次复验只读被验仓库代码与配置；除本报告 `docs/gui-acceptance.md` 外未修改被验仓库任何受跟踪文件。
- 复验期间的运行记录、导出件、截图均写入隔离副本或临时目录，未写入源仓 `gui-reports/`，未触碰远端 `main`、未发布、未打 tag。
- 本结论对应 `gui @ 1d58b3abb33a85e3fffb529793237272bb4a6d64`；若此后 `gui` 出现新提交，本结论仅作为该指纹的复验记录，不自动约束新指纹，需按新指纹重新复验。