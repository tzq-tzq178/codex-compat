# GUI 总验收报告（第三轮 A5 卷宗复核 · 豆包独立验收）

- 验收日期：2026-12-20（Asia/Shanghai）
- 验收方：豆包（总验收方）
- 被验对象：`tzq-tzq178/codex-compat` 远端 `gui` 分支
- **验收指纹：`gui @ 7f02dbbf021269ebf0e5b70bf5c3d33396747507`**（`docs(gui): close the A5 dossier findings (documentation only)`，父提交 `86a1cea`）
- 等价代码指纹：`44736eca9f232bf891189bf6d8639f10ecf2fc21`（`7f02dbb` 相对 `44736ec` 只改文档，代码、测试、配置、夹具零差异）
- 基线/范围：`main @ ae5b8804d7241ab785e93b5e5875cb015b639f19`（未动）；冻结工单、六阶段工单、`workorder-dsh-gui-fix-a1a7-v2.md` 及上一轮复验报告 `docs/gui-acceptance.md @ 86a1cea`；D05 冻结不实施、R04 仅收缩范围、R05 未开放
- 验收方式：完整复核 `86a1cea..7f02dbb` 与 `44736ec..7f02dbb` 的 Git 差异；在隔离克隆检出 `7f02dbb` 复跑 `npm run verify`；逐文件只读复核更新后的 `gui-acceptance/` 卷宗；A1–A4、A6、A7 的现场运行证据沿用 44736ec 同一代码在隔离副本中的实测（`7f02dbb` 未改一行代码）；未修改被验代码与配置

## 一、结论

**通过。A1–A7 全部关闭，GUI 总验收通过。**

上轮唯一退回项 **A5 已关闭**：`gui-acceptance/` 卷宗已统一改为“二轮返工完成，等待豆包复验（不写 COMPLETE）”，`RESUME.md` 剩余项清空，三处旧口径均明确标注为第一轮历史并指向第二轮实测证据，三项补测在 `A4-FAILURE-PATHS.md` 逐项补齐“测试范围 / 步骤 / 预期结果 / 实际结果 / 证据位置”。仓库侧 `7f02dbb` 仅新增 `docs/gui-fix-a1a7.md` §9（+17/−1），代码与已逐项现场复验的 `44736ec` 完全一致，`npm run verify` 在 `7f02dbb` 隔离副本复跑 exit 0（45 文件 / 427 用例）。

| 项 | 结论 | 一句话依据 |
| --- | --- | --- |
| A1 | **通过**（回归） | mock 运行 `reacc2ok` completed / exit 0 / 5/5 done；`/report/reacc2ok` 200，完整 HTML 壳与内联样式，无 `<script>`、无死控件 |
| A2 | **通过**（回归） | `/r02`、`/r03` 静态边界横幅在；无“已保存/已更新/保存成功/已持久化”；直接 `POST confirm` 返回 409，页面仍停在等待确认 |
| A3 | **通过** | 页面排序表单 `value="move"`，`move 3→1` 303 且顺序改变、无“未知的编辑操作”；`move 1→10` 303；`rebind frame=999` 303 拒绝写入且不出现 `画面 999`/`frame_nope`；合法重绑定与 add/delete/undo/redo 正常 |
| A4 | **通过** | 四格式成功导出 200、磁盘与页面哈希一致、源目录 22 文件/788,090 B 未变；缺关键帧四格式均退出码 2 失败结果页、无产出、源目录不变；R-A08 关写权限→500 EPERM，恢复→200 且 md 哈希与首次一致；页面失败表与 R-A08“已确立”已呈现 |
| A5 | **通过**（原退回项关闭） | `RESUME.md` 状态为待复验、剩余项为无；`SUMMARY/OPEN-ISSUES/P0-CHECKLIST/A4-EXPORT-VERIFICATION` 旧口径均标第一轮历史并指向第二轮证据；`A4-FAILURE-PATHS.md` 三项补测逐项含范围/步骤/预期/实际/证据位置；`docs/gui-fix-a1a7.md` §9 记录该轮仅文档修订 |
| A6 | **通过**（回归） | `7f02dbb` 隔离副本 `npm run verify` 后 `git status --porcelain` 为空、`gui-reports/` 下 0 个文件；首次访问 `/runs`、`/d04` 无 `s2t03`/`s2t04` |
| A7 | **通过** | 真实失败 `reacc2fail`：completed / exit 1 / a–e 全 failed / requests 5；`lastError` 为报告摘要（NOT-READY、5 场景失败、`TypeError: fetch failed (Error: bad port)`），D02 显示“失败原因”“执行层面的失败”，成功 mock 运行 `lastError=null` |

