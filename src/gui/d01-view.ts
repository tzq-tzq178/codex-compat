/**
 * D01 (new check) as a view model.
 *
 * Everything the page shows is derived from what the execution side would
 * actually pass to the CLI, and `args` is the load-bearing part of that: it is
 * what proves a mock configuration never turns into a real request
 * configuration, and it is what the tests assert on. Nothing here resolves a
 * key: the page carries the variable *name*, the execution side resolves it.
 */
import { DEFAULT_MODEL, SCENARIOS, type ScenarioId } from '../constants.js';
import { MOCK_SCENARIOS, type MockScenarioName } from '../config.js';
import { ABSOLUTE_LIMITS, DEFAULT_LIMITS } from '../security/limits.js';
import { endpointTypeLabel, evaluateUrlPolicy } from '../security/url-policy.js';
import { MISSING_TEXT, SCENARIO_DESCRIPTIONS } from './shared/view-helpers.js';

export type D01Mode = 'mock' | 'real';

export type D01RowState = 'ok' | 'warn' | 'missing' | 'refused';

export interface D01Row {
  key: string;
  label: string;
  value: string;
  state: D01RowState;
  note: string;
}

/**
 * Where the key comes from. `value` = the operator typed it into the page's password box and the
 * page hands it to the child process's environment; `name` = they named an environment variable
 * and the CLI resolves it; `none` = nothing was given. The value itself never reaches this view
 * model — only this fact about it does, so no command preview or test can carry it by accident.
 */
export type D01KeySource = 'value' | 'name' | 'none';

/** What the execution side's `/v1/models` probe did, when it ran. */
export interface D01ModelLookup {
  /**
   * P0-4: `empty` is its own outcome. An endpoint that answers with a well-formed but empty list has
   * answered — it is neither a success (there is nothing to pick) nor a malformed response, and the
   * two used to be the same state, so a working endpoint read as a broken one.
   */
  state: 'ok' | 'empty' | 'failed';
  /**
   * Why it failed, as a class rather than a sentence: the page prints a human line for each,
   * and the class is what the tests assert on so wording can change without moving the meaning.
   */
  reasonClass?: string | null;
  /** The execution side's own reading of the failure (status code, address class, …). */
  reasonText?: string | null;
  models?: readonly string[] | null;
}

export interface D01ConfigInput {
  mode?: string | null;
  baseUrl?: string | null;
  model?: string | null;
  apiKeyEnv?: string | null;
  /** The execution side reports whether the named variable exists; null = unknown. */
  apiKeyPresent?: boolean | null;
  keySource?: D01KeySource | string | null;
  modelLookup?: D01ModelLookup | null;
  scenarios?: readonly string[] | null;
  mockScenario?: string | null;
  maxRequests?: number | null;
  timeoutMs?: number | null;
  idleTimeoutMs?: number | null;
  maxResponseBytes?: number | null;
  minLevel?: string | null;
  /**
   * P0-1: the operator's explicit consent to send real requests. It is required for every real
   * run, whatever the address class, because a clickable button must never be the whole
   * authorisation for traffic leaving the machine.
   */
  consent?: boolean | null;
  /** P0-7: a manual override for the model select, for endpoints whose list is unreachable. */
  modelManual?: string | null;
  allowPrivate?: boolean;
  allowRemote?: boolean;
  /**
   * Where the run writes its report. The page shows it inside the command preview
   * so that the preview and the executed argv are the same string — a run id is
   * chosen before the run starts for exactly this reason.
   */
  outDir?: string | null;
}

export interface D01ScenarioChoice {
  id: ScenarioId;
  label: string;
  selected: boolean;
}

