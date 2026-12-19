/**
 * D04, the degraded history page the frozen matrix asks for: the list of existing
 * reports, opening one, and the redaction view of what a run recorded. Nothing here
 * searches, tags, bulk-edits or filters — those capabilities were frozen out of the
 * first version on purpose, and the page says so rather than hiding the absence.
 *
 * The two rules that shape every value below:
 *   - a run's configuration is shown as it was at detection time, never as the current
 *     input, and opening a report never writes back into it;
 *   - a record whose report file is gone, or that is past its window, keeps its row and
 *     loses its actions.
 */

/** How long a record stays an entry point; matching the workspace list. */
export const D04_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export const MISSING = '未提供';

export interface D04Limits {
  maxRequests: number | null;
  timeoutMs: number | null;
  idleTimeoutMs: number | null;
  maxResponseBytes: number | null;
}

/** The configuration as it was when the run started, recorded with the run. */
export interface D04ConfigSnapshot {
  mode: string;
  baseUrl: string | null;
  model: string | null;
  apiKeyEnv: string | null;
  scenarios: readonly string[];
  mockScenario: string | null;
  limits: D04Limits;
  minLevel: string | null;
  allowPrivate: boolean;
  allowRemote: boolean;
}

/** What the report file itself says, when one is still on disk. */
export interface D04ReportFacts {
  schemaVersion: string | null;
  toolVersion: string | null;
  generatedAt: string | null;
  model: string | null;
  mode: string | null;
  endpointDisplay: string | null;
  endpointClass: string | null;
  endpointNotes: readonly string[];
  verdictLevel: string | null;
  protocolCeiling: string | null;
  evidenceCeiling: string | null;
  scope: string | null;
  realCliTested: boolean | null;
}

export interface D04HistoryInput {
  runId: string;
  state: string;
  mode: string | null;
  startedAt: string | null;
  endedAt: string | null;
  reportPath: string | null;
  config: D04ConfigSnapshot | null;
  report: D04ReportFacts | null;
  /** The report file could not be read: the row stays, the open action does not. */
  reportMissing: boolean;
  /** A report directory with no run record: the report survives, its record does not. */
  recordMissing?: boolean;
}

export interface D04Field {
  label: string;
  value: string;
}

export interface D04EntryView {
  runId: string;
  at: string | null;
  atDisplay: string;
  stateWord: string;
  modeWord: string;
  /** True for a simulated run: history must keep the mock badge, never drop it. */
  mock: boolean;
  endpointDisplay: string;
  verdictLevel: string;
  reportPath: string;
  reportPresent: boolean;
  /** A report with no record beside it: the report is real, the run's facts are not. */
  recordMissing: boolean;
  stale: boolean;
  actionable: boolean;
  openHref: string | null;
  actionsNote: string;
  configRows: D04Field[];
  configMissing: boolean;
  redactionRows: D04Field[];
  ceilingNote: string;
}

export interface D04View {
  sourceNote: string;
  boundaryNote: string;
  snapshotNote: string;
  currentRows: D04Field[];
  currentNote: string;
  entries: D04EntryView[];
  unreadableCount: number;
  unreadableNote: string;
  empty: boolean;
  emptyNote: string;
  missingFileNote: string;
}

const SOURCE_NOTE =
  '列表来源：本机工作目录下 gui-reports/*/run.json 的运行记录（不是在扫描磁盘的历史库，也不含账号或云同步）。';
const BOUNDARY_NOTE =
  '降级版：只交付「报告列表 + 打开报告 + 脱敏配置查看」三项；搜索、标签、批量管理、复杂筛选是首版明确不做的能力，本页不提供。';
const SNAPSHOT_NOTE =
  '每一行左侧是检测时的配置快照（写进运行记录），右侧是当前输入；打开历史报告只读取，不会改写当前输入。';
const CURRENT_NOTE =
  '当前输入只用于对照显示：本页不会改写当前输入，也不因打开历史报告而发生任何隐式请求。';
const MISSING_FILE_NOTE = '报告文件缺失时保留记录本身并说明缺失，不给「打开报告」入口，也不显示可继续操作的假象。';
const EMPTY_NOTE = '没有可列出的历史报告：本页不显示占位记录，也不推测曾经运行过什么。';
const UNREADABLE_NOTE = '有记录文件无法解析：它们被计数而不是被静默跳过，需要人工处理。';
const STALE_NOTE_TAIL = '：只有查看入口，不能作为继续操作的入口（过期记录不再提供动作）。';

