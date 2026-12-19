/**
 * The R06 view model: the export confirmation panel, read-only.
 *
 * The frozen matrix keeps the four export formats and cuts the requirement for a
 * standalone top-level page, so this page is a panel that a reader reaches from the
 * document side. Two rules shape the model and neither is a formatting choice:
 * availability is only ever claimed with the measurement behind it, and the panel
 * never stands in for the exported file — the matrix requires the *file* to be checked.
 */
import { MISSING_TEXT } from './shared/view-helpers.js';

export type R06Availability = 'available' | 'conditional' | 'unavailable' | 'unmeasured';

export interface R06FormatInput {
  key: string;
  label: string;
  /** True only when this round actually produced or re-checked the format. */
  measured: boolean;
  /** Meaningful only when `measured` is true. */
  available?: boolean;
  /** Why it is available, conditional, planned or unmeasured — always shown. */
  basis: string;
}

export interface R06Format {
  key: string;
  label: string;
  availability: R06Availability;
  display: string;
  basis: string;
}

export interface R06ExportRecordInput {
  format: string;
  sizeBytes: number | null;
  sha256: string | null;
  when: string | null;
  /** `pre-fix` artifacts are baseline evidence, not proof the defect is gone. */
  phase: 'baseline' | 'verified';
  note: string;
}

export interface R06ExportRecord {
  format: string;
  sizeDisplay: string;
  sha256: string | null;
  when: string | null;
  phase: 'baseline' | 'verified';
  phaseLabel: string;
  note: string;
}

export interface R06FactInput {
  key: string;
  label: string;
  /** null means the fact was not established this round. */
  established: boolean | null;
  basis: string;
}

export interface R06Fact {
  key: string;
  label: string;
  established: boolean | null;
  state: 'ok' | 'unknown';
  display: string;
  basis: string;
}

export interface R06View {
  generatedAt: string | null;
  source: string;
  banner: string;
  formats: R06Format[];
  exports: R06ExportRecord[];
  recovery: R06Fact[];
  privacy: R06Fact[];
  separationNote: string;
  finalFileRule: string;
  notDelivered: string[];
  empty: boolean;
  emptyNote: string;
}

const AVAILABILITY_WORDS: Record<R06Availability, string> = {
  available: '可用',
  conditional: '条件可用',
  unavailable: '不可用',
  unmeasured: '未在本版复核',
};

export function buildR06View(input: {
  generatedAt?: string | null;
  source: string;
  formats: R06FormatInput[];
  exports?: R06ExportRecordInput[];
  recovery?: R06FactInput[];
  privacy?: R06FactInput[];
  notDelivered?: string[];
}): R06View {
  const formats = input.formats.map((entry) => {
    const availability: R06Availability = !entry.measured
      ? 'unmeasured'
      : entry.available === true
        ? 'available'
        : entry.available === false
          ? 'unavailable'
          : 'conditional';
    return {
      key: entry.key,
      label: entry.label,
      availability,
      display: AVAILABILITY_WORDS[availability],
      basis: entry.basis,
    };
  });

  const exports = (input.exports ?? []).map((entry) => ({
    format: entry.format,
    sizeDisplay: entry.sizeBytes === null ? MISSING_TEXT : `${entry.sizeBytes.toLocaleString('en-US')} B`,
    sha256: entry.sha256,
    when: entry.when,
    phase: entry.phase,
    phaseLabel: entry.phase === 'verified' ? '本版已复核' : '前置基线（修复前）',
    note: entry.note,
  }));

  const toFacts = (entries: R06FactInput[] | undefined): R06Fact[] =>
    (entries ?? []).map((entry) => ({
      key: entry.key,
      label: entry.label,
      established: entry.established,
      state: entry.established === null ? 'unknown' : 'ok',
      display:
        entry.established === null ? MISSING_TEXT : entry.established ? '已确立' : '未确立',
      basis: entry.basis,
    }));

  const empty = formats.length === 0 && exports.length === 0;

  return {
    generatedAt: input.generatedAt ?? null,
    source: input.source,
    banner:
      '本页只呈现导出侧既有事实与修复证据：可用性必须带依据，没有复核过的格式一律写「未在本版复核」，不靠页面状态代替对导出文件的核对。',
    formats,
    exports,
    recovery: toFacts(input.recovery),
    privacy: toFacts(input.privacy),
    separationNote:
      '报告导出与 SOP 隐私导出是两组业务语义，不得合并为一个状态：本页只讲 SOP 侧的导出与隐私签发链路，不引用检测报告导出的结论。',
    finalFileRule:
      '核对对象是最终导出文件本身：文件清单与哈希在导出前后应保持一致，页面上的勾选框与状态标签都不能替代这一步。',
    notDelivered: input.notDelivered ?? [],
    empty,
    emptyNote: '没有可呈现的导出证据：不显示占位格式，也不推测可用性。',
  };
}