export interface D01View {
  mode: D01Mode | 'unset';
  modeLabel: string;
  /** The button text carries the mode: a real run sends requests, a mock run does not. */
  startLabel: string;
  /** True for the offline demo: the page labels it as one, and its result is never a real finding. */
  isDemo: boolean;
  /** Where the key would come from — the command line only ever carries the variable name. */
  keySource: D01KeySource;
  /** The model the form would submit, whether it came from the list or from typing. */
  modelValue: string;
  /**
   * The manual field's own text, kept apart from `modelValue` so a re-render hands back what the
   * operator typed instead of an empty box (P0-2, third path: a precheck round trip used to lose it).
   */
  modelManualValue: string;
  /** The ids the `/v1/models` probe returned; empty when the probe did not run or failed. */
  modelOptions: string[];
  modelLookupState: 'ok' | 'empty' | 'failed' | 'not-run';
  /** A human line when the list could not be fetched; null when there is nothing to explain. */
  modelLookupNote: string | null;
  rows: D01Row[];
  /** What the execution side would run, verbatim. Empty while the form is not ready. */
  args: string[];
  endpointLabel: string;
  endpointNote: string;
  /**
   * Whether the endpoint needs an explicit consent, and which form field carries it.
   * The start page renders it as a checkbox so the operator can actually give that
   * consent from the page rather than by editing the command line.
   */
  requiresConfirmation: boolean;
  confirmField: string;
  choices: D01ScenarioChoice[];
  selectionNote: string;
  /**
   * P0-2: which advanced fields differ from the defaults, so the collapsed section carries a
   * visible marker and "I changed something" is never invisible after the form is folded away.
   */
  advancedNote: string;
  ready: boolean;
  blockers: string[];
}

const MOCK_CHOICES: MockScenarioName[] = MOCK_SCENARIOS.filter((name) => name !== 'off');

const SCENARIO_LABELS: Record<ScenarioId, string> = {
  a: `a · ${SCENARIO_DESCRIPTIONS.a}`,
  b: `b · ${SCENARIO_DESCRIPTIONS.b}`,
  c: `c · ${SCENARIO_DESCRIPTIONS.c}`,
  d: `d · ${SCENARIO_DESCRIPTIONS.d}`,
  e: `e · ${SCENARIO_DESCRIPTIONS.e}`,
};