const CEILING_NOTE =
  'protocolCeiling 与 evidenceCeiling 按报告原文以等级显示，不做数值相减，也不自创百分比或综合等级。';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function atDisplay(at: string | null): string {
  return at === null ? MISSING : at;
}

function isStale(at: string | null, now: string | null): boolean {
  if (at === null || now === null) return false;
  const started = Date.parse(at);
  const reference = Date.parse(now);
  if (Number.isNaN(started) || Number.isNaN(reference)) return false;
  return reference - started > D04_STALE_AFTER_MS;
}

function configRows(config: D04ConfigSnapshot | null): { rows: D04Field[]; missing: boolean } {
  if (config === null) return { rows: [], missing: true };
  const limitRow = (label: string, value: number | null): D04Field => ({ label, value: value === null ? MISSING : String(value) });
  return {
    rows: [
      { label: '模式', value: text(config.mode) ?? MISSING },
      { label: '端点', value: text(config.baseUrl) ?? MISSING },
      { label: '模型', value: text(config.model) ?? MISSING },
      { label: '密钥来源', value: text(config.apiKeyEnv) ?? MISSING },
      { label: '场景', value: config.scenarios.length === 0 ? MISSING : config.scenarios.join('/') },
      { label: 'Mock 场景', value: text(config.mockScenario) ?? MISSING },
      limitRow('请求上限', config.limits.maxRequests),
      limitRow('单请求超时', config.limits.timeoutMs),
      limitRow('空闲超时', config.limits.idleTimeoutMs),
      limitRow('响应字节上限', config.limits.maxResponseBytes),
      { label: '判定下限', value: text(config.minLevel) ?? MISSING },
      { label: '私网确认', value: config.allowPrivate ? '已显式允许' : '未允许' },
      { label: '第三方确认', value: config.allowRemote ? '已显式允许' : '未允许' },
    ],
    missing: false,
  };
}

function redactionRows(report: D04ReportFacts | null): D04Field[] {
  if (report === null) return [{ label: '脱敏字段', value: `${MISSING}（报告文件缺失或无法解析）` }];
  return [
    { label: '端点显示（报告内已脱敏）', value: text(report.endpointDisplay) ?? MISSING },
    { label: '端点类别', value: text(report.endpointClass) ?? MISSING },
    {
      label: '端点备注',
      value: report.endpointNotes.length === 0 ? MISSING : report.endpointNotes.join('；'),
    },
    { label: '报告声明的模型', value: text(report.model) ?? MISSING },
    { label: '报告版本', value: [text(report.schemaVersion), text(report.toolVersion)].filter((part) => part !== null).join(' / ') || MISSING },
    { label: 'protocolCeiling（按报告原文）', value: text(report.protocolCeiling) ?? MISSING },
    { label: 'evidenceCeiling（按报告原文）', value: text(report.evidenceCeiling) ?? MISSING },
    { label: '范围', value: text(report.scope) ?? MISSING },
    { label: '真实 CLI 已验证', value: report.realCliTested === null ? MISSING : report.realCliTested ? '是' : '否' },
  ];
}

