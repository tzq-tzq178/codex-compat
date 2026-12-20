/**
 * Shared GUI helpers — small, dependency-free, testable.
 *
 * WHY these are separate from the D03 view model: the view model decides *what* the
 * page says; this file decides only *how a value is written down* (escaping, status
 * words, glyphs). Stages 2–6 reuse the same helpers, so the wording rules for status
 * never drift between pages.
 *
 * Wording rules taken from the frozen review:
 * - a status is always a word plus a glyph, never colour alone;
 * - `skip` splits into "不适用" and "未验证" — two different gaps that must not read
 *   alike;
 * - a missing value is written as "未提供", never as 0, "无" or an empty cell.
 */

export const MISSING_TEXT = '未提供';

/**
 * What each scenario actually measures, in the operator's words.
 *
 * One map, shared: the D01 form offers these as choices, the D02 progress list says what is
 * being tested right now, and a reader who moves between the two pages must not have to
 * learn a second vocabulary for the same letters.
 */
export const SCENARIO_DESCRIPTIONS = {
  a: '基线响应与流式解析',
  b: '事件完整性与终态',
  c: '工具调用',
  d: '会话续接（流式）',
  e: '传输与超时',
} as const;

export type Tone = 'pass' | 'warn' | 'fail' | 'skip' | 'not-tested' | 'unknown';

/** HTML-escape a value for text and attribute contexts. */
export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Map an assertion row's `status` (and its `skipKind`, when present) to a display
 * word, glyph and tone. Unknown statuses are written as-is and toned neutral rather
 * than guessed into one of the four buckets.
 */
export function statusDisplay(status: unknown, skipKind?: string | null): { text: string; tone: Tone; glyph: string } {
  const raw = typeof status === 'string' ? status : '';
  if (raw === 'pass') return { text: '通过', tone: 'pass', glyph: '✓' };
  if (raw === 'warn') return { text: '注意', tone: 'warn', glyph: '!' };
  if (raw === 'fail') return { text: '失败', tone: 'fail', glyph: '✕' };
  if (raw === 'skip') {
    if (skipKind === 'unverified') return { text: '跳过 · 未验证', tone: 'not-tested', glyph: '…' };
    if (skipKind === null || skipKind === undefined || skipKind === 'not-applicable') {
      return { text: '跳过 · 不适用', tone: 'skip', glyph: '–' };
    }
    return { text: `跳过 · ${skipKind}`, tone: 'skip', glyph: '–' };
  }
  if (raw === '') return { text: MISSING_TEXT, tone: 'unknown', glyph: '?' };
  return { text: raw, tone: 'unknown', glyph: '?' };
}

/** Render a possibly-missing scalar; `null` becomes an explicit "未提供". */
export function scalar(value: string | number | boolean | null, options: { mono?: boolean } = {}): string {
  if (value === null || value === undefined) {
    return `<span class="missing">${MISSING_TEXT}</span>`;
  }
  const text = esc(value);
  return options.mono === true ? `<code>${text}</code>` : text;
}

/** Chinese yes/no with an explicit third state. */
export function yesNo(value: boolean | null): string {
  if (value === null || value === undefined) return `<span class="missing">${MISSING_TEXT}</span>`;
  return value ? '是' : '否';
}
