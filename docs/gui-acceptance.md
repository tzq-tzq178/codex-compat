# GUI 第二轮返工复验报告（A3/A4/A5/A7 · 豆包独立验收）

- 复验日期：2026-12-20（Asia/Shanghai）
- 复验方：豆包（总验收方）
- 被验对象：`tzq-tzq178/codex-compat` 远端 `gui` 分支
- 被验指纹：`gui @ 44736eca9f232bf891189bf6d8639f10ecf2fc21`（`fix(gui): rework the four items the re-acceptance returned (A3/A4/A5/A7)`，父提交 `27922b8`）
- 基线/范围：`main @ ae5b8804d7241ab785e93b5e5875cb015b639f19`（未动）；冻结工单、六阶段工单及 `workorder-dsh-gui-fix-a1a7-v2.md`；上一轮复验报告 `docs/gui-acceptance.md @ 27922b832a288705f8891eb8ecfa95f329314200`
- 复验方式：全新隔离克隆（从远端 `gui` 取 44736ec）+ 独立 `npm ci` / `npm run verify` + 3 台隔离 GUI 服务（已配置完整样本、已配置缺关键帧样本、未配置执行端）+ 实际 HTTP 表单/API 走查 + Edge 无头截图 + 只读卷宗与 Git 核对；未修改被验代码与配置

## 一、结论

**退回修订（不通过）。**

本轮相较上一轮有实质进展：**A3、A4、A7 的原阻断缺陷已在真实运行路径关闭；A1、A2、A6 回归通过。但 A5 未达到关闭条件**——卷宗仍在多处把已执行的 R-A08、四格式失败路径写成“未跑/未提供”，`RESUME.md` 仍写 `COMPLETE`，且“三项补测”的记录缺少逐项明确的“预期结果”字段。该问题属于文档/卷宗口径修订，不需改代码，但按工单 A5 与上一轮报告返工清单不能判通过。

| 项 | 结论 | 一句话依据 |
| --- | --- | --- |
| A1 | **通过**（回归） | mock 运行 `reacc2ok` completed / exit 0 / 5/5 done；`/report/reacc2ok` 200，完整 HTML 壳与内联样式，无 `<script>`、无死控件 |
| A2 | **通过**（回归） | `/r02`、`/r03` 静态边界横幅在；无“已保存/已更新/保存成功/已持久化”；直接 `POST confirm` 返回 409，页面仍停在等待确认 |
| A3 | **通过**（原退回项关闭） | 页面排序表单 `value="move"`，`move 3→1` 303 且顺序改变、无“未知的编辑操作”；`move 1→10` 303；`rebind frame=999` 303 拒绝写入且不出现 `画面 999`/`frame_nope`；合法重绑定与 add/delete/undo/redo 正常 |
| A4 | **通过**（原退回项关闭） | 四格式成功导出 200、磁盘与页面哈希一致、源目录 22 文件/788,090 B 未变；缺关键帧四格式均退出码 2 失败结果页、无产出、源目录不变；R-A08 关写权限→500 EPERM，恢复→200 且 md 哈希与首次一致；页面失败表与 R-A08“已确立”已呈现 |
| A5 | **退回**（唯一未关闭项） | `RESUME.md:9` 仍写 `COMPLETE`，`:25` 仍列三项补测为剩余项；`SUMMARY.md:26`、`OPEN-ISSUES.md` #1、`P0-CHECKLIST.md:20/25`、`A4-EXPORT-VERIFICATION.md` §6 仍写 R-A08/失败路径“未跑/未提供”；`A4-FAILURE-PATHS.md` 未给三项补测逐项单列“预期结果” |
| A6 | **通过**（回归） | 干净克隆 `npm run verify` 后 `git status --porcelain` 为空、`gui-reports/` 下 0 个文件；首次访问 `/runs`、`/d04` 无 `s2t03`/`s2t04` |
| A7 | **通过**（原退回项关闭） | 真实失败 `reacc2fail`：completed / exit 1 / a–e 全 failed / requests 5；`lastError` 非空且为报告摘要（NOT-READY、5 场景失败、`TypeError: fetch failed (Error: bad port)`），D02 显示“失败原因”“执行层面的失败”，不再出现“不代表执行失败”；成功 mock 运行 `lastError=null` |

## 二、复验指纹与环境

