# codex-compat（中文简版）

[![CI](https://github.com/tzq-tzq178/codex-compat/actions/workflows/ci.yml/badge.svg)](https://github.com/tzq-tzq178/codex-compat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

**一条命令，一个判定：这个端点能不能真的让 Codex CLI 跑起来？**

`codex-compat` 面向**网关维护者，以及把网关卡在 CI 里的那条流水线**：你跑自建或第三方 OpenAI 兼容网关，就需要在把客户端
接上去之前知道它说的是不是 Codex CLI 需要的 **Responses API 方言** —— 而且每次网关升级都得重新知道一次，不是知道一次就够。做法是回放手写的 Codex 风格报文（非流式、流式、工具调用、工具往返、错误形状），给端点的
实际表现打分：默认离线跑在内置假端点上，加 `--base-url` 才是实测你自己的网关。

它是诊断工具，不是评测工具：判的是协议一致性、流帧结构、状态衔接，**不评判模型回答质量**。它从不接受命令行里的密钥，
未经 `--allow-remote` 也绝不访问公网端点。

npm 包名是 **`codex-compat-cli`**，装出来的命令是 `codex-compat`。npm 上另有一个叫 `codex-compat` 的项目，
与本工具无关、也不含本工具任何代码。

## 快速开始

```bash
# 零配置：跑内置假端点，全程不联网
npx codex-compat-cli

# 实测自己的网关：粘贴地址，密钥只从环境变量来，绝不走 argv
CODEX_COMPAT_API_KEY=your-key npx codex-compat-cli check \
  --base-url http://127.0.0.1:8080/v1 --model gpt-5-codex --allow-private

# 从源码跑：
npm ci && npm run build && node dist/cli.js check --mock pass

# 同样的检测，做成一个本地页面，不想敲参数的人可以直接点：
npx codex-compat-cli@0.8.0 gui

# 给 Anthropic Messages、OpenAI Responses 与 OpenAI Chat Completions 客户端用的本地协议网关（只绑定回环）：
npx codex-compat-cli@0.8.0 gateway --upstream-url http://127.0.0.1:8080/v1 \
  --upstream-protocol openai-responses --model gpt-5-codex
```

`gui` 起一个只绑定 `127.0.0.1` 的小服务，打印要打开的地址，全程不向外发任何东西。源码检出里 `npm run gui`
跑的是同一个服务端（直接读仓库源码，不用先构建，走仓库自带的 `tsx` devDependency）；带页面的包里跑的是构建好的
`dist/gui/` 里那份，那条路径只依赖 Node。更早的发布 `0.1.8` 早于这个页面：它的包体 36 个条目、没有 `dist/gui/`、也没有 `gui` 子命令，
`npx codex-compat-cli@0.1.8 gui` 会以 `2` 退出并报 `error: no target given`（在已发布包上实测；它的 `--help`
命令表只到 `check`、`codex-smoke`、`doctor`、`fixes`、`mock`）。页面从 **0.2.0** 起随包提供
（0.8.0：63 个条目，其中 22 个在 `dist/gui/` 下）。**0.3.0** 起页面是三个入口的 v5 界面——检测、我的 API、消息；
我的 API 与消息按设计就是空的（没有保存的 API 列表和消息历史）。检测页在「一问三件事」（地址、Key、模型）旁并排介绍三种协议：OpenAI Responses 由现有检测器跑完整检查，OpenAI Chat Completions 与 Anthropic Messages 在真实运行中各发一次最小文本探测；结果页为三种协议各列一行，带各自的结论、HTTP 状态、耗时与模型。模型可从地址获取后点选、也可直接手填；结果页给一句人话结论、把证据折起来，并能生成中英双语的脱敏诊断报告供复制。**0.7.1** 起结果页还会给出四选一的接入结论——原生兼容、兼容层接入成功、有限兼容、失败或无法确认——把原生 Responses 接入与转换后的 Chat Completions / Messages 接入分行列出，实际走转换路线时标出来并写明它的定性代价，探测未落定时继续轮询。**0.8.0** 起首屏还会引导进入接入向导（`/setup`），地址、Key 和模型在同一张表单里填写；保存后点「验证接入」，先用与本地配置写入页相同的 `planCodexInit` 做配置规划，再调用 `verifyCodexConfig` 发同一条最小 `POST …/responses`，结果页给出属于这份配置的结论——还没有结果时显示「待验证」、执行中显示「验证中」、结束后显示「通过」或「失败」、缺少证据的旧记录显示「未知」——Key 只留掩码和单向指纹，不写盘。**0.4.0** 起结果页还能预览并写入 Codex 配置（`~/.codex/config.toml` 或 `$CODEX_HOME/config.toml`）——写入前先备份，确认绑定到被确认的那份预览，过期的预览会被拒绝而不是覆盖；写入后可以发一条经你同意的最小 `POST …/responses` 请求（非流式，`store: false`）验证配置；`/history` 列出本机已完成的运行，与上一次相同（脱敏后的）地址与模型的运行对比，并提供重跑。`--port` 换端口（默认 4517），`--open` 顺手打开浏览器。端口被占时会自动换一个空闲端口并在同一段输出里说明，
而不是抛 `EADDRINUSE` 退出；`Ctrl+C` 结束。

**0.5.0** 起同一个二进制还能起一个本地协议网关（`gateway`）：一个回环服务同时接收 Anthropic Messages（`POST /v1/messages`）与
OpenAI Responses（`POST /v1/responses`），按模型把请求路由到你指定的上游，在 Messages ↔ Responses 之间翻译（文本、工具调用、SSE），
好让 Claude Code 客户端能接到只讲 Responses 的网关上。**0.7.1** 起网关还增加 OpenAI Chat Completions 入口
（`POST /v1/chat/completions`），以及 Chat Completions ↔ Responses、Messages ↔ Chat Completions 的翻译，包括非流式与流式的工具调用循环。
详见下文[本地协议网关：`gateway`](#本地协议网关gateway)，验收记录见
[docs/acceptance-0.5.md](docs/acceptance-0.5.md)、[docs/acceptance-0.6.md](docs/acceptance-0.6.md) 与
[docs/acceptance-0.7.md](docs/acceptance-0.7.md)。

你在页面里填的 Key 只作为环境变量交给这次运行、从不作为参数：它不会写进日志、报告或运行快照，也只会发往你填的那个地址。

第二条命令就是全部产品：一个地址、一个密钥、一个判定、一份报告。

**你会看到什么** —— 一份可归档的报告，加一行 `--quiet` 时的判定：

```text
codex-compat: RESPONSES-COMPATIBLE (58/77 assertions, 7/8 requests)
```

默认的终端运行把整份报告打到 `stdout`（横幅、各场景进度、判定、请求预算），`stderr` 只放 `note:` 行（哪个假端点
在监听、以什么模式）。`--quiet` 保留判定行、压掉其余：终端模式下它走 `stdout`；当 `--format json` 要求 `stdout`
只放 JSON 文档时，它走 `stderr`。上面这行是一次完整 mock 通过的原样输出。

这一行要分三句读。`RESPONSES-COMPATIBLE` 是本次运行的证据支撑到的档位（阶梯共四级，报告永远写明为什么停在这一级，见下文「四级判定」）；
`58/77` 说的是本次运行覆盖了多少被断言的表面，不是分数；`7/8 requests` 的分母是本次运行的**请求预算**（`--max-requests`，默认 8）——
分母是「这次允许发多少」，所以分子小了只说明它更早停下，报告会写明原因。`PARTIAL` 标记「没测全」：`--only`、某个场景没跑、
本该判定的关键断言没判成；部分运行照样回答某个具体问题，只是永远不当成完整通过来呈现。只要这次运行是部分的，
该标记就接在汇总行末尾——包括 `--allow-partial-exit-0` 让部分运行以 `0` 退出的那种：

```text
codex-compat: RESPONSES-COMPATIBLE (9/10 assertions, 1/8 requests) · PARTIAL
```

**缺 Key 或 Key 为空是拒跑，不是警告**：exit `2`、一个请求都不发、不打判定——回环目标也不例外，因为没有凭据的运行只能
测出网关怎么拒绝一个空 Key。只有 `--mock` 和 `doctor` 两个例外（见下文「退出码」）。

**真实检测会消耗额度。** 检测会向你自己填的那个端点发请求：每次运行最多 `--max-requests`（默认 8）个真实的
`POST …/responses`，另外页面读取地址时还会发一次模型列表查询。这些请求可能被计费、被限流，或计入该服务商的额度
——所以对着计费网关跑一次检测，是在动你的额度，不是空转。`--mock`、`doctor` 和页面的离线 DEMO 一律不发请求、不产生费用。

`--base-url` 只在实测时需要：工具刻意不做任何"默认厂商地址"的回退，`--mock` 才是默认目标，而且它不是桩——
走的还是同一条流水线、同一套断言、同一份报告。mock 运行还会在**每一种格式的最顶部**打一行 `OFFLINE DEMO`
横幅：拿夹具跑出来的 `RESPONSES-COMPATIBLE` 不能当成对任何网关的结论。

> **第三方工具，与 OpenAI 无关联。** 它按公开协议文档的形状重新实现了一套测试报文，不含 OpenAI 代码，也不内嵌任何厂商的
> 错误文案目录。它不是认证：一次通过只说明报文格式成立，不说明回答怎么样。

> **本检出是 `0.8.0`。** Mock 证据不代表网关证据；[已测端点](#已测端点)表是唯一
> 声称的真实运行证据，靠脱敏报告填充而非承诺。版本历史与缺陷修复见 [CHANGELOG](CHANGELOG.md)。
> 一份能通过（或失败得不一样）的真实网关脱敏报告，是你能给的最有用的东西。
> 本页为简版，完整参数/CI/报告格式见[英文版](README.md)。

**codex-compat 0.1.6 已在两个独立第三方网关（AI Callbox、API易）真实环境测试，判定 RESPONSES-COMPATIBLE，覆盖协议请求、流式响应与工具调用续接，原始 JSON 报告留档（API易为 0.1.6 复测补证记录，与历史判定分开归档）。限制：结果反映测试时网关/模型/配置下的协议行为；真实 Codex CLI 端到端尚未验证，RESPONSES-COMPATIBLE 不等同完整 Codex CLI 兼容认证。**

![codex-compat check --mock pass、--mock pass --verbose，然后 --mock fail-no-tools](docs/assets/demo.gif)

*来自已发布 npm 包 `npx codex-compat-cli@0.1.0` 的真实终端输出（离线录制，2026-12-18）：一次通过的 mock 运行、同一次加 `--verbose`、以及以 `NOT-READY` 收尾的
`fail-no-tools`。同一构建产出的两张静图：[终端报告](docs/assets/terminal-report.png) 和
[渲染后的 HTML 报告](docs/assets/html-report.png)（红绿表格在这张里）。*

![GUI 首次流程：地址、Key、模型三件事](docs/assets/gui-first-flow.png)

*v5 首屏，2026-12-24 由本检出上的打包页面（`node dist/cli.js gui`）真实渲染截取：三个入口（检测 / 我的 API / 消息），并排介绍三种协议（OpenAI Responses、OpenAI Chat Completions、Anthropic Messages），第一屏一问三件事——地址、Key、模型；模型可从地址获取后点选，也可以直接手填，其余收进「高级选项」。离线演示不需要任何端点。*

![一次演示运行的结果页](docs/assets/gui-result.png)

*一次演示（`--mock`）运行的 v5 结果页：一句人话结论与「接下来做什么」、三种协议各一行的结论区（演示运行不发请求，三行都读作「未执行」）、三问（能不能用 / 哪里不对 / 接下来做什么）、折叠的证据区，以及页面底部可复制的脱敏诊断报告（中文版 / English version）。演示运行没有可写进 Codex 配置的真实地址，面板会明说，而不是编一个。*

英文主文档见 [README.md](README.md)。

CI 是四个 job 实例（verify×2、acceptance、release-gate）：`verify`（typecheck、lint、带覆盖率阈值的单测、构建）、`acceptance`（冻结的 mock 验收路径与
退出码契约）、以及 `release-gate`（占位符闸门 `npm run check:placeholders` + `npm run check:pack`，后者检查
npm 真正会打包上传的那份产物：该在的在、不该在的不在、`bin` 带 shebang）。`npm publish` 会通过 `prepublishOnly`
再跑一次占位符闸门——即使 CI 被跳过，占位符也到不了 registry。

## 四级判定

| 档位 | 含义 | 什么才能把它顶上去 |
| --- | --- | --- |
| `NOT-READY` | 至少一条 **critical** 断言失败，Codex CLI 不能依赖这个端点 | — |
| `RESPONSES-COMPATIBLE` | 五个场景都跑完、关键检查全过 | 五个场景通过 |
| `CODEX-SMOKE-TESTED` | 前者 + 真的驱动了一次 Codex CLI 会话并完成 | `--codex-smoke`（`PATH` 里有可用的 `codex`） |
| `CODEX-READY` | 前者 + 目标必须不是内置假端点 | 真实端点 + 驱动 CLI 的那次运行 |

只做协议检查的运行**永远**打印不了上面两档，报告里会用 `protocolCeiling` 说明这一点。没有百分比、没有分数：
`58 of 77 assertions passed` 是覆盖度陈述而不是成绩，critical 与 warning 不互相抵消，跳过的断言也不等于通过。

**「协议」与「CLI」是两个结论，不是同一个档位。** 每份报告都同时给出两者，因为它们靠的是不同的证据：
`Protocol: RESPONSES-COMPATIBLE · CLI: not verified` 的意思是「线上格式过了、但没人驱动过 Codex 会话」，
两个半边谁也不能从对方推出来。

**最终印出的档位取两个数的较低者：断言支持到哪里，本次运行的证据允许到哪里。** `evidenceCeiling` 就是后一个数，
`scope` 说明这次到底谈了多少面：`complete`（完整）、`restricted`（`--only` 限定）、`partial`（场景或记录缺失）、
`withheld`（检查器自身不自洽）。三种情况会压住档位，而且每种都会在 reasons 里自报：有意限定的运行不算完整通过；mock
运行封在 `RESPONSES-COMPATIBLE` 且不发 CLI 结论 —— 内置假端点只能说明检查器与自己的 fixture 一致；而一次从没记录到
某条注册表声明的 critical 检查的运行同样被封顶 —— 运行里没有任何东西说明那条检查成立。压顶只会把档位往下压，并且
总会附上解释它的那句话。

**三项能力分组分别点亮**（`Basic` / `Tool` / `Session`），所以「能流式返回文本、但交不出工具调用」的网关会
直接显示成 `Tool: failed`，而不是藏在某一个档位背后：

| 分组 | 覆盖场景 | 它证明了什么 |
| --- | --- | --- |
| `Basic` | a、b | 非流式与流式文本都能按 Responses 方言返回 |
| `Tool` | c、d | 强制的 `function_call` 带 `call_id` 交付，且工具往返能跑完 |
| `Session` | d + CLI 冒烟 | 续接能工作，**并且**真的有一次 Codex CLI 会话跑完 |

只有当该分组所有生效的 critical 检查都通过时才是 `verified`；本次本该测却测不了的（或该分组的场景没跑）
记 `unverified`；critical 检查失败记 `failed`。健康端点上那些「条件没出现」的负向 critical 检查不会让分组灭灯 ——
它们计入 `notApplicableCritical` 并写进该分组说明。

**证据来源跟着结论一起走。** `source: mock` 表示回答的是内置假端点：它只说明检查器和自己的 fixture 一致，
**不是**关于任何真实网关的证据。`PARTIAL` 标记这次没测完整个面 —— `--only`、场景被跳过、本该测的 critical
检查没测成（`criticalUnverified`）、或一条记录都没产生（`criticalUnrecorded`）。部分结果仍然有用，只是绝不会被当成完整结论呈现。

**从没跑过的检查不是通过。** `unrecordedIds` 列出声明的断言 id 里本次运行**一条记录都没产生**的那些，
`criticalUnrecorded` 数出其中 critical 的数量。没执行的检查什么都不写：它既不是失败，也不是 `unverified` 跳过，
更不是 `not-applicable` 跳过 —— 没有这笔账时，它读起来和"跑过而且通过"一模一样。唯一的声明性例外是场景 e 的
通用传输 id：跑完的运行按设计不可能发出它（场景 e 直接断言自己需要的具体状态码），而这条例外从
`TRANSPORT_FAILURE_IDS` 读出，不靠人手维护。

## 检查什么

断言注册表共定义 **68 条断言 id**（36 critical / 32 warning）；一次正常跑完的运行报出其中 **67 条**（35 critical / 32 warning），唯一不报出的是 `E-HTTP-STATUS` —— 场景 e 直接断言它需要的具体状态码（400/404），而不是笼统的 2xx。报告里数到的却是 **77 行**（按行分级 43 critical / 34 warning）：有若干 id 会按腿或按检查重复出现（`D-HTTP-STATUS` 最多三次，`D-HTTP-STATELESS-REPLAY`、`D-STATELESS-CONTINUE`、`D-STATELESS-INPUT-ECHO`、`D-TERMINAL-STATE` 各两次，`A-USAGE-OBJECT-SHAPE` 与 `B-TERMINAL-RESPONSE-ID` 在判 usage 或终止信封的场景各出一行），67 个 id 因此展开成 77 行。另外三条传输 id（`B-`、`C-`、`D-HTTP-STATUS`）现在一物两用：非 2xx 直接让场景失败，同一个 id 也在"连响应都没拿到"时充当传输失败占位检查。所以通过的 mock 运行读作 **58 of 77 assertions passed**（58 通过 / 4 警告 / 15 跳过）。档位挂在断言上而不是场景上（critical 会直接弄坏一次 CLI 会话，warning 只是真实差异）。critical 断言永远不能记成 warning：`warn` 的含义是「观察到了且不影响判定」，critical 检查不存在这种状态 —— 收集器会把这种调用记成 `unverified` 跳过，判定器也会把外部旧报告里混进来的 critical warning 当作 critical 失败处理（`tests/severity-guard.test.ts` 兜底）。

| # | 场景 | 检查内容 | 断言数（正常运行） | 内置 `pass` 结果（通过/警告/失败/跳过） |
| --- | --- | --- | --- | --- |
| a | 非流式文本 | `POST` 返回带 `output_text` 项的 Responses 信封 | 12（6 critical / 6 warning） | 11/0/0/1 |
| b | 流式文本 | SSE 帧、事件序列、终止事件、`[DONE]` | 26（15 / 11） | 21/1/0/4 |
| c | 工具调用 | 带 `call_id`、参数为合法 JSON 的 `function_call` 项 | 15（12 / 3） | 10/1/0/4 |
| d | 工具往返 | 两条 HTTP 续接回放腿（流式与非流式，均重发完整有序上下文），外加三条只属于 WebSocket 续接的 stateful id | 16（9 / 7） | 13/0/0/3 |
| e | 错误形状 | 400/404 形状、JSON 错误体、状态码 | 8（1 / 7） | 3/2/0/3 |
| | **合计** | | **报出 77 行（43 critical / 34 warning）** | **58/4/0/15**，用掉 8 次请求里的 7 次 |

六种内置失败模式（`--mock`）：`pass`、`fail-missing-events`、`fail-no-tools`、`fail-bad-stream`、`fail-http`、
`fail-streaming-continuation`。
前四种是文档化形状，第五种是超出原始规格的补充（端点根本不讲 HTTP SSE，比如 404／登录页），第六种是流式续接被拒
（首轮流式正常、但 HTTP 续接回放 400、非流式重放仍可用——0.2.1 起该腿按 critical 的 `D-HTTP-STATUS` 失败判定）。其中两个模式的真实报告
签进了 [`examples/verdicts/`](examples/verdicts/)（一个健康运行 + `fail-no-tools`），失败断言与建议修复见
[examples/README.md](examples/README.md)；另外四个跑同一条命令即可，退出码由 CI 断言。

这两份归档只存在于仓库里，**不在 npm 包里**。`codex-compat-cli@0.8.0` 只装 `dist/`、`fixtures/`、`docs/*.md` 和几个根文档，
一共 63 个条目，其中 22 个在 `dist/gui/` 下（页面的构建产物；网关编译进 `dist/cli.js`）；此前的 `0.1.8` 是 36 个条目、没有 `dist/gui/`
（两个数字都由 `npm pack --dry-run --json` 打印）。精确字节这里故意不写：任一发布页面一改它就变，
写了这一页下次改动就成了错值；当前数字由 `npm run check:pack` 对着你手上这棵树打印。
所以 `--baseline examples/verdicts/pass/report.json` 这种写法需要一份仓库检出；参数本身见
[docs/how-it-works.md](docs/how-it-works.md)。

## 常用参数

```
--base-url <url>           Responses API 基址；缺 /responses 时自动补上
--model <name>             请求使用的模型（默认 gpt-5-codex）
--mock <scenario>          pass | fail-missing-events | fail-no-tools | fail-bad-stream | fail-http | fail-streaming-continuation | off
--api-key-env <name>       持有密钥的环境变量名（密钥永远不作为参数传入）
--max-requests <n>         本次运行的请求预算，硬上限 64（默认 8）
--allow-private            允许私网（非 loopback）端点
--allow-remote             允许公网端点
--min-level <level>        判定低于该档位时退出码 1（默认 RESPONSES-COMPATIBLE）
--only <a|b|c|d|e>         只跑一个场景，不接受列表：`--only a,b` 会被判为未知值；写两次 `--only` 是后者覆盖前者，
                           即 `--only a --only b` 实际只测 b。受限运行按设计退 2（见「退出码」）
--allow-partial-exit-0     部分运行达到 `--min-level` 时允许退 0；汇总行与每一种格式仍带 PARTIAL 标记
--baseline <file>          与更早的一份 JSON 报告对比，本次变差则退出码 1
--format <formats>         terminal（默认）、md、html、json；可重复或用逗号分隔
--out <dir> --out-base <name>   把非终端格式写进目录（不给 --out 时终端格式与机读格式都打到 stdout）
```

stdout 只放报告：场景进度与 `note:` 行走 stderr，所以 `check --format json | jq` 拿到的是
一份完整 JSON 文档。`--quiet` 的汇总行同守这条规矩：终端模式走 `stdout`；当 `--format json` 且没有别的格式、
`stdout` 归 JSON 文档时，它走 `stderr`。`--quiet` 只压掉终端渲染，不会把你要的 JSON 文档一起吞掉。

其余子命令：`gui`（本地页面，见上文）、`gateway`（本地协议网关，见下文）、`codex-smoke`（探测并驱动一次真实 CLI 会话）、`mock`（手动起假端点）、`fixes`（列出全部修复建议）。

`mock` 默认只绑 `127.0.0.1`；`--host` 与 `--bind` 是同义词，绑成 `0.0.0.0` 或内网地址就等于把假端点放进网络：
能连上那个地址的人都能看到它重放的报文，所以这种情况工具会显著警告，并在启动时把实际绑定的地址打出来。
假端点永远不会收到真实密钥（它会拒绝调用方自己的 key）。用完 Ctrl-C 关掉，别挂在共享网络上。

每种故障模式只作用在它声明的那几条报文上（`FAIL_MODE_TARGETS`，见 `src/mock/transforms.ts`），而且这个范围在变换
执行之前就被强制：`fail-no-tools` 只打断场景 c 的强制工具调用，场景 d 的续接报文与 fixture 定义逐字一致；`fail-http`
也只动一次请求，不是每个队列。所以读者看到的证据是"被测的那个缺陷"，而不是它加上模式顺手改到的一切。

`codex-smoke --detect` 是更窄的一个问题，完全不碰端点：只读 `codex --version` 与它自己的 help 文本，把探测结果打出来；
没有可驱动的 CLI 时退出码 2，并给出装法。它不安装任何东西、不发任何请求、也不写 `CODEX_HOME`——只有不加 `--detect`
时才会真正驱动一次会话。

`codex-smoke` 与 `check` 走同一套 URL 策略：公网端点要 `--allow-remote`、非 loopback 私网要 `--allow-private`，
而且拒绝发生在**探测 CLI 之前**——机器上没装 `codex` 也掩盖不了它。`--mock` 与 `--codex-smoke` 不能同用：假端点由
本进程自己服务、会话又是同步驱动的，同用会卡住它正在对话的那个服务器；何况拿 fixture 跑出来的会话本来就不说明任何
网关的事。

真正的会话是**实验性**的，而且需要你自己先装好 `codex`——本工具永远不会替你安装或升级 CLI。它会自建一次性
`CODEX_HOME`，在里面写一份完整的 `config.toml`（一个 `wire_api = "responses"` 的 `codex-compat` provider，指向你给的
端点，密钥通过它声明的 `OPENAI_API_KEY` 传递、绝不写进文件），驱动一次纯文本会话，然后把该目录删掉。`--keep-logs`
可以保留该目录供你回看配置；报告里只会出现这个目录的 basename，不会是带用户名的绝对路径。

## 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 跑完且达到 `--min-level` |
| `1` | 已得出低于 `--min-level` 的判定（含已确立 critical 失败） |
| `2` | 未形成完整判定：配置（含凭据缺失或被拒）、拒绝执行、模式名不可用、受限或部分运行，或预算耗尽且此前什么都没确立 |

`1` 优先于 `2`。一旦确立了 critical 失败，端点就已经被判定过；哪怕之后预算耗尽也仍然退 `1`——报告里会标 `verdict.incomplete: true`，原因写在 `verdict.completenessNote` 里，读者据此知道这次是"跑了一半"。受限（`--only`）或其它部分运行默认退 `2`：它的档位只是下界，一次干净的小范围运行是排查证据，不是通过。`--quiet` 的汇总行会在同一行标 `· PARTIAL`，四种格式都标出受限范围，免得只 grep 一行的流水线把部分运行读成通过；如果这次小范围运行是有意的、退出码又必须表示"这道闸过了"，用 `--allow-partial-exit-0` 退出这个 `2`——此时按 `--min-level` 退，但 PARTIAL 标记仍留在每一份输出里。分开是有意的：在流水线里，"端点不兼容"是结论，"工具跑不起来"是基础设施问题。

有两类运行在能说出任何结论之前就停下，都退 `2`：

- **没有可用凭据。** `--api-key-env` 指向的变量缺失或为空、或根本找不到 key（回环目标也不例外）：带着确切原因停下、**一个请求都不发**——没有凭据的运行只能测出网关对空 key 的拒绝，并且**不打印任何判定行**。例外是 `--dry-run`：它按定义不发请求，所以不需要 key，并会打印它将调用的 URL。
- **凭据被拒。** 运行中收到 401 或 403：报告写明"凭据被拒"，退出码仍为 `2`（即使有 critical 断言失败）——鉴权被拒是配置问题，不是对端点的 `NOT-READY` 判定。并且**完全不报等级**：终端显示 `NO VERDICT`，JSON 与 Markdown/HTML 报告里 `level`、两个 ceiling 与建议清单一并省略，任何渠道都不会被读成兼容性结论。断言明细行保留——那是这次运行真正看到的东西。

5xx 按其本来面目分类：端点或其上游的运行层失败。失败文案会写明这一点，脱敏后的上游响应体随它一起呈现，而"路由 / 基址"两类建议会被撤下——返回 500 的服务器不是关于 Responses 协议的证据。

**建议带着自己的层，层在做建议之前就定了。** 每份报告都会写明这次失败发生在哪一层：`connection`（这次运行什么都没到 HTTP：连接被拒、名字解析不了、带着连接的超时到期、服务器收了请求却一直不回），`protocol`（HTTP 响应回来了，是响应的形状成了结论），`none`（没有失败）。连接层的运行只会拿到连接层的建议（`F-CONNECTION-*`：地址通不通、端口开不开、代理与 TLS 链有没有挡着），不会拿到路由 / 基址类建议，而且建议标题会写明这一点——因为"查一下 base path"不是"连接被拒"的答案。JSON 里这一层是 `verdict.failureLayer`，以及 `fixes` 里每条的 `layer` 字段；其余三种格式会把它印在每条建议旁，并在整次运行落在连接层时明说一次。

`--baseline <file>` 可以拿归档的 JSON 报告当基线：报告里会多出 `baseline` 字段，四种格式都会打印变化的断言清单与方向（`regressed` / `improved` / `unchanged` / `mixed`）。"两条修好、三条坏了"会如实写成 `mixed`，不会四舍五入成"没变化"。它只会把退出码往上顶，而且必须是能承载结论的对比：两次运行同档位、本次覆盖完整面、且确实有东西变差，才按已判定的结论退 `1`；拿 `--codex-smoke` 的基线去比纯协议运行会被标成 *不可比*，退出码不受影响。基线缺失、不是 JSON、不是本工具的报告、或 schema 版本不同，都会以退出码 `2` 中止并说明是哪一种。

对比本身还有四条规矩，都是为了说清"到底在比什么"：原本 pass、现在变成 skip 的断言算**变差**（skip 在本工具里就等于"未验证"）；注册表里消失的 id 既不算改善也不算变差；mock 基线与真实运行**根本不可比**（一个描述假端点、一个描述真网关）；两次运行不可比时不再打方向词——变化清单照旧列出，但把"regressed"和"not comparable"摆在一起，读者只会得出错的结论。

## 离线自检：`doctor`

`check` 需要一个端点；`doctor` 什么都不需要。它读你已有的 Codex CLI 配置——`~/.codex/config.toml`、设置了该变量时的
`$CODEX_HOME/config.toml`、或 `--config` 指定的任意文件——然后报告 CLI 拿它去做什么：`base_url`（若其中带凭据则先遮蔽）、
CLI 由该 base URL 拼出的最终 URL、`wire_api`，以及 `env_key` 指名的变量是否**已设置且非空**（从不显示其值）。

它**不打印任何密钥值**（带凭据的 `base_url` 会先被遮蔽）、**不发任何请求**、**不需要网络**。它点名的错误模式正是那些"看起来没问题"的配置：`/v1` 重复
（`…/v1/v1`）或缺失、`base_url` 已经以 `/responses` 结尾（CLI 自己还会再拼一次，于是变成 `/responses/responses`）、
对非本机主机使用明文 `http`、以及 `wire_api` 不是 `responses`。

```bash
codex-compat doctor                            # 默认位置
codex-compat doctor --config ./config.toml     # 指定任意文件
# -> provider、base_url、wire_api、env_key（已设置且非空 / 未设置）、拼出的请求 URL，然后列出 problems 与 notes
```

退出码：`0` 无配置问题，`1` 发现配置问题，`2` 文件缺失或无法解析。`doctor` 从不判定端点：配置可以完全正确，而网关照样
拒绝每一个请求——那是 `check` 的事。

## 本地协议网关：`gateway`

`gateway`（**0.5.0** 新增；下面的 Chat Completions 入口自 **0.7.1** 起随包发布）是一个只绑定回环的小型 HTTP 服务，
同时讲本工具知道的三种协议，并按模型把每个请求路由到你指定的上游。它的用途是把现有客户端接到讲另一种协议的网关上——
协议翻译就在这台机器上完成。

- `POST /v1/messages` —— Anthropic Messages
- `POST /v1/responses` —— OpenAI Responses
- `POST /v1/chat/completions` —— OpenAI Chat Completions

路径决定入口协议；请求体不会把请求改道（协议冲突的请求体会按该路径自己的错误格式被拒绝）。支持的组合：Messages → Messages（透传，只替换模型）、
Messages → Responses 与 Messages → Chat Completions（请求、响应与 SSE 翻译）、Responses → Responses（透传并走 HTTP 边界）、
Responses → Chat Completions（翻译）、Chat Completions → Chat Completions（透传，只替换模型）、Chat Completions → Responses（翻译）。
Responses → Messages 与 Chat Completions → Messages 以 `400` 与 `unsupported protocol combination` 拒绝。翻译对应关系：
`system` → `instructions`、文本与工具块 ↔ input items、`tool_use` ↔ `function_call`、`tool_result` ↔ `function_call_output`、
`tools` / `tool_choice`、`max_tokens` → `max_output_tokens`、`stop_reason` 与 usage；流式 `input_json_delta` 分片会被重组成工具参数。
在 Chat Completions 入口上，工具循环由客户端自己维持：下一轮请求带上 assistant 的 `tool_calls` 消息，以及每条工具结果对应的
`role: "tool"` 消息；流式 `delta.tool_calls` 分片会按 `index` 依到达顺序转发，供客户端拼接参数。`--upstream-protocol` 与路由文件的
`protocol` 都接受 `openai-chat-completions`。

自 **0.8.1** 起，转换后的响应只有在其自身证据支持时才会被呈现为正常完成：终态与内部条目矛盾、
`tool_calls` 结束却没有工具证据、工具参数不是合法 JSON 的响应，会用入口协议自己的错误（HTTP 502 或它的错误事件）拒绝，
而不会再变成一个空的 `{}` 参数或 `end_turn`。合法的空完成、带 `max_output_tokens`/`max_tokens`/`content_filter`
的 `incomplete` 部分完成、合法工具调用与普通单 choice 响应仍按原样保留。流式下，终态事件会与此前实际观察到的
工具调用与文本对照。请求的已知凭据——入站密钥、环境变量给出的上游密钥与路由密钥——在会被回显的地方一律扣留：
原始字节、JSON 转义值（含 Unicode 转义）、URL 编码与 base64 形态，覆盖错误正文、原生透传、转换产物、日志与验证记录。
短于 6 个字符的凭据无法在不误伤正常文字的前提下替换，因此网关会记一条警告，并改为扣留任何包含它的响应或流；
流式边界还会在每个文本、工具参数逻辑通道上保留一小段前缀，使分散在多个 SSE delta 里的凭据无法越过它。
这些是对单次请求已知凭据的保护，不是通用 DLP 承诺。

```bash
# 单个共享上游（flag 模式）；回环上游不需要 allow 开关
npx codex-compat-cli@0.8.0 gateway --port 4570 \
  --upstream-url http://127.0.0.1:8080/v1 \
  --upstream-protocol openai-responses \
  --model claude-gateway

# 或者用路由文件：[{model, upstreamUrl, protocol, upstreamModel, keyEnv?}]
npx codex-compat-cli@0.8.0 gateway --routes ./gateway-routes.json
```

它只绑 `127.0.0.1`（默认端口 4570；`--port 0` 自动选空闲端口），启动后打印两个入口地址。公网上游需要 `--allow-remote`，
非回环私网上游需要 `--allow-private`；拒绝发生在服务开始监听之前。上游密钥从 `keyEnv` / `--key-env` 指名的变量读取；
两者都没给时转发入站请求的密钥。密钥从不写日志。

验收记录见 [docs/acceptance-0.5.md](docs/acceptance-0.5.md)：29 条冻结行（P01–P04、M01–M05、T01–T07、C01–C05、S01–S03、R01–R05）、
协议检测优先级、SSE 生命周期矩阵，以及真实 Claude Code 2.1.357 的端到端运行与归档会话记录；以及
[docs/acceptance-0.6.md](docs/acceptance-0.6.md)：Chat Completions 入口的非流式与流式工具循环证据、路由矩阵和交付约定（工具循环在客户端）。
它不是密钥保管库，也不对任何托管厂商下结论——端到端运行走的是本地回环上游。已知限制：Messages → Responses 翻译会丢弃
`stop_sequences`、`metadata` 与 `thinking`；自 0.8.1 起 Responses 的 `function_call` 参数若不是合法 JSON，在 Messages 侧
以 502 错误拒绝而不是变成空 input 对象；WebSocket 续接仍未实现；Responses → Messages 与 Chat Completions → Messages 都是明确拒绝而不是翻译；
Chat Completions 的工具循环
在客户端进行——网关转发 assistant 的 `tool_calls` 消息、每条 `role: "tool"` 结果和流式参数分片，自己不执行任何工具。

## 安全姿态

- **密钥不进 argv**：`--api-key-env <NAME>` 只读该变量、只读这一个——写了个没设置的变量名是拒跑，不会回退到别的名字。
  不给它时读 `CODEX_COMPAT_API_KEY` → `OPENAI_API_KEY`；
  命令行里出现疑似密钥字面量时直接拒绝运行。报告里只记录用了哪个变量名。
- **公网/私网端点必须显式放行**：公网缺 `--allow-remote`、非 loopback 私网缺 `--allow-private`，在发第一个请求**之前**
  就以退出码 2 停下；loopback 与 `*.localhost` 不需要。工具只做分类，从不做探测发现——这一点是双向的，每份报告都会写明：
  主机名的 DNS 答案会变、或解析进 loopback/私网地址空间，都可能让这个分类失效；你给的名字就是你担保的名字。
- **脱敏是有损的**：密钥替换成固定占位符（绝不保留片段），且在任何落盘之前完成；URL 按解析而非正则脱敏。
- **只读**：只向你指定的端点发协议请求，不回写对端。
- **无遥测、无账号、无联网检查**：运行时依赖只有 `commander` 与 `zod`。

细节见 [docs/security.md](docs/security.md)。

## 一次通过仍然证明不了什么

通过只说明报告里记录的那个端点、在那个时间点的报文格式成立。它**不**证明 Codex CLI 会话能完成（那要 `--codex-smoke`），
也不涉及：工具实际执行、只有坏服务器才会产生的流形状、单轮以外的状态续接、长上下文/截断/延迟/成本、对别人端点的鉴权与限流、
主机名背后的 DNS 答案（URL 策略只按写下来的名字分类、从不解析）、以及 Responses 之外的一切（Chat Completions、embeddings、Realtime）。

完整清单见 [docs/limitations.md](docs/limitations.md)；本仓库自身的验证现状也写在里面：**已实测 1 个公网网关（停在
`NOT-READY`）、1 个回环代理（`RESPONSES-COMPATIBLE`）与 1 个自建网关（`CODEX-READY`，见[已测端点](#已测端点)），
`--codex-smoke` 这条路径已经用真实 Codex CLI `0.179.0` 驱动过** —— 文本会话与工具往返各一次，记录见
[docs/cases/l2-self-hosted-gateway.md](docs/cases/l2-self-hosted-gateway.md)。

## 与其他工具的区别

- **CompatCanary**（[CognizenOrg/compatcanary](https://github.com/CognizenOrg/compatcanary)，MIT）是通用的 OpenAI 接口
  一致性扫描器：默认 `modern` 档发 7 个确定性实时探针（模型发现、Chat Completions、流式、工具调用、结构化输出、
  Responses API），给的是分数（`Score: 76/100`）加 PASS/FAIL。它的 README、兼容矩阵、changelog、探针源码里找不到
  "codex" 字样，最后一次 npm 发布 0.2.2（2026-07-10）、最后 push 2026-07-12。本工具只问一个更窄的问题，给的是四级判定
  而不是分数，且默认离线。
- **promptfoo**（[promptfoo/promptfoo](https://github.com/promptfoo/promptfoo)，2026-12-18 核查）是评测/红队框架：支持
  `openai:chat:` 与 `openai:responses:`，可用 `config.apiBaseUrl` 指向自定义网关，还提供跑本地 Codex CLI 的
  `openai:codex-sdk` provider。它的模型是"提示词 + 提供商 + 测试 + 断言"的评测套件，评判回答内容与行为；我在它的
  OpenAI/Codex provider 文档里**没有**找到端点方言一致性判定的功能（此为"未见"，不等于"不存在"）。
- **命名提醒**：npm 上的非 scoped 名字 `codex-compat` 已于 2026-10-18 被另一个无关项目占用（Codex 多代理请求的本地改写代理，
  [registry](https://registry.npmjs.org/codex-compat)），因此本包以非 scoped 名字 `codex-compat-cli` 发布。它的
  [LICENSE](https://github.com/DefetC/codex-compat/blob/main/LICENSE) 对源码是 MIT，但有一处例外：融合文档
  `config/prompts/deepseek-codex.md` 含第三方文本、不在该授权范围内——所以只写 "MIT" 是不准确的概括。
  它是**请求改写代理，不是一致性检查器**：它夹在客户端与厂商之间改写 Codex 多代理流量；本工具自己发请求、判断返回、
  不执行任何东西。两者没有共用代码，它也不是你要安装的那个包 —— `codex-compat-cli` 才是。

## 早期真实环境验证

我们注册并筛查了约 **35 家**供应商，其中识别出 **2 个**正样本。这是自选样本，不是有代表性的市场调研，不应被解读为整个市场的兼容率。**「约 35 家」是自报的计数**：注册与试过的总数没有留下完整台账、无法追溯，请不要把它当成检测结果。**能追溯的那部分已经入仓**：[docs/cases/screening-ledger.md](docs/cases/screening-ledger.md) 记了 **10 条编号记录（S01–S10）**——其中 **2 条带原始报告**，也就是这两个正样本 [gui/d03/samples/real-callbox.report.json](gui/d03/samples/real-callbox.report.json) 与 [gui/d03/samples/real-apiyi.report.json](gui/d03/samples/real-apiyi.report.json)（判定均为 `RESPONSES-COMPATIBLE`、`mode: live`、端点字段已清空、报告 SHA-256 可核）；另有 1 条历史记录（无原始 JSON）与 7 条**证据不全**的记录（早先的 `NOT-READY` 说法没有证据支持，不算协议负样本）。

在另一次真实环境测试中，官方 Codex CLI 通过一个已验证网关端到端跑通了两类会话：一次**纯文本任务**，以及一次**必须调用工具**的会话 —— 提示词要求执行 `echo codex-tool-round-trip-ok`，CLI 在本机把它跑掉，输出回到模型，回答引用了这段输出。该记录在受测配置下判定为 **PASS**（来自本仓库内 [docs/cases/l2-self-hosted-gateway.md](docs/cases/l2-self-hosted-gateway.md) 记载的独立端到端验收，**不是** `check` 的端点判定）。案卷同时写明它**没有**覆盖什么：那次工具会话由 CLI 的**内置 shell 工具**驱动，不是 Responses 的 `function_call` 线格式；**读文件、改代码与执行测试都没有被跑到**。

这证明了「该网关 + 该配置」下存在一条可用的集成路径。它不构成对供应商广泛兼容性、多网关覆盖、或跨模型与跨配置的通用兼容性的任何结论。

## 已测端点

这张表故意保持很短：只放维护者跑过的脱敏证据，从不写主机名，原始 JSON 留在仓库之外。它由
[端点报告模板](.github/ISSUE_TEMPLATE/endpoint-report.yml) 填起来——只收脱敏 JSON。

| 端点类型 | 网关 | 网关版本 | codex-compat | 日期 | 判定 |
| --- | --- | --- | --- | --- | --- |
| 公网主机 | 其他（仅支持流式的 Responses 网关） | — | 0.1.0 | 2026-12-18 | `NOT-READY` |
| 本机回环代理 | 回环代理后面的 OpenAI 兼容云网关 | — | 0.1.0 | 2026-12-18 | `RESPONSES-COMPATIBLE` |
| 自建网关 | 维护者本机启动的 LiteLLM 代理 | 1.114.0 | 0.1.2 | 2026-12-18 | `CODEX-READY` † |
| 第三方网关（L3） | 独立中转，流式 Responses | — | 探针 | 2026-12-19 | `NOT-READY`（有状态续接） |

† 0.1.2 测得，含已修正的 fixture-id 归因；待 0.1.6 重测确认。

**提交报告**：对你有权测试的网关运行后，用 [endpoint report](.github/ISSUE_TEMPLATE/endpoint-report.yml)
提交脱敏 JSON（工具自带脱敏层剥离密钥与主机，绝不粘贴密钥），注明网关类别/版本、模型、日期与工具版本。
失败报告与通过报告同样欢迎。入表前经维护者复核；判定只对该网关、模型与日期成立，不是认证。

- **L3 行**：独立第三方中转，流式文本与工具首轮 200，`previous_response_id` 续接与工具结果回传均 400，
  同一历史无状态重放成功——故障在有状态续接路径。负样本，2026-12-19 记录。
- **公网主机行**：该网关只接受 `stream: true`；非流式场景（`a`）收到 HTTP 400 `stream_required`，导致
  `A-HTTP-STATUS`、`A-JSON-ENVELOPE`、`A-OUTPUT-ITEM-TYPE` 失败。`b`（流式文本）、`d`（工具往返）、`e`（错误形状）
  通过；`c`（工具调用）也失败，未产出 `function_call` 项；另有 1 条 warning（`D-STATEFUL-CONTINUE`）。这不是通过，
  也不是认证——只是"只支持流式的网关"在一个同时会发 `stream: false` 的客户端眼里的样子。
- **本机回环行**：经由托管模型前面的回环代理测得，五个场景全过，判定 `RESPONSES-COMPATIBLE`，带 1 条 warning
  （`D-STATEFUL-CONTINUE`）。回环端点不是公网网关，列在这里只为完整。
- **自建网关行**：第一次摸到最高档 —— 五个场景全过，另列 6 条 warning 级检查，并用真实 Codex CLI（`0.179.0`）跑完了一次
  文本会话和一次"执行 shell 命令、把输出交回模型"的会话。完整记录见
  [L2 案例](docs/cases/l2-self-hosted-gateway.md)，其中也记下了这次运行在**本工具**里暴露的缺陷（冒烟把已带
  `/responses` 的地址写进了 CLI 配置，CLI 又加了一次，会话死在第一个 token 之前）。本地复现：自己起一个回环网关、
  指一个模型别名过去，然后：

```bash
export CODEX_COMPAT_API_KEY=…        # 你网关的密钥；绝不走 argv
node dist/cli.js check \
  --base-url http://127.0.0.1:4123/v1 --model codex-golden \
  --api-key-env CODEX_COMPAT_API_KEY --codex-smoke --timeout 60000 \
  --format json,md --out reports --out-base l2-self-hosted-gateway
# -> CODEX-READY，5/5 场景，6 条 warning，请求 7/8，超时 0
```

  装代理时 `[proxy]` extra **要再加** `a2a-sdk`：LiteLLM 1.114.0 只装 extra 会在启动时崩在
  `litellm/a2a_protocol/card_resolver.py:229`。冒烟前把 `codex` 放进 `PATH` —— 确认不了 CLI 的旗标时，工具拒绝猜。
- **为什么一次 `curl` 不够**：自建网关行对普通 `curl /responses` 回 HTTP 200、五个场景全过，却仍然挂
  `D-STATEFUL-CONTINUE`：带 `previous_response_id` 的后续回合被 HTTP 400 拒掉（`Previous response with id … not
  found`、`No fallback was attempted`）。硬依赖服务端状态的客户端会在工具往返的第二轮断掉，愿意重放整个 `input`
  数组的不会 —— 判定能留在 `CODEX-READY`，正是因为 CLI 重放了输入而不是失败。这类缺陷，200 看不见。
  **归因修正（0.1.3）**：这一行的 `400` 是 `codex-compat` 0.1.2 把 fixture 的模板 id 当成 `previous_response_id`
  发出去造成的，**不能**用来说明这个网关不支持状态续接 —— 案例文档里有完整修正说明，这一行从 0.1.3 起重新测。
  结论仍然立在失败的**形状**上：第二轮断掉，一次 `curl` 看不见。

一份真实报告也是 67 条被报出的断言分级从"对着 fixture 校准"变成"对着现实校准"的唯一途径。

## 仓库结构

```
codex-compat/
├── src/            工具本体 —— CLI、请求执行、校验器、四种报告渲染
│   ├── codex-smoke/    在一次性 CODEX_HOME 里驱动真实 Codex CLI 会话
│   ├── gateway/        本地协议网关（Messages ↔ Responses ↔ Chat Completions）
│   ├── mock/           内置假端点，以及它能施加的各种故障变形
│   ├── report/         终端、JSON、Markdown、HTML 四种渲染
│   ├── security/       请求限额、脱敏、URL 策略
│   └── validators/     断言注册表、断言收集器、事件状态机
├── tests/          vitest 全量测试（95 个文件、1139 个用例）
├── fixtures/       每个场景要重放的线上报文（手工构造）
├── examples/       归档的两次离线运行（mock 证据）
├── scripts/        npm run inventory / check:* / examples 背后的脚本
├── docs/           参考页、索引与 cases/ 案例，以及 README 里引用的图
└── .github/        CI 工作流（四个 job 实例）与 issue 模板
```

| 路径 | 是什么 | 谁来改 |
| --- | --- | --- |
| `src/` | 工具本体：每个模块一个职责 —— 参数解析、请求执行与计时、SSE 解析、校验器、报告。逐模块说明见 [`src/README.md`](src/README.md)。 | 加行为的人 |
| `src/codex-smoke/` | 唯一离开校验器自身进程的路径：在一次性 `CODEX_HOME` 里用真实 Codex CLI 打这个端点，报告里只出现该临时目录的目录名。 | 改冒烟路径或探测逻辑 |
| `src/gateway/` | 本地协议网关：按路径的协议检测、Messages ↔ Responses ↔ Chat Completions 请求/响应/SSE 翻译、按模型路由与回环服务。 | 改网关的协议映射时 |
| `src/mock/` | 内置假端点，以及把一个通过的报文变成失败的变形（`fail-no-tools`、`fail-bad-stream` 等）。运行和测试都就地启动它。 | 需要新的失败形态时 |
| `src/report/` | 四种渲染（终端、JSON、Markdown、HTML）与它们共用的覆盖率／脱敏辅助函数。 | 报告要加字段时 |
| `src/security/` | 护栏：请求限额及取值钳制、脱敏层、把主机分成 loopback／私有／公网的 URL 策略。 | 动限额、脱敏或 URL 处理时 |
| `src/validators/` | 检查逻辑的核心：`registry.ts`（每条断言 id、级别与修复项）、`assert.ts`（收集器）、`state.ts`（事件状态机）、`schemas.ts`（信封 schema）。 | 加断言 id 时 |
| `tests/` | 把这些主张逐条钉住的 vitest 测试，其中每个文件对应一个曾经真实存在的缺陷。[`tests/README.md`](tests/README.md) 逐个说明。 | 任何行为改动 |
| `fixtures/` | 各场景重放的线上报文：按字节生成（含故意跨 chunk 边界的 UTF-8 序列），过期即拒绝加载。清单见 [`fixtures/README.md`](fixtures/README.md)。 | 只改 `scripts/make-fixtures.mjs` |
| `examples/` | 两次归档运行 —— `examples/verdicts/pass/report.{json,md}` 与 `examples/verdicts/fail-no-tools/report.{json,md}` —— 访客无需密钥即可核对。 | `npm run build && npm run examples` |
| `scripts/` | `npm run inventory`、`check:placeholders`、`check:pack`、`examples` 与 fixtures 生成器背后的脚本；索引见 [`scripts/README.md`](scripts/README.md)。 | 增加工具时 |
| `docs/` | 参考页、索引与 `cases/` 下的真实案例；索引见 [`docs/README.md`](docs/README.md)。 | 被页面描述的行为变化时 |
| `.github/` | `workflows/ci.yml`（`verify`×2、`acceptance`、`release-gate` 四个 job 实例）以及 `PULL_REQUEST_TEMPLATE.md` 与 `ISSUE_TEMPLATE/` 下的四个模板。 | 改流水线或 issue 表单时 |
| `package.json` | 包名、版本、`codex-compat` 命令、发布用的 `files` 清单，以及所有 `npm run` 脚本（含 `prepublishOnly`）。 | 加脚本或改发布路径时 |
| `package-lock.json` | CI 里 `npm ci` 安装的精确依赖树。 | 只用 `npm install` |
| `tsconfig.json` | TypeScript 设置：`strict`、NodeNext 解析、不产出（产物由打包器生成）。 | 改编译严格度时 |
| `tsup.config.ts` | 两个入口（`cli`、`index`）的打包配置与 shebang banner。 | 改构建时 |
| `vitest.config.ts` | 测试发现规则，以及 `npm run verify` 强制执行的覆盖率阈值。 | 改测试或覆盖率策略时 |
| `eslint.config.js` | flat 版 lint 配置，其中包含禁用非空断言这条规则。 | 改 lint 策略时 |
| `.gitattributes` | 把仓库内所有文本钉成 LF，并把图片与 tarball 标为二进制。 | 很少 —— 行尾策略 |
| `.gitignore` | 把 `reports/`、`node_modules/`、tarball 与本地临时文件挡在历史之外。 | 新增生成物路径时 |
| `README.md`、`README.zh-CN.md` | 两个入口文档，描述同一个工具，都带这份结构说明。 | 用户可见行为变化时 |
| `CHANGELOG.md` | 按版本记录的 Keep-a-Changelog 条目。 | 每次发布 |
| `DECISIONS.md` | 架构决策及其理由，包括后来被推翻的那些。 | 设计决策变化时 |
| `ROADMAP.md` | 现在在范围内、以及故意不做的事。 | 范围变化时 |
| `CONTRIBUTING.md` | 如何构建、测试与提改动。 | 流程变化时 |
| `CODE_OF_CONDUCT.md` | 本仓库采用的 Contributor Covenant。 | 很少 |
| `LICENSE` | 本仓库自身代码与文本的 MIT 许可 —— 上面的命名说明解释了占用 npm 名字的那个无关项目。 | 不改 |

一条经验：需要解释的目录就在它旁边放一份自己的 `README.md`，索引里写清哪些文件属于这里 —— 这样访客在
GitHub 上点开任意目录都能直接看到说明，而不必去读代码。

## 贡献与许可

贡献流程、断言 id 约定、新增场景的必填项见 [CONTRIBUTING.md](CONTRIBUTING.md)；判定阶梯的每个非显然决策与理由见
[DECISIONS.md](DECISIONS.md)；路线见 [ROADMAP.md](ROADMAP.md)，变更见 [CHANGELOG.md](CHANGELOG.md)。
许可证：MIT，见 [LICENSE](LICENSE)。