## 二、验收指纹与环境

| 项 | 值 |
| --- | --- |
| 验收前远端 `gui` | `7f02dbbf021269ebf0e5b70bf5c3d33396747507` |
| 验收前远端 `main` | `ae5b8804d7241ab785e93b5e5875cb015b639f19`（未动） |
| 提交链 | `27922b8 → 44736ec（代码修订）→ 86a1cea（豆包二轮复验报告）→ 7f02dbb（dsh A5 卷宗文档修复）` |
| 隔离副本 | `C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-44736ec`（branch `gui`，当前检出 `7f02dbb`，远端克隆） |
| 7f02dbb 全量验证 | `npm run verify` **exit 0**；`npx vitest run` **45 Test Files / 427 Tests 全过**；覆盖率 89.14% statements / 79.44% branches / 95.44% functions；验证后 `git status --porcelain` 为空、`gui-reports/` 文件数 0 |
| 隔离运行数据 | `C:\Users\tzq\AppData\Local\Temp\doubao-gui-accept2-data`（含 `src`、`noframes`、`reports`、`reports-noframes`、`reports-unconf`，与源仓隔离） |
| 隔离服务（44736ec 实测） | 端口 62052（已配置完整样本）、55471（已配置缺关键帧样本）、62858（未配置执行端），验证后均已停止 |
| 7f02dbb 改动范围 | 相对 `44736ec` 仅 `docs/gui-fix-a1a7.md`（+17/−1）与上轮本报告 `docs/gui-acceptance.md`；相对 `86a1cea` 仅 `docs/gui-fix-a1a7.md`；相对 `main @ ae5b880` 共 78 文件 / +18,946/−5 |
| 两仓状态 | `codex-compat` 源仓 HEAD=`7f02dbb` 工作树干净（本报告提交仅在隔离克隆进行）；`rec2sop-7c1699f 建仓` HEAD=`30387ed` 工作树 0 变更 |

验收期间远端保持 `gui = 7f02dbb…`、`main = ae5b880…`；未合并 main、未发布、未打 tag；本报告作为单独文档提交追加在 `gui` 分支，不改代码。

## 三、逐项核对

### A1（通过，回归）D03 动态报告页

- mock 预检 `mode=mock&mockScenario=pass&runId=reacc2ok` 返回 `ready:true, blockers:[]`；`POST /run` 303。
- 终态：`state=completed`、`cliExitCode=0`、`lastError=null`、`scenarioStatus={a..e: done}`。
- `GET /report/reacc2ok`：HTTP 200，59,489 B，以 `<!DOCTYPE html>` 开头，含 `<style>`，不含 `<script>`，不含 `sample-select` 或 `id="sample"` 死控件。A1 未见回归。

### A2（通过，回归）R02/R03 静态边界与确认停点

- `GET /r02`、`GET /r03` 均含“静态边界：本页数据来自演示种子（demo/recording.mp4）…不落盘、不外发、不调用模型。”；检索“已保存/已更新/保存成功/已持久化”命中 0。
- `POST /api/r02/op {op=confirm}` → HTTP 409，正文：`确认被拒绝：隐私缺陷未关闭且无法确认真实发送副本：正式外发路径不得作为已通过隐私验收的功能交付`；随后 `/r02` 仍为“预览完成，等待确认”，无“已确认，等待开始处理”。

### A3（通过）R04 编辑、排序、重绑定

- 页面渲染：`GET /r04` 200，含 `<input type="hidden" name="op" value="move">`，不再含 `value="move-up"`；10 张步骤卡 `id="step-1..10"` 与画面索引在。
- 排序实跑：`POST /api/r04/op {op=move, from=3, to=1}` → **303**；随后 `/r04` 第 1 步为“画面 3”，页面无“未知的编辑操作”；`move from=1 to=10` → **303** 且无错误。
- 越界重绑定：`POST {op=rebind, at=2, frame=999, frame_id=frame_nope}` → **303**；页面出现 `画面号 999 不在本文档的有效画面范围` 拒绝文案；第 2 步证据仍为“帧 1 · 帧 id frame_0001”，页面不含 `画面 999`、`frame_nope`，也未改指其他已有画面。
- 有效重绑定：`POST {op=rebind, at=2, frame=7, frame_id=frame_x}` → **303**；第 2 步证据变为“帧 7 · 帧 id frame_x · 时间 未提供”。
- 结构操作回归：`add` → 11 步、`delete` → 10、`undo` → 11、`redo` → 10，四步均 303。新增断言（页面 `value="move"`、move 303、frame=999 拒写）已在 427 用例中通过。