| 项 | 值 |
| --- | --- |
| 复验前远端 `gui` | `44736eca9f232bf891189bf6d8639f10ecf2fc21` |
| 复验前远端 `main` | `ae5b8804d7241ab785e93b5e5875cb015b639f19`（未动） |
| 隔离副本 | `C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-44736ec`（branch `gui`，起点 `44736ec`，远端克隆） |
| 全量验证 | `npm ci` exit 0（243 packages）；`npm run verify` exit 0；45 Test Files / 427 Tests 全过；覆盖率 89.14% statements / 79.44% branches / 95.44% functions；`git status --porcelain` 为空 |
| 隔离运行数据 | `C:\Users\tzq\AppData\Local\Temp\doubao-gui-accept2-data`（含 `src`、`noframes`、`reports`、`reports-noframes`、`reports-unconf`，与源仓隔离） |
| 隔离服务 | 端口 62052（已配置完整样本）、55471（已配置缺关键帧样本）、62858（未配置执行端），验证后均已停止 |
| 代码改动范围 | `27922b8..44736ec`：12 文件，+304/−17（`scripts/gui-run.mjs`、D02/R04/R06 视图与渲染、R06 CSS/夹具、2 个测试文件、`docs/gui-fix-a1a7.md`）；与二轮交付说明清单一致 |
| 两仓状态 | `codex-compat` 源仓 HEAD=`44736ec` 工作树干净；`rec2sop-7c1699f 建仓` HEAD=`30387ed` 工作树 0 变更 |

复验完成后再次核对远端：`refs/heads/gui = 44736ec…`、`refs/heads/main = ae5b880…`；未合并 main、未发布、未打 tag；本报告提交仅新增本文件。

## 三、逐项核对

### A1（通过，回归）D03 动态报告页

- mock 预检 `mode=mock&mockScenario=pass&runId=reacc2ok` 返回 `ready:true, blockers:[]`；`POST /run` 303。
- 终态：`state=completed`、`cliExitCode=0`、`lastError=null`、`scenarioStatus={a..e: done}`。
- `GET /report/reacc2ok`：HTTP 200，59,489 B，以 `<!DOCTYPE html>` 开头，含 `<style>`，不含 `<script>`，不含 `sample-select` 或 `id="sample"` 死控件。A1 未见回归。

### A2（通过，回归）R02/R03 静态边界与确认停点

- `GET /r02`、`GET /r03` 均含“静态边界：本页数据来自演示种子（demo/recording.mp4）…不落盘、不外发、不调用模型。”；检索“已保存/已更新/保存成功/已持久化”命中 0。
- `POST /api/r02/op {op=confirm}` → HTTP 409，正文：`确认被拒绝：隐私缺陷未关闭且无法确认真实发送副本：正式外发路径不得作为已通过隐私验收的功能交付`；随后 `/r02` 仍为“预览完成，等待确认”，无“已确认，等待开始处理”。

### A3（通过，原退回项关闭）R04 编辑、排序、重绑定

- 页面渲染：`GET /r04` 200，含 `<input type="hidden" name="op" value="move">`，不再含 `value="move-up"`；10 张步骤卡 `id="step-1..10"` 与画面索引在。
- 排序实跑：`POST /api/r04/op {op=move, from=3, to=1}` → **303**；随后 `/r04` 第 1 步为“画面 3”，页面无“未知的编辑操作”；`move from=1 to=10` → **303** 且无错误。
- 越界重绑定：`POST {op=rebind, at=2, frame=999, frame_id=frame_nope}` → **303**；页面出现 `画面号 999 不在本文档的有效画面范围` 拒绝文案；第 2 步证据仍为“帧 1 · 帧 id frame_0001”，页面不含 `画面 999`、`frame_nope`，也未改指其他已有画面。
- 有效重绑定：`POST {op=rebind, at=2, frame=7, frame_id=frame_x}` → **303**；第 2 步证据变为“帧 7 · 帧 id frame_x · 时间 未提供”。
- 结构操作回归：`add` → 11 步、`delete` → 10、`undo` → 11、`redo` → 10，四步均 303。新增断言（页面 `value="move"`、move 303、frame=999 拒写）已在 427 用例中通过。

### A4（通过，原退回项关闭）R06 四格式、失败路径、R-A08

**环境**：隔离服务 62052，`REC2SOP_PYTHON=…\venv\Scripts\python.exe`、`REC2SOP_ROOT=…\rec2sop-bb\repo`、`REC2SOP_EXPORT_SAMPLE=…\doubao-gui-accept2-data\src`（22 文件 / 788,090 B）、`GUI_REPORT_ROOT=…\reports`。

