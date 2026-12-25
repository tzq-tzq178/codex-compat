/**
 * The local history of finished runs, derived from the run records and reports on disk.
 *
 * Nothing here is stored twice: the entries are a view of `run.json` + `codex-compat-report.json`
 * and use the same `buildV5Result` the result page uses, so a history row can never say something
 * the report page would not. Comparisons reuse the report layer's own `compareToBaseline`, so a
 * "worse than last time" here has the same rules as `--baseline` on the command line.
 *
 * Privacy: the run record on disk already carries a masked address (`redactorForRun` masks any
 * non-loopback host before writing). History compares and groups by that masked value only — it
 * never sees (and never stores) the address a real run was pointed at.
 */
import { compareToBaseline } from '../../report/baseline.js';
import type { BaselineComparison, Level, ReportEnvelope, Status, VerdictLevel } from '../../types.js';
import { buildV5Result, type V5ResultModel, type V5VerdictKind } from './result.js';
import { assessVerifyRecord, configIdOfRecord, recordHasChecks } from './setup.js';
import type { SetupCheck, VerifyRecord } from './setup.js';

/** History rows include the wizard's verification records, whose kind is not a report verdict. */
export type HistoryVerdictKind =
  | V5VerdictKind
  | 'verify-passed'
  | 'verify-failed'
  | 'verify-running'
  | 'verify-unknown';

/** The projection the CLI's own baseline comparison reads from one report. */
interface ComparisonReport {
  schemaVersion: string;
  tool: { name: string; version: string };
  generatedAt: string;
  mode: 'mock' | 'live';
  verdict: { level: VerdictLevel; realCliTested: boolean; incomplete: boolean };
  assertions: Array<{ id: string; name: string; level: Level; status: Status }>;
}

export interface HistorySource {
  /** The parsed `run.json` record, as `listRuns()` returns it. */
  record: Record<string, unknown>;
  /** The parsed `codex-compat-report.json`, or null when it is missing or unreadable. */
  report: unknown | null;
}

export interface HistoryEntry {
  runId: string;
  state: string;
  mode: 'mock' | 'real';
  startedAt: string | null;
  endedAt: string | null;
  model: string | null;
  /** The masked endpoint (or the readable loopback address), for display. */
  endpointDisplay: string;
  /** Grouping key: mode + masked address + model. Never shown. */
  groupKey: string;
  verdictKind: HistoryVerdictKind;
  headline: string;
  level: string | null;
  demo: boolean;
  hasReport: boolean;
  report: unknown | null;
  result: V5ResultModel | null;
  mockScenario: string | null;
  /** A report run, or one verification attempt started from the setup wizard. */
  kind: 'run' | 'verify';
  /** The saved configuration this record belongs to, when the record carries one. */
  configId: string | null;
  /** The wizard's four checks, for a verification record. Null for a report run. */
  checks: SetupCheck[] | null;
  failureStage: string | null;
  /** 通过 / 失败 / 验证中 / 未知 — only verification records carry this word. */
  statusWord: string | null;
  /** Fields this record lacks that a verdict would need (shown as 未知, never guessed). */
  missingFields: string[];
}

export interface HistoryChangeRow {
  id: string;
  name: string;
  level: string;
  from: string;
  to: string;
  kind: 'regression' | 'improvement' | 'neutral';
}

export interface HistoryComparison {
  previousRunId: string;
  previousStartedAt: string | null;
  comparable: boolean;
  direction: BaselineComparison['direction'];
  directionLabel: string;
  levelBefore: string | null;
  levelAfter: string | null;
  regressions: number;
  improvements: number;
  changed: HistoryChangeRow[];
}

