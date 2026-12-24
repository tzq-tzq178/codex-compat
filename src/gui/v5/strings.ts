/**
 * UI copy for the v5 (0.3) surface. Every user-visible string lives here so the
 * interface can be translated later without touching render logic.
 *
 * This release ships Chinese copy only; the English dictionary is deliberately
 * absent rather than half-written. Diagnostic report labels live in both
 * languages in `result.ts`, because that report is copied out of the page.
 */
export const V5_STRINGS: Record<string, string> = {
  brand: 'codex-compat',
  'brand.sub': '本地检测台',
  'nav.detect': '检测',
  'nav.myApi': '我的 API',
  'nav.messages': '消息',
  'nav.aria': '主导航',

  // ---- detect page ----
  'detect.eyebrow': '检测',
  'detect.heading': '你的 API，三种协议都能跑吗？',
  'detect.lede':
    '填好地址、密钥和模型，一次检测 OpenAI Responses、OpenAI Chat Completions 与 Anthropic Messages，看看它能不能跑 Codex。',
  'detect.protocols.aria': '三种协议',
  'detect.protocols.responses.name': 'OpenAI Responses',
  'detect.protocols.responses.detail': '完整检测：文本、流式、工具调用、多轮续接、错误形态',
  'detect.protocols.chat.name': 'OpenAI Chat Completions',
  'detect.protocols.chat.detail': '最小探测：发一次文本请求，确认能正常回复',
  'detect.protocols.messages.name': 'Anthropic Messages',
  'detect.protocols.messages.detail': '最小探测：发一次文本请求，确认能正常回复',
  'detect.protocols.note':
    'OpenAI Responses 由现有检测器跑完整场景；另外两种协议各发一次真实文本请求，只确认能建立对话，不代表完整兼容。',
  'detect.mode.label': '检测方式',
  'detect.mode.real': '真实端点',
  'detect.mode.mock': '离线演示',
  'detect.mode.mockNote': '离线演示：不发任何网络请求，用模拟网关把整个流程跑一遍。',
  'detect.mode.realNote':
    '真实检测：点「开始检测」后会向你填写的地址发出真实请求：现有检测器最多 8 个请求，Chat Completions 与 Messages 各 1 个探测请求。',
  'detect.field.baseUrl': 'API 地址',
  'detect.field.baseUrl.placeholder': 'https://你的网关地址/v1',
  'detect.field.apiKey': '密钥',
  'detect.field.apiKey.placeholder': '粘贴你的 API 密钥',
  'detect.field.apiKey.hint': '不回显、不记录；页面刷新后需要重新填写。',
  'detect.field.apiKey.notice':
    '检测在本机运行，密钥仅用于请求你指定的 API 服务。报告默认隐藏敏感信息，检测可能产生 API 费用。',
  'detect.field.model': '模型',
  'detect.field.model.placeholder': '例如 gpt-5-codex，可直接手填',
  'detect.btn.start': '开始检测',
  'detect.btn.demo': '用离线演示跑一遍（不发请求）',
  'detect.btn.fetchModels': '自动获取',
  'detect.model.toolsNote':
    '列出了模型 ≠ 密钥能调用 ≠ 能通过协议检测。自动获取只会发一次模型列表请求，不会逐个检测模型。',
  'detect.model.searchPlaceholder': '搜索模型…',
  'detect.model.manualLabel': '手动填写模型名',
  'detect.model.lookupHint': '模型字段始终可以手动填写，不会被列表锁定。',
  'detect.model.lookupOk': '已获取 {n} 个模型：可搜索、可点选，也可以继续手填。',
  'detect.model.lookupEmpty': '模型列表为空，请手动填写模型名。',
  'detect.model.lookupFailed': '获取模型列表失败：{reason}。可以手动填写模型名。',
  'detect.model.lookupNeedUrl': '请先填写 API 地址。',
  'detect.model.lookupStale': '地址或密钥已修改，旧列表作废，请重新获取。',
  'detect.stale': '地址或模型已变化，上一次检测结果已标记过期；旧配置不可再复制。',
  'detect.stale.link': '查看上次结果',
  'detect.hostCleared': '服务主机已变更，请重新填写密钥。',
  'detect.status.needMode': '尚未选择检测方式：选了才会进入下一步。',
  'detect.status.needFields': '还差一点：按字段下面的提示补全。',
  'detect.status.ready': '准备就绪：点击「开始检测」。',
  'status.readyMock': '准备就绪：离线演示不发任何网络请求，点击「开始检测」即可。',
  'detect.error.baseUrl': 'API 地址需要是 http:// 或 https:// 开头的完整地址。',
  'detect.error.apiKey': '请填写密钥，或在高级选项里指定本机环境变量。',
  'detect.error.model': '请选择或手动填写模型名。',
  'detect.error.mode': '请先选择检测方式：真实端点，或离线演示。',
  'detect.error.consent':
    '真实端点会发送真实请求：现有检测器最多 8 个请求，Chat Completions 与 Messages 各 1 个探测请求，请先确认后运行。',
  'detect.consent.label':
    '我确认会向填写的地址发送真实请求（现有检测器最多 8 个请求，Chat Completions 与 Messages 各 1 个探测请求）。',
  'detect.consent.envHint': '密钥来自环境变量：',
  'detect.advanced.title': '高级选项',
  'detect.advanced.mockScenario': '离线演示场景（pass / fail-no-tools）',
  'detect.advanced.maxRequests': '最多请求数',
  'detect.advanced.timeout': '单次超时（毫秒）',
  'detect.advanced.scenarios': '只测指定场景（留空 = 全部）',
  'detect.advanced.allowPrivate': '允许访问本机 / 内网地址',
  'detect.advanced.allowRemote': '允许请求外网地址',

  // ---- running page ----
  'run.eyebrow': '运行中',
  'run.title': '正在检测…',
  'run.lede': '每一步都由真实检测事件驱动，耗时来自真实请求。',
  'run.stop': '停止检测',
  'run.stopNote': '停止只保证不再启动后续请求，不承诺在途请求已经取消。',
  'run.report': '查看结果',
  'run.overview': '检测进度',
  'run.failure.title': '失败原因',

  // ---- result page ----
  'result.eyebrow': '结果',
  'result.title': '检测结果',
  'result.mockTag': '模拟',
  'result.expired':
    '检测后你修改了地址、模型或密钥：旧结果已过期，旧配置不可复制、旧模型列表已失效，请重新检测。',
  'result.again': '重新检测',
  'result.next': '下一步',
  'result.q.can': '它能做什么？',
  'result.q.problem': '它有什么问题？',
  'result.q.use': '我该怎么使用？',
  'result.protocols.title': '三种协议的结果',
  'result.protocols.note':
    'OpenAI Responses 来自现有检测器的完整检查；OpenAI Chat Completions 与 Anthropic Messages 各来自一次最小文本探测，只说明该协议能否建立对话。',
  'access.title': '能不能接入 Codex',
  'access.native.label': '原生 Responses',
  'access.conversion.label': '转换接入（Chat Completions）',
  'access.fallback.used': '本次使用了兜底：转换接入',
  'access.fallback.unused': '本次没有使用兜底',
  'access.fallback.costsTitle': '兜底的代价',
  'access.polling': '检测还在进行，本页会自动刷新；结束后结论会自动更新。',
  'access.pollTimeout': '自动刷新超时，已停止等待。请刷新本页查看最新状态。',
  'access.pollFailed': '读取运行进度失败，已停止自动刷新。请刷新本页查看最新状态。',
  'protocol.status.passed': '通过',
  'protocol.status.failed': '失败',
  'protocol.status.running': '检测中',
  'protocol.status.no-result': '无结果',
  'protocol.status.not-run': '未执行',
  'run.protocols.title': '协议探测',
  'result.evidence.title': '证据',
  'result.evidence.note': '协议检测通过 ≠ 真实 Codex 会话已验证。',
  'result.evidence.noteDetail':
    '下面是协议层的请求重放结果：本工具没有运行真实 Codex 会话，也没有验证代码编辑等真实客户端能力。',
  'result.evidence.steps': '请求阶段',
  'result.evidence.statuses': '状态码',
  'result.evidence.counts': '检查项',
  'result.evidence.tested': '已验证范围（协议重放）',
  'result.evidence.notTested': '未验证项',
  'result.evidence.requests': '请求',
  'result.evidence.noEvidence': '还没有可显示的检查项。',
  'result.problems.none': '没有发现需要处理的问题。',
  'result.problems.critical': '关键问题',
  'result.problems.warning': '警告',
  'result.problems.missing': '还没有检测结果，先完成一次检测。',
  'result.can.empty': '这次检测还没有得到可以确认的能力。',
  'result.can.protocolCaveat': '以上只代表协议层能力，不代表真实 Codex 会话已经可用。',
  'result.usage.list': '使用方式',
  'result.config.title': '接入 Codex 的配置片段',
  'result.config.copy': '复制配置',
  'result.config.copied': '已复制',
  'result.config.copyFailed': '复制失败：请手动全选下面的文本复制。',
  'result.config.notAvailable': '按这次结论，不提供正常接入配置。',
  'result.config.reasons.mock': '这是一次模拟演示，不能作为真实端点的配置依据。',
  'result.config.reasons.expired': '检测结果已过期，旧配置不可复制。',
  'result.config.expiredButton': '检测结果已过期，不可复制',
  'result.config.reasons.blocked': '账户或端点的访问被阻断，先解决问题再重新检测。',
  'result.config.reasons.limited': '检测未完成或结论有限，先补齐验证再配置。',
  'result.config.reasons.fail': '协议检测未通过，先修复问题再配置。',
  'result.config.reasons.stopped': '检测被停止，没有可用结论。',
  'result.config.reasons.running': '检测还在进行中。',
  'result.config.reasons.noSnapshot': '本次运行没有留下地址与模型快照，无法生成配置。',
  'result.report.title': '复制给客服的诊断报告（已脱敏）',
  'result.report.zh': '中文版',
  'result.report.en': 'English version',
  'result.report.open': '预览诊断报告',
  'result.report.previewTitle': '诊断报告预览（确认后才会复制）',
  'result.report.previewCopy': '预览并复制',
  'result.report.armed': '已展开全文，请核对后再点一次「确认复制」。',
  'result.report.confirm': '确认复制',
  'result.report.cancel': '关闭',
  'result.report.copied': '已复制到剪贴板',
  'result.report.copyFailed': '复制失败：请手动全选下面的报告文本复制。',
  'result.report.download': '显示全文',

  // ---- steps ----
  'step.connect': '连接与基础对话',
  'step.connect.note': '第一次请求是否返回合法响应',
  'step.chat': '多轮对话',
  'step.chat.note': '带历史继续对话',
  'step.stream': '流式输出',
  'step.stream.note': '流式事件是否按顺序完整',
  'step.tools': '工具调用',
  'step.tools.note': '工具调用与结果回传',
  'step.continue': '多轮续接',
  'step.continue.note': '续接时不丢失上下文',
  'step.status.pass': '通过',
  'step.status.warn': '通过（有警告）',
  'step.status.fail': '未通过',
  'step.status.blocked': '被阻断',
  'step.status.notTested': '未检测',
  'step.status.running': '检测中',
  'step.status.stopped': '已停止',
  'step.status.notRun': '未开始',

  // ---- states ----
  'state.notRun': '还没有检测',
  'state.notRun.next': '选好检测方式，填好三件事，然后点「开始检测」。',
  'state.running': '检测进行中',
  'state.running.next': '等待检测结束，或停止检测。',
  'state.stopped': '检测已停止',
  'state.stopped.next': '停止后不会再有后续请求；重新检测才能得到完整结论。',
  'state.failed': '运行没有完成',
  'state.failed.next': '先看错误提示，修复后重新检测。',
  'state.expired': '结果已过期',
  'state.expired.next': '地址、模型或密钥改过了，请重新检测。',

  // ---- verdict kinds ----
  'verdict.protocolPass': '协议检测通过',
  'verdict.protocolPass.mock': '协议检测通过（模拟演示）',
  'verdict.protocolPass.why': '协议层的关键检查都通过了。',
  'verdict.protocolFail': '协议检测未通过',
  'verdict.protocolFail.why': '有必须通过的关键检查没有通过。',
  'verdict.limited': '结论有限',
  'verdict.limited.why': '检测没有跑完整，或关键能力未测出。',
  'verdict.accountBlocked': '被账户或端点阻断',
  'verdict.accountBlocked.why': '对方返回了鉴权、余额、配额或限流类状态码，后面的步骤没有继续检测。',
  'verdict.operational': '端点当前不可用',
  'verdict.operational.why': '端点返回了服务层错误或不存在的路径。',
  'verdict.notMeasured': '没测出结果',
  'verdict.notMeasured.why': '这次运行没有留下可以下结论的结果。',

  // ---- empty pages ----
  'myApi.title': '我的 API',
  'myApi.empty': '还没有保存的 API。',
  'myApi.emptyBody': '本地历史与保存功能会在后续版本提供；当前只显示真实数据，没有数据时就是空的。',
  'myApi.cta': '去检测',
  'messages.title': '消息',
  'messages.empty': '还没有消息。',
  'messages.emptyBody': '客服诊断报告在检测结果页生成并复制，这里没有需要显示的会话。',
  'messages.cta': '去检测',

  // ---- footer ----
  'footer.local': '页面在本机运行，仅绑定回环地址；页面本身不保存密钥。',
};

/**
 * Look up a copy key. Unknown keys return the key wrapped in `?` so a missing
 * translation is visible in the page instead of silently blank.
 */
export function t(key: string, vars: Record<string, string | number> = {}): string {
  const raw = V5_STRINGS[key];
  const template = raw === undefined ? `?${key}?` : raw;
  return template.replace(/\{(\w+)\}/g, (_all, name: string) => {
    const value = vars[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

/** Escape a value for HTML text and attribute context. */
export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