function text(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function isEnvVarName(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

/**
 * The classes the `/v1/models` probe can fail with. The page prints one human line per class
 * so a failure is never silent, and never dressed up as "no models offered".
 */
const MODEL_LOOKUP_REASONS: Record<string, string> = {
  'url-policy': '该地址需要先显式确认（私网或第三方端点），未确认前不发出任何请求',
  'no-key': '没有可用的 Key',
  unreachable: '地址不可达（DNS、连接、代理或 TLS 失败）',
  'http-status': '端点没有返回可用的模型列表',
  'bad-shape': '返回的 JSON 不是 OpenAI 兼容的模型列表',
  // P0-4: the class an empty-but-well-formed list carries, so it is never read as a broken response.
  'empty-list': '端点返回的模型列表里没有可用的模型 id',
  timeout: '请求超时',
};

function modelLookupReason(lookup: D01ModelLookup | null | undefined): string {
  const shown =
    typeof lookup?.reasonText === 'string' && lookup.reasonText.trim() !== '' ? lookup.reasonText.trim() : null;
  const byClass = MODEL_LOOKUP_REASONS[lookup?.reasonClass ?? ''];
  if (shown !== null) {
    return byClass === undefined ? shown : `${byClass}（${shown}）`;
  }
  return byClass ?? '未给出原因';
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * P0-2: a limit the operator typed has to reach the command line. The CLI flags take strings, so
 * a value that is present but not a finite number is left out rather than rendered as "NaN".
 */
function digitsOrNull(value: unknown): string | null {
  const parsed = numberOrNull(value);
  return parsed === null ? null : String(parsed);
}

function limitRow(key: string, label: string, value: number | null, fallback: number, ceiling: number): D01Row {
  if (value === null) {
    return { key, label, value: `${fallback}（默认）`, state: 'ok', note: `执行侧上限 ${ceiling}` };
  }
  if (value < 1 || value > ceiling) {
    return { key, label, value: String(value), state: 'refused', note: `超出允许范围 1–${ceiling}：执行侧会拒绝这次运行` };
  }
  return { key, label, value: String(value), state: 'ok', note: `执行侧上限 ${ceiling}` };
}

/** `evaluateUrlPolicy` throws on what it cannot classify; the page must say so, not hide it. */
function urlDecisionFor(baseUrl: string, allowPrivate: boolean, allowRemote: boolean): {
  label: string;
  note: string;
  requiresConfirmation: boolean;
  confirmFlag: string;
  confirmField: string;
  classified: boolean;
} {
  try {
    const decision = evaluateUrlPolicy(baseUrl, { allowPrivate, allowRemote });
    const isPrivate = decision.class === 'private-network';
    // Loopback needs no flag at all: neither branch of the consent maps onto it, and saying
    // `--allow-remote` for a local address would be a lie about what the flag does.
    const confirmFlag = isPrivate ? '--allow-private' : decision.class === 'public' ? '--allow-remote' : '';
    return {
      label: endpointTypeLabel(decision.class),
      note: decision.notes.join('；') === '' ? '地址分类结论见网址策略' : decision.notes.join('；'),
      requiresConfirmation: decision.requiresConfirmation,
      confirmFlag,
      // The form carries the consent as a checkbox; the CLI reads the flag. The two
      // names are kept next to each other so the page never invents a third spelling.
      confirmField: isPrivate ? 'allowPrivate' : 'allowRemote',
      classified: true,
    };
  } catch (error) {
    return {
      label: '来源归属未确认',
      note: `无法从地址本身分类（${error instanceof Error ? error.message : String(error)}）；结论等级不因未知来源而提升`,
      requiresConfirmation: false,
      confirmFlag: '',
      confirmField: '',
      classified: false,
    };
  }
}

export function buildD01View(input: D01ConfigInput): D01View {
  const mode: D01Mode | 'unset' = input.mode === 'mock' || input.mode === 'real' ? input.mode : 'unset';
  const blockers: string[] = [];
  const rows: D01Row[] = [];
  const args: string[] = ['check'];

  // P0-7: the select carries the fetched list; the manual field wins when it is filled in, so an
  // endpoint whose list cannot be fetched stays testable without javascript.
  const modelManual = text(input.modelManual);
  const model = modelManual ?? text(input.model) ?? DEFAULT_MODEL;
  const apiKeyEnv = text(input.apiKeyEnv);
  const baseUrl = text(input.baseUrl);
  const mockScenario = text(input.mockScenario) ?? 'pass';

  rows.push({
    key: 'mode',
    label: '模式',
    value:
      mode === 'unset' ? MISSING_TEXT : mode === 'mock' ? '模拟（内置假端点，不发出网络请求）' : '真实端点（会向外发出请求）',
    state: mode === 'unset' ? 'missing' : 'ok',
    note: mode === 'unset' ? '尚未选择模式；两种模式不互相继承配置' : '切换模式会重新计算预检',
  });

  if (mode === 'unset') {
    blockers.push('尚未选择模式：模拟（不外发）或真实端点（会外发请求）');
  }

  let endpointLabel = MISSING_TEXT;
  let endpointNote = '未选择模式，暂无端点判定';
  let requiresConfirmation = false;
  let confirmField = '';

  if (mode === 'mock') {
    const valid = MOCK_CHOICES.includes(mockScenario as MockScenarioName);
    endpointLabel = '模拟端点（内置）';
    endpointNote =
      baseUrl === null
        ? '模拟模式不使用 --base-url：该字段在本模式下被忽略'
        : '模拟模式不使用 --base-url：该字段在本模式下被忽略，也不会进入真实请求的配置';
    rows.push({
      key: 'mock-scenario',
      label: '模拟场景',
      value: mockScenario,
      state: valid ? 'ok' : 'refused',
      note: valid ? '来自内置假端点，不外发请求' : `未知的模拟场景；可用值：${MOCK_CHOICES.join('、')}`,
    });
    rows.push({
      key: 'endpoint-owner',
      label: '来源归属',
      value: '来源归属未确认',
      state: 'warn',
      note: '模拟运行没有真实归属；报告带模拟标识，结论不会被解释为真实验证',
    });
    if (!valid) {
      blockers.push(`模拟场景 ${mockScenario} 不存在`);
    }
  } else if (mode === 'real') {
    if (baseUrl === null) {
      rows.push({ key: 'base-url', label: '端点 base-url', value: MISSING_TEXT, state: 'missing', note: '真实模式必须给出端点' });
      blockers.push('真实模式必须给出 --base-url');
    } else {
      const decision = urlDecisionFor(baseUrl, input.allowPrivate === true, input.allowRemote === true);
      endpointLabel = decision.label;
      endpointNote = decision.note;
      // P0-1: every real run carries a consent checkbox, not only the classes the CLI gates.
      // The page's own rule is the stricter one: no consent, no start button.
      requiresConfirmation = true;
      confirmField = 'consent';
      const consent = input.consent === true;
      rows.push({
        key: 'base-url',
        label: '端点 base-url',
        value: baseUrl,
        state: decision.classified ? 'ok' : 'warn',
        note: decision.note,
      });
      rows.push({
        key: 'endpoint-owner',
        label: '来源归属',
        value: decision.classified ? `已分类：${decision.label}` : '来源归属未确认',
        state: decision.classified ? 'ok' : 'warn',
        note: '归属只按地址分类，不从 URL 名称推断服务方；无法分类时结论等级不提升',
      });
      if (decision.requiresConfirmation) {
        blockers.push(`该端点需要显式确认：勾选下面的确认框（等价于 CLI 参数 ${decision.confirmFlag}）`);
      }
      if (!consent) {
        blockers.push('真实检测需要显式确认：勾选「我确认这个端点是我有权测试的」后才可启动');
      }
      if (!decision.classified) {
        // A clicked start button is what the first flow offers, so an address that cannot be
        // classified has to stop the page rather than turn into a usage error in a child
        // process the visitor never sees. Nothing is sent either way; this way they are told.
        blockers.push(`地址无法分类：${decision.note}`);
      }
    }
  }

  const modelOptions = [
    ...new Set(
      (input.modelLookup?.models ?? [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id !== ''),
    ),
  ];
  // P0-4: every outcome says something, and `empty` says its own thing. A silent success reads as
  // "no models offered", a silent "not run yet" reads as a failure the page is hiding, and "已获取 0
  // 个模型" reads as a success nobody can act on — that last one is why `empty` exists.
  const lookupState = input.modelLookup?.state;
  const modelLookupState: D01View['modelLookupState'] =
    lookupState === 'empty' || (lookupState === 'ok' && modelOptions.length === 0)
      ? 'empty'
      : lookupState === 'ok'
        ? 'ok'
        : lookupState === 'failed'
          ? 'failed'
          : 'not-run';
  const modelLookupNote =
    modelLookupState === 'ok'
      ? `已从 ${baseUrl ?? '端点'}/v1/models 获取 ${modelOptions.length} 个模型：从下拉里选一个，或手动填写。`
      : modelLookupState === 'empty'
        ? '端点无模型可列：在「模型」里手动填写一个名字，检测照常进行。'
        : modelLookupState === 'failed'
          ? `未能自动获取模型列表：${modelLookupReason(input.modelLookup)}。可以手动填写模型名，检测照常进行。`
          : '尚未查询模型列表：填好地址后（真实检测）会自动查询一次；也可以直接手动填写模型名。';

  rows.push({
    key: 'model',
    label: '模型',
    value: model,
    state: 'ok',
    note:
      modelLookupState === 'ok'
        ? `来自 ${baseUrl ?? '端点'}/v1/models 的 ${modelOptions.length} 个模型；也可以手动填写`
        : modelLookupState === 'empty'
          ? '端点没有可选的模型列表；这里填的名字会被直接使用'
          : text(input.model) === null
            ? `未填写时用执行侧默认值 ${DEFAULT_MODEL}`
            : '来自本页输入',
  });
  args.push('--model', model);

  // A caller that names a variable without saying where the key comes from means the old route:
  // the name travels, the CLI resolves it. Only an explicit `value` switches to the env hand-off.
  const keySource: D01KeySource =
    input.keySource === 'value' || input.keySource === 'name'
      ? input.keySource
      : input.keySource === 'none'
        ? 'none'
        : apiKeyEnv === null
          ? 'none'
          : 'name';
  const namedKey = keySource === 'name' ? apiKeyEnv : null;

  if (keySource === 'value') {
    rows.push({
      key: 'api-key',
      label: '密钥',
      value: '已填入（值不进命令、日志或报告）',
      state: 'ok',
      note: '执行侧把值放进子进程的环境变量 CODEX_COMPAT_API_KEY：预览的命令、运行快照与报告里都不会出现它。',
    });
  } else if (namedKey === null) {
    rows.push({
      key: 'api-key',
      label: '密钥',
      value: MISSING_TEXT,
      state: mode === 'mock' ? 'ok' : 'missing',
      note:
        mode === 'mock'
          ? '模拟模式不需要密钥'
          : '真实模式需要一个 Key：填入后由执行侧放进子进程环境变量，页面不记录它的值；只有变量名进命令。',
    });
    if (mode === 'real') {
      blockers.push('真实模式需要一个 Key：填入 Key（值只经执行侧传给子进程，不进命令、日志或报告），或改用环境变量名');
    }
  } else if (!isEnvVarName(namedKey)) {
    rows.push({
      key: 'api-key-env',
      label: '密钥引用（仅变量名）',
      value: '已拒绝',
      state: 'refused',
      note: '只接受环境变量名（形如 MY_KEY）。密钥值不经过前端：把值放进环境变量，由执行侧读取。',
    });
    blockers.push('密钥引用不是合法的环境变量名');
  } else {
    rows.push({
      key: 'api-key-env',
      label: '密钥引用（仅变量名）',
      value: namedKey,
      state: input.apiKeyPresent === false ? 'warn' : 'ok',
      note:
        input.apiKeyPresent === false
          ? '该变量在执行侧不存在：先设置它，或换一个已存在的变量名（页面不会显示变量内容）'
          : '执行侧按变量名解析；页面从不接收、回显或记录密钥原值',
    });
    args.push('--api-key-env', namedKey);
    if (mode === 'real' && input.apiKeyPresent === false) {
      blockers.push(`真实模式需要一个存在的密钥变量：${namedKey} 在执行侧不存在（页面不会显示变量内容）`);
    }
  }

  const selection = (input.scenarios ?? []).filter((id): id is ScenarioId => (SCENARIOS as readonly string[]).includes(id));
  const choices: D01ScenarioChoice[] = SCENARIOS.map((id) => ({
    id,
    label: SCENARIO_LABELS[id],
    selected: selection.includes(id),
  }));
  const selectionNote =
    selection.length === 0
      ? '未勾选任何场景时运行全部五个场景；D02 的进度分母以本次实际选择为准'
      : selection.length === 1
        ? `本次选择 1 个场景：${selection.join('、')}；执行侧的 --only 只跑这一个（这是受限运行，退出码仍按受限口径）。`
        : `本次选择 ${selection.length} 个场景：${selection.join('、')}；但执行侧的 --only 一次只能限定一个场景，所以这次仍会跑全部五个——进度页的分母按全部五个显示，不按勾选项显示。`;

  rows.push(limitRow('max-requests', '请求预算 --max-requests', numberOrNull(input.maxRequests), DEFAULT_LIMITS.maxRequests, ABSOLUTE_LIMITS.maxRequests));
  rows.push(limitRow('timeout', '单次交换超时 --timeout (ms)', numberOrNull(input.timeoutMs), DEFAULT_LIMITS.timeoutMs, ABSOLUTE_LIMITS.timeoutMs));
  rows.push(limitRow('idle-timeout', '空闲超时 --idle-timeout (ms)', numberOrNull(input.idleTimeoutMs), DEFAULT_LIMITS.idleTimeoutMs, ABSOLUTE_LIMITS.idleTimeoutMs));
  rows.push(limitRow('max-response-bytes', '响应体积上限 --max-response-bytes', numberOrNull(input.maxResponseBytes), DEFAULT_LIMITS.maxResponseBytes, ABSOLUTE_LIMITS.maxResponseBytes));

  // A limit the execution side would reject must block the start button rather
  // than produce a run that instantly fails with a usage error.
  for (const key of ['max-requests', 'timeout', 'idle-timeout', 'max-response-bytes']) {
    const limit = rows.find((entry) => entry.key === key);
    if (limit !== undefined && limit.state === 'refused') {
      blockers.push(`${limit.label} ${limit.value} 超出允许范围：执行侧会拒绝这次运行`);
    }
  }

  if (mode === 'mock') {
    args.push('--mock', mockScenario);
  } else if (mode === 'real' && baseUrl !== null) {
    args.push('--base-url', baseUrl);
    if (input.allowPrivate === true) {
      args.push('--allow-private');
    }
    if (input.allowRemote === true) {
      args.push('--allow-remote');
    }
  }

  const minLevel = text(input.minLevel);
  if (minLevel !== null) {
    args.push('--min-level', minLevel);
  }

  // P0-2: the advanced fields reach the process, or the folded section is decoration. `--only`
  // takes exactly one scenario, so a single choice is expressed on the command line and a wider
  // one is reported in `selectionNote` instead of being silently dropped.
  if (selection.length === 1) {
    const only = selection[0];
    if (only !== undefined) args.push('--only', only);
  }
  const advancedLimits: Array<[string, string | null]> = [
    ['--max-requests', digitsOrNull(input.maxRequests)],
    ['--timeout', digitsOrNull(input.timeoutMs)],
    ['--idle-timeout', digitsOrNull(input.idleTimeoutMs)],
    ['--max-response-bytes', digitsOrNull(input.maxResponseBytes)],
  ];
  for (const [flag, value] of advancedLimits) {
    if (value !== null) args.push(flag, value);
  }

  const outDir = text(input.outDir);
  if (outDir !== null) {
    args.push('--out', outDir);
  }
  // The GUI always asks for the machine-readable set: D02 reads the JSON counters
  // and the report page renders from it, so `terminal` alone would leave nothing
  // on disk. The preview shows it, so the page and the run agree.
  args.push('--format', 'json,md,html');

  // P0-2: the advanced fields are part of the same form as the first screen, so a change there is
  // a change to *this* run. The marker names them, because a folded section is invisible and
  // "quietly different from the defaults" is exactly how a run surprises its own operator.
  const advanced: string[] = [];
  if (numberOrNull(input.maxRequests) !== null) advanced.push(`请求预算=${String(input.maxRequests)}`);
  if (numberOrNull(input.timeoutMs) !== null) advanced.push(`单次交换超时=${String(input.timeoutMs)}ms`);
  if (numberOrNull(input.idleTimeoutMs) !== null) advanced.push(`空闲超时=${String(input.idleTimeoutMs)}ms`);
  if (numberOrNull(input.maxResponseBytes) !== null) advanced.push(`响应体积上限=${String(input.maxResponseBytes)}`);
  if (text(input.minLevel) !== null) advanced.push(`最低判定等级=${String(text(input.minLevel))}`);
  if (text(input.apiKeyEnv) !== null) advanced.push('密钥引用');
  if (selection.length > 0) advanced.push(`场景选择=${selection.join('、')}`);
  if (mode === 'mock' && mockScenario !== 'pass') advanced.push(`模拟场景=${mockScenario}`);
  const advancedNote =
    advanced.length === 0 ? '高级选项全部是默认值（未改动）' : `已改动 ${advanced.length} 项：${advanced.join('；')}`;

  const ready = blockers.length === 0 && mode !== 'unset';
  const startLabel =
    mode === 'mock'
      ? '开始模拟检测（不外发请求）'
      : mode === 'real'
        ? '开始真实检测（会向所选端点发出请求）'
        : '先选择检测方式（按钮已禁用）';

  return {
    mode,
    modeLabel: mode === 'unset' ? MISSING_TEXT : mode === 'mock' ? '模拟' : '真实端点',
    startLabel,
    isDemo: mode === 'mock',
    keySource,
    modelValue: model,
    modelManualValue: modelManual ?? '',
    modelOptions,
    modelLookupState,
    modelLookupNote,
    rows,
    // A refused form shows no summary: nothing would be run.
    args: blockers.length === 0 ? args : [],
    endpointLabel,
    endpointNote,
    requiresConfirmation,
    confirmField,
    choices,
    selectionNote,
    advancedNote,
    ready,
    blockers,
  };
}
