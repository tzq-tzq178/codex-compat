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
import { MISSING_TEXT } from './shared/view-helpers.js';

export type D01Mode = 'mock' | 'real';

export type D01RowState = 'ok' | 'warn' | 'missing' | 'refused';

export interface D01Row {
  key: string;
  label: string;
  value: string;
  state: D01RowState;
  note: string;
}

export interface D01ConfigInput {
  mode?: string | null;
  baseUrl?: string | null;
  model?: string | null;
  apiKeyEnv?: string | null;
  /** The execution side reports whether the named variable exists; null = unknown. */
  apiKeyPresent?: boolean | null;
  scenarios?: readonly string[] | null;
  mockScenario?: string | null;
  maxRequests?: number | null;
  timeoutMs?: number | null;
  idleTimeoutMs?: number | null;
  maxResponseBytes?: number | null;
  minLevel?: string | null;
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
  ready: boolean;
  blockers: string[];
}

const MOCK_CHOICES: MockScenarioName[] = MOCK_SCENARIOS.filter((name) => name !== 'off');

const SCENARIO_LABELS: Record<ScenarioId, string> = {
  a: 'a · 基线响应与流式解析',
  b: 'b · 事件完整性与终态',
  c: 'c · 工具调用',
  d: 'd · 会话续接（流式）',
  e: 'e · 传输与超时',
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

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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
    const confirmFlag = isPrivate ? '--allow-private' : '--allow-remote';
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

  const model = text(input.model) ?? DEFAULT_MODEL;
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
      requiresConfirmation = decision.requiresConfirmation;
      confirmField = decision.confirmField;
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
        blockers.push(`该端点需要显式确认：加上 ${decision.confirmFlag}`);
      }
    }
  }

  rows.push({
    key: 'model',
    label: '模型',
    value: model,
    state: 'ok',
    note: text(input.model) === null ? `未填写时用执行侧默认值 ${DEFAULT_MODEL}` : '来自本页输入',
  });
  args.push('--model', model);

  if (apiKeyEnv === null) {
    rows.push({
      key: 'api-key-env',
      label: '密钥引用（仅变量名）',
      value: MISSING_TEXT,
      state: mode === 'mock' ? 'ok' : 'warn',
      note: mode === 'mock' ? '模拟模式不需要密钥' : '真实模式需要一个环境变量名；值由执行侧解析，前端不接触密钥原值',
    });
  } else if (!isEnvVarName(apiKeyEnv)) {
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
      value: apiKeyEnv,
      state: input.apiKeyPresent === false ? 'warn' : 'ok',
      note:
        input.apiKeyPresent === false
          ? '该变量在执行侧不存在：先设置它，或换一个已存在的变量名（页面不会显示变量内容）'
          : '执行侧按变量名解析；页面从不接收、回显或记录密钥原值',
    });
    args.push('--api-key-env', apiKeyEnv);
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
      : `本次选择 ${selection.length} 个场景：${selection.join('、')}；D02 的进度分母以此为准`;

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

  const outDir = text(input.outDir);
  if (outDir !== null) {
    args.push('--out', outDir);
  }
  // The GUI always asks for the machine-readable set: D02 reads the JSON counters
  // and the report page renders from it, so `terminal` alone would leave nothing
  // on disk. The preview shows it, so the page and the run agree.
  args.push('--format', 'json,md,html');

  const ready = blockers.length === 0 && mode !== 'unset';
  const startLabel =
    mode === 'mock'
      ? '开始模拟检测（不外发请求）'
      : mode === 'real'
        ? '开始真实检测（会向所选端点发出请求）'
        : '请先选择模式';

  return {
    mode,
    modeLabel: mode === 'unset' ? MISSING_TEXT : mode === 'mock' ? '模拟' : '真实端点',
    startLabel,
    rows,
    // A refused form shows no summary: nothing would be run.
    args: blockers.length === 0 ? args : [],
    endpointLabel,
    endpointNote,
    requiresConfirmation,
    confirmField,
    choices,
    selectionNote,
    ready,
    blockers,
  };
}