### A4（通过）R06 四格式、失败路径、R-A08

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

### A5（通过，原退回项关闭）交付卷宗与三项补测

依据 `workorder-dsh-gui-fix-a1a7-v2.md` 对 A5 的完成标准，逐项只读核对 `C:\Users\tzq\Downloads\gui-acceptance\`（2026-12-20 08:29–08:37 更新）与 `7f02dbb` 的 `docs/gui-fix-a1a7.md` §9：

1. **状态与剩余项不再自相矛盾**
   - `99-final/RESUME.md:9`：`当前状态：二轮返工完成，等待豆包复验（不写 COMPLETE）`；`RESUME.md` 末尾新增“A5 卷宗清理（第三轮）”节记录 `7f02dbb`。
   - `RESUME.md` “剩余可独立执行项：无（阶段6 已完成，见 `06-Windows/ACCEPTANCE.md`；§B.10#6 / R-A08 / 三行确认三项补测已全部实跑，见 `05-R06/evidence/A4-FAILURE-PATHS.md`）”。
2. **旧口径均明确归为第一轮历史并指向第二轮证据**
   - `99-final/SUMMARY.md:26`：拆分为“第一轮未跑（该轮页面写‘未提供’）；第二轮已实跑（页面入口四格式失败结果页 + R-A08 关闭/恢复写权限），证据 `05-R06/evidence/A4-FAILURE-PATHS.md`”；第二轮表的表前说明写明左列为第一轮复验历史记录。
   - `99-final/OPEN-ISSUES.md`：#1 已改为“导出恢复已用 A4 的‘源 SOP 不变 + 四格式复核 + R-A08 已实跑’如实登记”；#5 记 R-A08 已实跑、恢复后 200 且哈希与首次一致；#6 记四格式失败路径已实跑；#10 已更正“报告未明确列出”的不实表述；共 12 条（含 #12 裸 500 观察），与 `DELIVERY.md` 描述一致。
   - `99-final/P0-CHECKLIST.md`：P0-X2 改为“失败路径亦已实跑并单列（第一轮曾写‘未提供’，本轮已清理）”；P0-07 注记“相关导出恢复的现状已用 A4 证据如实登记（源 SOP 不变、四格式复核、R-A08 已实跑，见 `05-R06/evidence/a4-failures/`）”。
   - `05-R06/evidence/A4-EXPORT-VERIFICATION.md` §6 已标“**（第一轮，历史）** 四格式的失败路径（目标不可写）本轮未重跑；该条当时为 `未提供`（R-A08 未实跑）”，并紧接“**第二轮已实跑**：见 `05-R06/evidence/A4-FAILURE-PATHS.md` 与 `a4-failures/`（关闭写权限 → HTTP 500 `EPERM`；恢复权限 → HTTP 200 且哈希与首次一致）”。
   - `99-final/DELIVERY.md` 顶部提交表已将第一轮 `60bbbfb`/`1d58b3a` 标为“第一轮，历史”，当前尖端写 `44736ec` 并注明其后为 A5 卷宗清理提交、远端 `gui` 以最新提交为准；第二轮节含 12 文件改动清单、A1–A7 对照表、验证与推送记录，与 `27922b8..44736ec` 实际 diff 一致。
   - `99-final/REQUIREMENTS-MATRIX.md`、`90-rollback/CHECKPOINTS.md` 的第二轮表前均写明“左列‘退回要点’为第一轮复验的历史记录”；`05-R06/ACCEPTANCE.md`、`01-D03/ACCEPTANCE.md` 的相关行标为“当时状态”并注明后续已由豆包独立复验。
3. **三项补测逐项补齐规定字段**（`05-R06/evidence/A4-FAILURE-PATHS.md`）
   - ① 四种格式正常导出：测试范围（`POST /api/r06/export` 四格式页面入口）→ 步骤（页面确认/选格式/勾选提交、磁盘重算、源目录前后核对）→ **预期结果**（各返回 200、生成 `sop.<ext>`、源 SOP 文件数/字节不变、md/html 哈希可复现、pdf/zip 体积稳定）→ 实际结果（四行均 200，磁盘与页面一致，源目录 22 文件/788,090 B）→ 证据位置（`a4-success/success-{md,html,pdf,zip}.html`）。
   - ② R-A08：测试范围/步骤（关写权限→提交→恢复→再提交→核对）→ **预期结果**（不可写时失败且无成功假象、恢复后 200 且哈希一致、源目录不变）→ 实际结果（500 `EPERM` → 恢复 200 且 md 哈希一致）→ 证据位置（`a4-failures/ra08-md-denied.html`、`ra08-md-recovered.html`）。
   - ③ 字面三行确认块：测试范围/步骤（读取三行 → 不带 `confirm` 提交 → 核对目录）→ **预期结果**（三行要素齐全、未勾选不导出、两目录无变化）→ 实际结果（三行可见；400 `没有勾选确认：未执行导出。`，两目录未变）→ 证据位置（`r06-page-a4-final.html`、`a4-success/cancel.html`）。
   - 以上记录与豆包 44736ec 现场实测结果一致，未把未执行项写成通过。
4. **仓库侧记录**：`7f02dbb` 在 `docs/gui-fix-a1a7.md` 新增 §9 `Third round: the A5 dossier closure`，列出 7 个卷宗文件修改点及三项补测预期；该提交仅改此 1 文件（+17/−1），未触碰代码、测试、配置。
5. **非阻断文字观察**（不影响 A5 关闭与验收结论）：`DELIVERY.md` 第一轮节中的“豆包复验建议”仍写 `取 gui 分支 60bbbfb`、同节推送结果仍是 `034a4c2..1d58b3a`，该小节未单独标“历史”，但同文件顶部已标第一轮历史/当前，且文末第二轮节给出 44736ec/7f02dbb 口径；`RESUME.md` 页首“最后更新 07:35”和“当前阶段”仍停在第二轮 `44736ec` 口径，第三轮 `7f02dbb` 记在文末新节。属编辑残留，不构成状态矛盾，建议后续顺手清理。

### A6（通过，回归）测试不污染运行记录

- 隔离克隆 `7f02dbb` 上 `npm run verify` 后：`git status --porcelain` 为空，`gui-reports/` 下 0 个文件、无 `s2t03`/`s2t04`。说明：`gui-runs-history.test.ts` 会在 `gui-reports/` 临时创建并在 `afterAll` 清理 3 个合成记录，留下一个空目录；未发现记录文件残留，属轻微观察项，不构成阻断。
- 在该干净状态默认配置启动服务（端口从 banner 读取）后 `GET /runs`、`GET /d04` 均 200，页面不含 `s2t03`/`s2t04`。
- 复验产生的 `reacc2ok`、`reacc2fail`、`r06-export-*` 均落在隔离 `GUI_REPORT_ROOT`/独立数据目录，未触碰源仓运行记录。

### A7（通过）D02 保留真实失败原因

- **真实失败路径**（隔离服务 62052）：预检 `mode=real&baseUrl=http://127.0.0.1:9/v1&apiKeyEnv=A7_UNSET_KEY_X&allowPrivate=on&runId=reacc2fail` → 200 `ready:true, blockers:[]`；`POST /run` 303。
- 终态 `GET /api/run/reacc2fail`：`state=completed`、`cliExitCode=1`、`scenarioStatus={a..e: failed}`、`counts.requests=5`、`stderrTail` 仅 `note: wrote …codex-compat-report.html`；**`lastError=执行未通过（退出码 1）：判定 NOT-READY；本次运行未完成：部分场景没有执行；5 个场景失败（a、b、c、d、e）；原因：a：the scenario could not be executed: transport: scenario-a/a1-non-stream-text: TypeError: fetch failed (Error: bad port)`**。失败原因来自运行报告而非 stderr 末行，且与 5 场景失败一致。
- D02 页面 `/run/reacc2fail`：含“失败原因”面板与摘要全文，场景行提示“原因见本页的失败摘要”；含“执行层面的失败”；不再含“不代表执行失败”与旧“进程正常退出（退出码 1）”。截图 `d02-fail.png` 已核对。
- 成功路径回归：mock `reacc2ok` `state=completed`、`cliExitCode=0`、`lastError=null`，D02 不显示失败摘要。