export function buildD04View(input: {
  entries: readonly D04HistoryInput[];
  currentConfig: D04ConfigSnapshot | null;
  currentLabel?: string;
  unreadableCount?: number;
  now?: string | null;
}): D04View {
  const now = input.now ?? null;
  const entries = input.entries.map((entry): D04EntryView => {
    const at = text(entry.startedAt);
    const stale = isStale(at, now);
    const reportPresent = entry.reportMissing !== true && text(entry.reportPath) !== null && entry.report !== null;
    const mock = entry.mode === 'mock';
    const actionable = !stale && reportPresent;
    const config = configRows(entry.config);
    const recordMissing = entry.recordMissing === true;
    return {
      runId: entry.runId,
      at,
      atDisplay: atDisplay(at),
      stateWord: text(entry.state) ?? MISSING,
      modeWord: mock ? '模拟（不外发）' : entry.mode === 'real' ? '真实端点（会外发）' : MISSING,
      mock,
      endpointDisplay: text(entry.report?.endpointDisplay) ?? text(entry.config?.baseUrl) ?? MISSING,
      verdictLevel: text(entry.report?.verdictLevel) ?? MISSING,
      reportPath: text(entry.reportPath) ?? MISSING,
      reportPresent,
      recordMissing,
      stale,
      actionable,
      openHref: actionable ? `/report/${entry.runId}` : null,
      actionsNote: stale
        ? `记录已过期${STALE_NOTE_TAIL}`
        : entry.reportMissing
          ? '报告文件缺失：保留记录与说明，不提供打开入口。'
          : recordMissing
            ? '没有运行记录：报告文件仍在，但当时的配置与结束状态无从核对，只显示报告内的字段。'
            : '可以打开报告（只读；不改写当前输入）。',
      configRows: config.rows,
      configMissing: config.missing,
      redactionRows: redactionRows(entry.report),
      ceilingNote: CEILING_NOTE,
    };
  });

  const current = configRows(input.currentConfig);
  return {
    sourceNote: SOURCE_NOTE,
    boundaryNote: BOUNDARY_NOTE,
    snapshotNote: SNAPSHOT_NOTE,
    currentRows: current.rows,
    currentNote: input.currentConfig === null ? `${CURRENT_NOTE}（当前输入未提供）` : CURRENT_NOTE,
    entries,
    unreadableCount: input.unreadableCount ?? 0,
    unreadableNote: (input.unreadableCount ?? 0) > 0 ? `${input.unreadableCount} 个记录文件无法解析。${UNREADABLE_NOTE}` : UNREADABLE_NOTE,
    empty: entries.length === 0,
    emptyNote: EMPTY_NOTE,
    missingFileNote: MISSING_FILE_NOTE,
  };
}

/** The detail pane: the selected record's own facts, or a plain refusal to invent them. */
export function selectedEntry(view: D04View, runId: string | null): D04EntryView | null {
  if (runId === null) return null;
  return view.entries.find((entry) => entry.runId === runId) ?? null;
}

export function reportFactsFrom(report: unknown): D04ReportFacts | null {
  if (report === null || typeof report !== 'object') return null;
  const root = report as Record<string, unknown>;
  const verdict = (root.verdict ?? {}) as Record<string, unknown>;
  const endpoint = (root.endpoint ?? {}) as Record<string, unknown>;
  const tool = (root.tool ?? {}) as Record<string, unknown>;
  const notes = Array.isArray(endpoint.notes) ? endpoint.notes.filter((entry): entry is string => typeof entry === 'string') : [];
  return {
    schemaVersion: text(root.schemaVersion),
    toolVersion: text(tool.version),
    generatedAt: text(root.generatedAt),
    model: text(root.model),
    mode: text(root.mode),
    endpointDisplay: text(endpoint.display),
    endpointClass: text(endpoint.class),
    endpointNotes: notes,
    verdictLevel: text(verdict.level),
    protocolCeiling: text(verdict.protocolCeiling),
    evidenceCeiling: text(verdict.evidenceCeiling),
    scope: text(verdict.scope),
    realCliTested: typeof verdict.realCliTested === 'boolean' ? verdict.realCliTested : null,
  };
}

export function configSnapshotFrom(record: unknown): D04ConfigSnapshot | null {
  if (record === null || typeof record !== 'object') return null;
  const root = record as Record<string, unknown>;
  const config = root.config;
  if (config === null || typeof config !== 'object') return null;
  const value = config as Record<string, unknown>;
  const limits = (value.limits ?? {}) as Record<string, unknown>;
  const scenarios = Array.isArray(value.scenarios) ? value.scenarios.filter((entry): entry is string => typeof entry === 'string') : [];
  return {
    mode: text(value.mode) ?? MISSING,
    baseUrl: text(value.baseUrl),
    model: text(value.model),
    apiKeyEnv: text(value.apiKeyEnv),
    scenarios,
    mockScenario: text(value.mockScenario),
    limits: {
      maxRequests: numberOrNull(limits.maxRequests),
      timeoutMs: numberOrNull(limits.timeoutMs),
      idleTimeoutMs: numberOrNull(limits.idleTimeoutMs),
      maxResponseBytes: numberOrNull(limits.maxResponseBytes),
    },
    minLevel: text(value.minLevel),
    allowPrivate: value.allowPrivate === true,
    allowRemote: value.allowRemote === true,
  };
}