const DIRECTION_LABEL: Record<BaselineComparison['direction'], string> = {
  regressed: '比上次差',
  improved: '比上次好',
  mixed: '有好有坏',
  unchanged: '没有变化',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function buildEntry(source: HistorySource): HistoryEntry | null {
  const record = source.record;
  const runId = text(record.runId);
  if (runId === null) return null;
  if (record.kind === 'verify') return buildVerifyEntry(record, runId);
  const state = text(record.state) ?? 'unknown';
  const mode: 'mock' | 'real' = record.mode === 'mock' ? 'mock' : 'real';
  const config = isRecord(record.config) ? record.config : null;
  const rawBaseUrl = text(config?.baseUrl) ?? '';
  const mockScenario = text(config?.mockScenario);
  const report = isRecord(source.report) ? source.report : null;
  const result = buildV5Result({
    report: report ?? undefined,
    runState: state,
    expired: false,
    config: null,
    reportPath: null,
  });
  const headline =
    report === null && state === 'completed' ? '报告文件缺失或无法读取' : result.headline;
  const endpointDisplay = result.endpointDisplay ?? (rawBaseUrl !== '' ? rawBaseUrl : '—');
  const model = result.model ?? text(config?.model);
  const configId = configIdOfRecord(record.configId);
  return {
    runId,
    state,
    mode,
    startedAt: text(record.startedAt),
    endedAt: text(record.endedAt),
    model,
    endpointDisplay,
    groupKey: `${mode}\u0000${rawBaseUrl}\u0000${model ?? ''}`,
    verdictKind: result.verdictKind,
    headline,
    level: result.level,
    demo: result.demo,
    hasReport: report !== null,
    report,
    result,
    mockScenario,
    kind: 'run',
    configId,
    checks: null,
    failureStage: text(record.failureStage),
    statusWord: null,
    // A record written before 0.8 has no configuration link: the fields it does carry stay
    // readable, and anything a verdict would need is listed here instead of being inferred.
    missingFields: configId === null ? ['配置关联'] : [],
  };
}

/** A readable endpoint for history pages: drop any query string or fragment a token could hide in. */
function displayUrl(value: string | null): string | null {
  if (value === null || value === '') return null;
  return value.split(/[?#]/)[0] ?? value;
}

const VERIFY_STATE_WORDS: Record<string, string> = {
  running: '验证中',
  pending: '验证中',
};

/**
 * A setup-wizard verification record. Its state is the same five-word vocabulary the setup page
 * uses; a record missing the check list keeps every item at 未知 instead of scoring it.
 */
function buildVerifyEntry(record: Record<string, unknown>, runId: string): HistoryEntry {
  const state = text(record.state) ?? 'unknown';
  const configId = configIdOfRecord(record.configId);
  const stored = record as unknown as VerifyRecord;
  const assessment = assessVerifyRecord(stored);
  const checks = assessment.checks;
  const running = VERIFY_STATE_WORDS[state] !== undefined;
  // The same reading every other surface uses: 通过 needs the complete four-check evidence, an
  // explicit failed row wins over a self-reported ok:true, everything else short of that is 未知.
  const statusWord = running ? '验证中' : assessment.resultWord === '通过' ? '通过' : assessment.resultWord === '失败' ? '失败' : '未知';
  const verdictKind: HistoryVerdictKind = running
    ? 'verify-running'
    : statusWord === '通过'
      ? 'verify-passed'
      : statusWord === '失败'
        ? 'verify-failed'
        : 'verify-unknown';
  const missingFields: string[] = [];
  if (configId === null) missingFields.push('配置关联');
  if (!recordHasChecks(stored)) missingFields.push('检查项');
  const model = text(record.model);
  const baseUrl = displayUrl(text(record.baseUrl));
  return {
    runId,
    state,
    mode: 'real',
    startedAt: text(record.startedAt),
    endedAt: text(record.endedAt),
    model,
    endpointDisplay: baseUrl ?? '—',
    groupKey: `verify\u0000${configId ?? ''}\u0000${model ?? ''}`,
    verdictKind,
    // Only a trusted 通过 may repeat the record's own headline. A failed or unknown reading must
    // not put "最小调用成功" (or similar self-reported wording) next to the word that contradicts it.
    headline:
      statusWord === '通过'
        ? (text(record.headline) ?? '接入通过：最小调用成功')
        : `接入验证：${statusWord}`,
    level: null,
    demo: false,
    hasReport: false,
    report: null,
    result: null,
    mockScenario: null,
    kind: 'verify',
    configId,
    checks,
    failureStage: text(record.failureStage),
    statusWord,
    missingFields,
  };
}

/** Build the list, newest first. Records without a usable id are skipped silently (the caller counted them). */
export function buildHistoryEntries(sources: HistorySource[]): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  for (const source of sources) {
    if (!isRecord(source.record)) continue;
    const entry = buildEntry(source);
    if (entry !== null) entries.push(entry);
  }
  return entries.sort((a, b) => {
    const left = a.startedAt ?? '';
    const right = b.startedAt ?? '';
    return left < right ? 1 : left > right ? -1 : 0;
  });
}

/**
 * The previous entry for `index`: the most recent older record with the same mode, masked address
 * and model. Returns null when this is the first run of its group.
 */
export function previousEntry(entries: HistoryEntry[], index: number): HistoryEntry | null {
  const current = entries[index];
  if (current === undefined) return null;
  for (let at = index + 1; at < entries.length; at += 1) {
    const candidate = entries[at];
    if (candidate !== undefined && candidate.groupKey === current.groupKey) return candidate;
  }
  return null;
}

const LEVEL_VALUES = new Set<VerdictLevel>([
  'NOT-READY',
  'RESPONSES-COMPATIBLE',
  'CODEX-SMOKE-TESTED',
  'CODEX-READY',
]);
const STATUS_VALUES = new Set<Status>(['pass', 'fail', 'warn', 'skip']);

function asComparisonReport(report: unknown): ComparisonReport | null {
  if (!isRecord(report)) return null;
  const verdict = report.verdict;
  if (!isRecord(verdict)) return null;
  const level = typeof verdict.level === 'string' ? (verdict.level as VerdictLevel) : null;
  if (level === null || !LEVEL_VALUES.has(level)) return null;
  if (typeof verdict.realCliTested !== 'boolean') return null;
  if (report.mode !== 'mock' && report.mode !== 'live') return null;
  if (!Array.isArray(report.assertions)) return null;
  const assertions: ComparisonReport['assertions'] = [];
  for (const row of report.assertions) {
    if (!isRecord(row)) return null;
    if (
      typeof row.id !== 'string' ||
      typeof row.name !== 'string' ||
      (row.level !== 'critical' && row.level !== 'warning') ||
      typeof row.status !== 'string' ||
      !STATUS_VALUES.has(row.status as Status)
    ) {
      return null;
    }
    assertions.push({ id: row.id, name: row.name, level: row.level as Level, status: row.status as Status });
  }
  return {
    schemaVersion: typeof report.schemaVersion === 'string' ? report.schemaVersion : 'unknown',
    tool: isRecord(report.tool)
      ? {
          name: typeof report.tool.name === 'string' ? report.tool.name : '',
          version: typeof report.tool.version === 'string' ? report.tool.version : '',
        }
      : { name: '', version: '' },
    generatedAt: typeof report.generatedAt === 'string' ? report.generatedAt : '',
    mode: report.mode,
    verdict: {
      level,
      realCliTested: verdict.realCliTested,
      incomplete: verdict.incomplete === true,
    },
    assertions,
  };
}

/**
 * `compareToBaseline` accepts the full report shape, but only reads the fields projected here.
 * Unused columns are filled with the type's neutral values; none of them affect the comparison.
 */
function projectionOf(report: ComparisonReport): Pick<ReportEnvelope, 'assertions' | 'verdict' | 'mode'> {
  const verdict = {
    level: report.verdict.level,
    realCliTested: report.verdict.realCliTested,
    incomplete: report.verdict.incomplete,
  } as unknown as ReportEnvelope['verdict'];
  const assertions = report.assertions.map((row) => ({
    ...row,
    scenario: 'a',
    expected: '',
    actual: '',
    evidence: '',
  })) as unknown as ReportEnvelope['assertions'];
  return { mode: report.mode, verdict, assertions };
}

/**
 * Compare `current` against `previous` with the CLI's own rules. Returns null when either report
 * is missing or not shaped like a report (a comparison would be invented, not measured).
 */
export function buildHistoryComparison(current: HistoryEntry, previous: HistoryEntry): HistoryComparison | null {
  const before = asComparisonReport(previous.report);
  const after = asComparisonReport(current.report);
  if (before === null || after === null) return null;
  const comparison = compareToBaseline(before, projectionOf(after));
  const changed: HistoryChangeRow[] = comparison.changed.map((change) => ({
    id: change.id,
    name: change.name,
    level: change.level,
    from: change.from,
    to: change.to,
    kind: change.kind,
  }));
  return {
    previousRunId: previous.runId,
    previousStartedAt: previous.startedAt,
    comparable: comparison.comparable,
    direction: comparison.direction,
    directionLabel: comparison.comparable ? DIRECTION_LABEL[comparison.direction] : '无法直接比较',
    levelBefore: before.verdict.level,
    levelAfter: after.verdict.level,
    regressions: changed.filter((change) => change.kind === 'regression').length,
    improvements: changed.filter((change) => change.kind === 'improvement').length,
    changed,
  };
}

/** Which runs have a mock configuration that can be re-run directly (no key, no consent needed). */
export function canRerunDirectly(entry: HistoryEntry): boolean {
  return entry.mode === 'mock' && entry.mockScenario !== null;
}

export interface HistoryReportRow {
  id: string;
  kind: 'run' | 'verify';
  entry: 'detect' | 'wizard';
  startedAt: string | null;
  endedAt: string | null;
  state: string;
  configId: string | null;
  /** 通过 / 失败 / 验证中 / 未知 for a verification record; null for a report run. */
  status: string | null;
  verdictKind: string;
  failureStage: string | null;
  checks: Array<{ id: string; label: string; status: string; word: string }> | null;
  missingFields: string[];
  headline: string;
}

export interface HistoryReport {
  schema: 'codex-compat-history-report/1';
  generatedAt: string;
  rows: HistoryReportRow[];
}

/** One row per record with what a reviewer needs to compare items: id, time, checks, missing fields. */
export function buildHistoryReport(entries: HistoryEntry[], generatedAt: string): HistoryReport {
  return {
    schema: 'codex-compat-history-report/1',
    generatedAt,
    rows: entries.map((entry) => ({
      id: entry.runId,
      kind: entry.kind,
      entry: entry.kind === 'verify' ? 'wizard' : 'detect',
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      state: entry.state,
      configId: entry.configId,
      status: entry.statusWord,
      verdictKind: entry.verdictKind,
      failureStage: entry.failureStage,
      checks:
        entry.checks === null
          ? null
          : entry.checks.map((check) => ({ id: check.id, label: check.label, status: check.status, word: check.word })),
      missingFields: entry.missingFields,
      headline: entry.headline,
    })),
  };
}

/** The status word for an assertion row in the comparison table (never the bare machine token). */
export function statusLabel(status: string): string {
  switch (status) {
    case 'pass':
      return '通过';
    case 'fail':
      return '失败';
    case 'warn':
      return '警告';
    case 'skip':
      return '未测';
    case 'absent':
      return '上次没有';
    default:
      return status;
  }
}
