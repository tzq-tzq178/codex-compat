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
  verdictKind: V5VerdictKind;
  headline: string;
  level: string | null;
  demo: boolean;
  hasReport: boolean;
  report: unknown | null;
  result: V5ResultModel;
  mockScenario: string | null;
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