1. **四格式正常导出（页面入口，`POST /api/r06/export`）**

| 格式 | HTTP | 页面退出码 | 产出（独立目录） | 字节 | 本次实跑 sha256（页面与磁盘一致） | 首部魔数 |
| --- | --- | --- | --- | --- | --- | --- |
| md | 200 | 0 | `r06-export-*/sop.md` | 2,453 | `9A0FD071D19CB312BDFA3DE15E4F3C342C207F44B8294F908DA1EBBE3BCDB5F1` | `#` |
| html | 200 | 0 | `…/sop.html` | 595,600 | `AD5579E9EB2BD498E48D5F23409747AC806899A4DF01FCB1663305476BDDACF1` | `<!DOCTYPE` |
| pdf | 200 | 0 | `…/sop.pdf` | 695,685 | `254E82A01280E13518723CCB8360B4275A2384D672417A0473B80084CA901A8F` | `%PDF-1.4` |
| zip | 200 | 0 | `…/sop.zip` | 253,266 | `8380442AEBDD425E8092DEAAA61E297E9D8308B55A5BE7E7084C67D41273A1E9` | `PK` |

- 每次有效 POST 只新增 1 个输出目录；页面回显文件名、大小、sha256 与磁盘重算一致；四轮后源目录仍 22 文件 / 788,090 B，独立逐文件清单+sha256 快照比对 `SOURCE_UNCHANGED=True`。
- PDF/ZIP 因内嵌生成时间哈希逐次不同（本次与 dsh 留档体积一致、字节哈希不同），已在页面/夹具按实测说明“体积稳定、哈希不逐字节稳定”，不作为缺陷。

2. **取消、非法格式与未配置端**：`confirm` 缺失或为空 → 400 `没有勾选确认：未执行导出。`，输出目录数不变；`format=docx` → 400 `未知的导出格式。`；隔离服务 62858 未配置执行端时 `/r06` 不渲染导出表单，带 `confirm=on` POST → 409 `未配置导出执行端：拒绝执行，也不会报告成功。`

3. **四格式失败路径（缺关键帧样本，12 文件 / 456,748 B）**：隔离服务 55471 下 md/html/pdf/zip 各一次 POST 均 HTTP 200（失败结果页），页面显示 `退出码：2` 与 CLI 原因 `error: no keyframes in <path> (intermediates deleted? re-run rec2sop on the recording to regenerate them)`，`产出文件：未产出`、`（未改动）`；四次各新建一个空输出目录、无产出文件；源目录前后逐文件哈希比对 `NOFRAMES_SOURCE_UNCHANGED=True`。

4. **R-A08 目标不可写**：在隔离 `reports` 目录执行 `icacls ... /deny tzq:(W)` 后发 `confirm=on&format=md` → **HTTP 500**，正文 `EPERM: operation not permitted, mkdir '…\r06-export-3ae5d572'`，无成功假象；`icacls ... /remove:d tzq` 恢复后同一请求 → **HTTP 200**，产出 `sop.md` 2,453 B，sha256 `9A0FD071…` 与首次导出一致；源目录仍不变。裸 500 响应形态已由 dsh 登记在 `OPEN-ISSUES.md` #12（范围外观察，本轮不据此判缺陷）。

5. **页面呈现（截图核对）**：`GET /r06` 31,384 B，三行确认（导出对象/格式与范围/导出后的处理）逐行可见，含格式下拉、`required` 确认框、导出按钮；“实际跑过的失败路径（预期 vs 实际）”表 4 行完整（缺关键帧、R-A08、未勾选取消、失败后恢复）；“失败恢复与‘目标不可写’”中 R-A08 显示 **已确立**，原“本版没有实跑”句已消失；页面无 `未提供 目标文件不可写`。截图 `r06-tall.png`（1440×3800）与 `r06-800.png`（800 宽）已走查，信息可见；窄屏长表格横向延伸但可横向滚动，无遮挡关键操作。

### A5（退回，未关闭）交付卷宗与三项补测

