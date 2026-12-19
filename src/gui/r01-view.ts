/**
 * The R01 view model: a cross-project snapshot in, a separated page structure out.
 *
 * The point of this page is what it refuses to do. It does not fuse five different
 * statements into one badge, it does not turn "no evidence collected" into a pass or
 * a zero, and it does not offer actions on a run whose snapshot has expired or been
 * evicted. Each dimension is stated on its own line, with the basis it was read from.
 */
import { MISSING_TEXT } from './shared/view-helpers.js';

export type R01DimensionKey = 'processing' | 'privacy' | 'verification' | 'documentation' | 'export';

export type R01DimensionState = 'ok' | 'warn' | 'unknown' | 'stale';

export interface R01DimensionInput {
  key: R01DimensionKey;
  /** The statement itself, or null when nothing was collected for it. */
  value: string | null;
  state?: R01DimensionState;
  /** Where the value was read from; required so a reader can check it. */
  basis: string;
}

export interface R01Dimension extends R01DimensionInput {
  label: string;
  state: R01DimensionState;
  /** What is printed when `value` is null. Never `0`, never `通过`. */
  display: string;
  missing: boolean;
}

export interface R01ProjectInput {
  /** A stable id for the project, e.g. `codex-compat`. */
  id: string;
  name: string;
  /** A repository-relative or otherwise non-identifying source label. */
  source: string;
  /** When the snapshot was taken, ISO 8601, or null when unknown. */
  snapshotAt: string | null;
  /** True once the snapshot is older than the refresh window, or was evicted. */
  stale?: boolean;
  staleReason?: string | null;
  dimensions: R01DimensionInput[];
  notes?: string[];
}

export interface R01Project {
  id: string;
  name: string;
  source: string;
  snapshotAt: string | null;
  stale: boolean;
  staleReason: string | null;
  /** False whenever the snapshot is stale: an expired project must not look usable. */
  actionable: boolean;
  actionNote: string;
  dimensions: R01Dimension[];
  missingDimensions: number;
  notes: string[];
}

export interface R01View {
  banner: string;
  separationNote: string;
  generatedAt: string | null;
  snapshotNote: string;
  projects: R01Project[];
  empty: boolean;
  emptyNote: string;
}

export interface R01ViewInput {
  generatedAt?: string | null;
  snapshotNote?: string | null;
  projects: R01ProjectInput[];
  /** The moment staleness is judged against; the live page passes the current time. */
  now?: string | null;
}

const DIMENSION_ORDER: R01DimensionKey[] = ['processing', 'privacy', 'verification', 'documentation', 'export'];

const DIMENSION_LABELS: Record<R01DimensionKey, string> = {
  processing: '处理',
  privacy: '隐私',
  verification: '核验',
  documentation: '文档',
  export: '导出',
};

const SEPARATION_NOTE =
  '五个维度各自成行：处理状态、隐私确认、核验结论、文档齐备、导出可取回 —— 它们不合并成一个徽章，' +
  '也不新增五套状态机。任一行缺失都不得当作通过，缺失一律显示为「未提供」。';

function text(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function dimension(input: R01DimensionInput): R01Dimension {
  const value = text(input.value);
  const missing = value === null;
  const state: R01DimensionState = input.state ?? (missing ? 'unknown' : 'ok');
  return {
    key: input.key,
    label: DIMENSION_LABELS[input.key] ?? String(input.key),
    value,
    state: missing && state !== 'stale' ? 'unknown' : state,
    basis: input.basis,
    display: value ?? MISSING_TEXT,
    missing,
  };
}

/**
 * How long a snapshot stays usable. Staleness is decided when the page is built, not
 * when the snapshot is written: a file that was fresh last week must not keep looking
 * fresh because nothing rewrote it.
 */
const STALE_AFTER_HOURS = 24;

function isStale(input: R01ProjectInput, now: string | null): boolean {
  if (input.stale === true) {
    return true;
  }
  const taken = text(input.snapshotAt);
  if (taken === null || now === null) {
    return false;
  }
  const takenMs = Date.parse(taken);
  const nowMs = Date.parse(now);
  if (Number.isNaN(takenMs) || Number.isNaN(nowMs)) {
    return false;
  }
  return nowMs - takenMs > STALE_AFTER_HOURS * 3_600_000;
}

function project(input: R01ProjectInput, now: string | null): R01Project {
  const dropped = input.dimensions
    .filter((entry) => text(entry.value) === null)
    .map((entry) => DIMENSION_LABELS[entry.key] ?? String(entry.key));
  const dimensions = input.dimensions.map(dimension);
  const stale = isStale(input, now);
  const staleReason = text(input.staleReason);
  return {
    id: input.id,
    name: input.name,
    source: input.source,
    snapshotAt: input.snapshotAt,
    stale,
    staleReason,
    actionable: !stale,
    actionNote: stale
      ? `不可继续操作：快照${staleReason === null ? '已过期或已被驱逐' : `（${staleReason}）`}，需要重新采集后再谈后续动作。`
      : '可以查看：这不是对结果的判定，只是这份快照仍然新鲜。',
    dimensions,
    missingDimensions: dimensions.filter((entry) => entry.missing).length,
    notes: [...(input.notes ?? []), ...(dropped.length === 0 ? [] : [`未采集的维度：${dropped.join('、')} —— 一律显示「未提供」，不当作通过。`])],
  };
}

export function buildR01View(input: R01ViewInput): R01View {
  const now = text(input.now);
  const projects = input.projects.map((entry) => project(entry, now));
  const generatedAt = text(input.generatedAt);
  return {
    banner: '只读项目视图：数据来自本地快照，页面不触发任何检测，也不代表对项目的最终判定。',
    separationNote: SEPARATION_NOTE,
    generatedAt,
    snapshotNote:
      text(input.snapshotNote) ??
      (generatedAt === null
        ? `快照时间未提供：本页不推测采集时间（${MISSING_TEXT}）。`
        : `快照采集时间 ${generatedAt}；超出刷新窗口即视为过期，过期项不可继续操作。`),
    projects,
    empty: projects.length === 0,
    emptyNote: '尚未采集任何项目快照：请先运行快照脚本，本页不显示占位项目，也不推测状态。',
  };
}

/** The fixed order the five dimensions are printed in, shared with the renderer. */
export function dimensionOrder(): R01DimensionKey[] {
  return [...DIMENSION_ORDER];
}