## 四、范围与 Git 核对

- 相对 `main @ ae5b880` 全量 diff 共 78 文件 / +18,946/−5，为六阶段 GUI、A1–A7 两轮修订、豆包二轮复验报告与 dsh A5 文档修复；未见 CLI 判定逻辑、断言注册表、依赖或配置改动；未见 D05 实施、R04 越过收缩范围、R05 开放。
- `27922b8..44736ec` 12 文件 / +304/−17（A3/A4/A5/A7 代码与文档修订）；`86a1cea..7f02dbb` 仅 `docs/gui-fix-a1a7.md` +17/−1；`44736ec..7f02dbb` 仅 `docs/gui-acceptance.md`（豆包报告）与 `docs/gui-fix-a1a7.md`，代码/测试/配置/夹具零差异。
- 两仓：`codex-compat` 源仓 `gui @ 7f02dbb` 干净；`rec2sop-7c1699f 建仓` `30387ed` 工作树未改。
- 远端 `main` 保持 `ae5b880`；只操作 `gui`；未 force push、未发布、未打 tag。

## 五、验收指纹、未验证项与遗留问题

- **验收指纹**：`gui @ 7f02dbbf021269ebf0e5b70bf5c3d33396747507`（验收对象固定到此提交；本报告以单独文档提交追加，不改动被验代码）。若此后远端 `gui` 出现新代码提交，本结论不自动沿用。
- **未验证/边界项**：未做真实鼠标逐点击（使用真实 HTTP 表单/API 提交 + Edge 无头页面截图）；PDF/ZIP 内部元素一致性未逐项核对（沿用既有登记）；A1–A4、A6、A7 的现场运行证据基于与 `7f02dbb` 代码完全一致的 `44736ec` 隔离实测，`7f02dbb` 本体重跑 `npm run verify` 通过。
- **遗留问题（均不阻断本轮通过，交总工/外部责任方）**：P0-07 原文/豁免、R 系列建在 codex-compat 的书面批准、R05 重新生成与合并/D05 基线（按冻结不交付）、npm granular token 网页吊销、H API 流式续接原任务方现场工件、rec2sop PDF emoji 作者侧修复、`OPEN-ISSUES.md` #12 裸 500 响应形态（范围外观察）；以及上节“非阻断文字观察”的卷宗编辑残留。
- **证据位置**：
  - 隔离克隆：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-reaccept-44736ec`
  - 全量日志：`doubao-gui-reaccept2-npmci.txt`、`doubao-gui-reaccept2-verify.txt`（44736ec）、`doubao-gui-reaccept2-verify-7f02dbb.txt`（7f02dbb）
  - HTTP/DOM 证据：`C:\Users\tzq\AppData\Local\Temp\doubao-reaccept2-http\`（`r06.html`、`r06-{md,html,pdf,zip}.html`、`r06-cancel.txt`、`r06-ra08-denied.html`、`r06-ra08-recovered.html`、`r06-noframes-{md,html,pdf,zip}.html`、`r04-before.html`、`r04-after-move.html`、`r04-after-bad-rebind.html`、`a7-precheck.json`、`a7-run.json`、`a7-d02.html`、`ok-report.html`、`r02-after.html` 等）
  - 截图：`C:\Users\tzq\AppData\Local\Temp\doubao-reaccept2-shots\`（`r06-tall.png`、`r06-800.png`、`d02-fail.png`、`r04.png`）
  - 隔离运行数据与导出件：`C:\Users\tzq\AppData\Local\Temp\doubao-gui-accept2-data\`（`src-before/after-all.txt`、`noframes-before/after.txt`、`reports\`、`reports-noframes\`）
  - 只读卷宗：`C:\Users\tzq\Downloads\gui-acceptance\`（2026-12-20 08:29–08:37 更新）

## 六、验收方边界声明

- 本次复验只读被验仓库与卷宗；除本报告 `docs/gui-acceptance.md` 外未修改被验仓库受跟踪文件，未修改 `rec2sop-7c1699f 建仓`，未删除/覆盖 dsh 文件。
- 复验运行产物、导出件、截图均写入临时隔离目录；撰写报告时仅向 `gui` 分支提交本报告并 push；未触碰 `main`，未发布、未打 tag。