**已改进的部分**：
- `99-final/` 新增/更新了卷宗；`OPEN-ISSUES.md` #5/#6/#10 已改为三项补测已实跑/已更正（#10 不再称“报告未明确列出”）；新增 #12 裸 500 观察。
- `05-R06/evidence/A4-FAILURE-PATHS.md` 已记录四格式成功、缺关键帧失败、R-A08、取消四类实跑，附结果与证据路径；本轮独立复验确认其结论与实测一致。
- `99-final/DELIVERY.md` 第二轮节的 12 文件改动清单、验证与推送记录与实际 `27922b8..44736ec` diff 一致。

**仍未满足的关闭条件**：
1. **状态仍写 `COMPLETE`，且自相矛盾**：`99-final/RESUME.md` 第 9 行仍为 `当前状态：COMPLETE（本轮已推送 gui，等待豆包复验）`；同文件 A5 对照行却称“本文件状态改为实际进行中”。上一轮报告返工清单第 3 条明确要求“把 `RESUME.md` 状态改为真实未完成/待复验（不得写 `COMPLETE`）”，仍未执行。另 `RESUME.md` 第 25 行“剩余可独立执行项”仍列“上述 §B.10#6 / R-A08 / 三行确认三项补测”，与第 21 行“三项补测已…逐项执行”直接冲突。
2. **同一卷宗多处仍把已执行项写成未执行/未提供**：
   - `99-final/SUMMARY.md` 第 26 行（“明确不做／未做”）：`R-A08"目标不可写"与四格式失败路径：本轮未跑，页面写"未提供"。`
   - `99-final/OPEN-ISSUES.md` 第 5 行 #1：`…R-A08 未跑…`，与同文件第 9 行 #5 “已实跑…已确立”冲突。
   - `99-final/P0-CHECKLIST.md` 第 20 行 `未跑的失败路径写"未提供"`、第 25 行 `R-A08 未跑`，与同卷第 9 行/现状冲突。
   - `05-R06/evidence/A4-EXPORT-VERIFICATION.md` §6 仍写：`四格式的失败路径（目标不可写）本轮未重跑；该条仍为 未提供（R-A08 未实跑）`。新证据文件存在，但旧证据文件未同步，读者无法确定哪个是当前版本。
   - `DELIVERY.md` 顶部“分支与提交/卷宗位置/豆包复验建议”仍是第一轮 `60bbbfb/1d58b3a` 口径、`OPEN-ISSUES.md` 写“11 条”；虽在文末追加第二轮节，但首部未标明历史/当前，易误读。
3. **三项补测未逐项单列“预期结果”**：工单 A5 要求每项记录“测试范围、步骤、预期结果、实际结果及证据位置”。`05-R06/evidence/A4-FAILURE-PATHS.md` 有范围、操作/步骤、实际结果、证据路径，但三张表没有“预期结果”列或逐项预期句（R06 页面的失败表有预期 vs 实际，卷宗正文未对应补齐）。

**A5 复验标准（关闭条件）**：仅改文档/卷宗即可。把 `RESUME.md`、`SUMMARY.md`、`DELIVERY.md`、`OPEN-ISSUES.md`、`P0-CHECKLIST.md`、`A4-EXPORT-VERIFICATION.md` 的当前状态统一为“第二轮返工完成、等待豆包复验（或按真实状态，不得写 COMPLETE）”，清理/明确标注所有旧“R-A08 未跑/未提供”语句为第一轮历史（不可与现状混放）；在 `A4-FAILURE-PATHS.md` 为三项补测逐项补“预期结果”字段；重新 push `gui` 后按新指纹复核。本轮代码/功能无需因 A5 再改。

### A6（通过，回归）测试不污染运行记录

- 干净隔离克隆 `npm run verify` 后：`git status --porcelain` 为空，`gui-reports/` 下 0 个文件、无 `s2t03`/`s2t04`。说明：`gui-runs-history.test.ts` 会在 `gui-reports/` 临时创建并在 `afterAll` 清理 3 个合成记录，留下一个空目录；本轮未发现记录文件残留，属轻微观察项，不构成阻断。
- 在该干净状态默认配置启动服务（端口从 banner 读取）后 `GET /runs`、`GET /d04` 均 200，页面不含 `s2t03`/`s2t04`。
- 本轮复验产生的 `reacc2ok`、`reacc2fail`、`r06-export-*` 均落在隔离 `GUI_REPORT_ROOT`/独立数据目录，未触碰源仓运行记录。

### A7（通过，原退回项关闭）D02 保留真实失败原因

- **真实失败路径**（隔离服务 62052）：预检 `mode=real&baseUrl=http://127.0.0.1:9/v1&apiKeyEnv=A7_UNSET_KEY_X&allowPrivate=on&runId=reacc2fail` → 200 `ready:true, blockers:[]`；`POST /run` 303。
- 终态 `GET /api/run/reacc2fail`：`state=completed`、`cliExitCode=1`、`scenarioStatus={a..e: failed}`、`counts.requests=5`、`stderrTail` 仅 `note: wrote …codex-compat-report.html`；**`lastError=执行未通过（退出码 1）：判定 NOT-READY；本次运行未完成：部分场景没有执行；5 个场景失败（a、b、c、d、e）；原因：a：the scenario could not be executed: transport: scenario-a/a1-non-stream-text: TypeError: fetch failed (Error: bad port)`**。失败原因来自运行报告而非 stderr 末行，且与 5 场景失败一致。
- D02 页面 `/run/reacc2fail`：含“失败原因”面板与摘要全文，场景行提示“原因见本页的失败摘要”；含“执行层面的失败”；不再含“不代表执行失败”与旧“进程正常退出（退出码 1）”。截图 `d02-fail.png` 已核对。
- 成功路径回归：mock `reacc2ok` `state=completed`、`cliExitCode=0`、`lastError=null`，D02 不显示失败摘要。

## 四、范围与 Git 核对

- 相对 `main @ ae5b880` 全量 GUI diff 共 78 文件 / +18,953/−5，为六阶段 GUI + A1–A7 两轮修订；`27922b8..44736ec` 仅 12 个文件（上述脚本/视图/渲染/夹具/测试/文档），未见 CLI 判定逻辑、注册表、依赖或配置改动，未见 D05 实施、R04 越过收缩范围、R05 开放。
- 本轮两仓：`codex-compat` 源仓 `gui @ 44736ec` 干净（仅本报告提交写入）；`rec2sop-7c1699f 建仓` `30387ed` 工作树未改。
- 远端 `main` 保持 `ae5b880`；只操作 `gui`；未 force push、未发布、未打 tag。

## 五、验收指纹、未验证项与证据位置

- **验收指纹**：`gui @ 44736eca9f232bf891189bf6d8639f10ecf2fc21`。若此后远端 `gui` 出现新提交，本报告仅对该指纹有效。
- **未验证/边界项**：未做真实鼠标逐点击（使用真实 HTTP 表单/API 提交 + Edge 无头页面截图）；PDF/ZIP 内部元素一致性未逐项核对（沿用既有登记）；P0-07 原文/豁免、R 系列建在本仓的书面批准、R05 生成并合并、D05 基线、npm token 吊销、H API 现场工件、rec2sop PDF emoji 作者侧修复等仍由总工/外部责任方裁决，本报告不代裁；`OPEN-ISSUES.md` #12 裸 500 响应形态为范围外观察。
- **证据位置**：
  - 隔离克隆：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-44736ec`
  - 全量日志：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept2-npmci.txt`、`doubao-gui-reaccept2-verify.txt`
  - HTTP/DOM 证据：`C:\Users\tzq\AppData\Local\Temp\doubao-reaccept2-http\`（`r06.html`、`r06-{md,html,pdf,zip}.html`、`r06-cancel.txt`、`r06-ra08-denied.html`、`r06-ra08-recovered.html`、`r06-noframes-{md,html,pdf,zip}.html`、`r04-before.html`、`r04-after-move.html`、`r04-after-bad-rebind.html`、`a7-precheck.json`、`a7-run.json`、`a7-d02.html`、`ok-report.html`、`r02-after.html` 等）
  - 截图：`C:\Users\tzq\AppData\Local\Temp\doubao-reaccept2-shots\`（`r06-tall.png`、`r06-800.png`、`d02-fail.png`、`r04.png`）
  - 隔离运行数据与导出件：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-accept2-data\`（`src-before/after-all.txt`、`noframes-before/after.txt`、`reports\`、`reports-noframes\`）
  - 只读卷宗：`C:\Users\tzq\Downloads\gui-acceptance\`

## 六、验收方边界声明

- 本次复验只读被验仓库与卷宗；除本报告 `docs/gui-acceptance.md` 外未修改被验仓库受跟踪文件，未修改 `rec2sop-7c1699f 建仓`，未删除/覆盖 dsh 文件。
- 复验运行产物、导出件、截图均写入临时隔离目录；撰写报告时仅向 `gui` 分支提交本报告并 push；未触碰 `main`，未发布、未打 tag。