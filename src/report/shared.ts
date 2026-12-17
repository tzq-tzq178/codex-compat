/**
 * Helpers shared by the four renderers.
 *
 * Two things live here instead of being copied into each renderer: display
 * width, so a column stays aligned when evidence contains CJK text, and the
 * ANSI decision, so `NO_COLOR` and a piped stdout behave identically in the
 * terminal renderer and in tests.
 */

import type { Redactor } from '../security/redact.js';
import type { AssertionResult, ReportEnvelope, ScenarioResult, Status, VerdictLevel } from '../types.js';
import { computeCoverage, type Coverage } from '../verdict.js';

/**
 * Printed at the top of every mock run, in every format.
 *
 * A mock verdict says `RESPONSES-COMPATIBLE`, which is exactly the sentence
 * someone quotes after trimming the surrounding report, so the disclaimer is not
 * left to the reasons further down the page: it is the first line of output. The
 * renderers format these strings; none of them owns the wording.
 */
export const MOCK_BANNER_HEADLINE = 'OFFLINE DEMO';
export const MOCK_BANNER_DETAIL =
  'this run replayed the bundled mock endpoint, not a real gateway — the verdict describes the fixture, not any endpoint you own.';
export const MOCK_BANNER = `${MOCK_BANNER_HEADLINE} — ${MOCK_BANNER_DETAIL}`;

/**
 * The assertions that belong to one scenario.
 *
 * In memory a ScenarioResult carries its own list. A report read back from JSON
 * does not: there, `scenarios` are summary rows and every assertion is stored
 * once, flat, at the top level (see report/json.ts). Deriving the per-scenario
 * view from that flat list is what lets a JSON report be rendered again, and it
 * keeps the JSON from carrying the same assertion twice.
 */
export function assertionsFor(envelope: ReportEnvelope, scenario: ScenarioResult): AssertionResult[] {
  if (Array.isArray(scenario.assertions)) return scenario.assertions;
  return envelope.assertions.filter((assertion) => assertion.scenario === scenario.id);
}

/** Per-scenario coverage that also works on a report re-read from JSON. */
export function coverageFor(envelope: ReportEnvelope, scenario: ScenarioResult): Coverage {
  return computeCoverage([scenario], assertionsFor(envelope, scenario));
}

/**
 * Ranges whose characters occupy two terminal cells. Not a full Unicode East
 * Asian Width table — just the blocks that realistically show up in evidence:
 * CJK, Hangul, fullwidth forms, and emoji. Anything else counts as one cell,
 * which is the safe direction (a slightly wide column beats a broken table).
 */
const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

const ZERO_WIDTH = new Set([0x200b, 0x200c, 0x200d, 0xfeff]);

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x09) {
      width += 4;
      continue;
    }
    // Control characters, zero-width joiners/spaces, variation selectors and
    // combining marks contribute nothing to the printed width.
    if (code < 0x20 || code === 0x7f) continue;
    if (ZERO_WIDTH.has(code) || (code >= 0xfe00 && code <= 0xfe0f)) continue;
    if (code >= 0x0300 && code <= 0x036f) continue;
    width += WIDE_RANGES.some(([lo, hi]) => code >= lo && code <= hi) ? 2 : 1;
  }
  return width;
}

/** Cut to `width` cells, appending an ellipsis when something was dropped. */
export function truncate(text: string, width: number): string {
  const flat = text.replace(/[\r\n]+/g, ' ⏎ ');
  if (displayWidth(flat) <= width) return flat;
  if (width <= 1) return '…'.slice(0, Math.max(0, width));
  let out = '';
  let used = 0;
  for (const char of flat) {
    const w = displayWidth(char);
    if (used + w > width - 1) break;
    out += char;
    used += w;
  }
  return `${out}…`;
}

export function padRight(text: string, width: number): string {
  const pad = width - displayWidth(text);
  return pad > 0 ? text + ' '.repeat(pad) : text;
}

export function padLeft(text: string, width: number): string {
  const pad = width - displayWidth(text);
  return pad > 0 ? ' '.repeat(pad) + text : text;
}

/**
 * Word wrap that also copes with text that has no spaces at all, which is the
 * normal case for a JSON fragment or a long base64 blob in evidence.
 */
export function wrap(text: string, width: number, indent = 0): string[] {
  const usable = Math.max(8, width - indent);
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (paragraph.trim() === '') {
      lines.push('');
      continue;
    }
    let line = '';
    let used = 0;
    const flush = () => {
      if (line !== '') lines.push(line);
      line = '';
      used = 0;
    };
    for (const rawToken of paragraph.split(/(\s+)/)) {
      if (rawToken === '') continue;
      if (/^\s+$/.test(rawToken)) {
        // Only spend a column on the separator when one is actually left: the
        // eager space used to push a full line one cell past the budget, so a
        // caller that wrapped to exactly its prefix width overflowed by one.
        if (used > 0 && used < usable) {
          line += ' ';
          used += 1;
        }
        continue;
      }
      let token = rawToken;
      // A token wider than the whole line is broken mid-token rather than
      // allowed to overflow: evidence blobs are the common case here.
      while (displayWidth(token) > usable) {
        let chunk = '';
        let chunkWidth = 0;
        for (const char of token) {
          const w = displayWidth(char);
          if (chunkWidth + w > usable) break;
          chunk += char;
          chunkWidth += w;
        }
        if (chunk === '') break;
        if (used > 0) flush();
        lines.push(chunk);
        token = token.slice(chunk.length);
      }
      const tokenWidth = displayWidth(token);
      if (used + tokenWidth > usable && used > 0) flush();
      line += token;
      used += tokenWidth;
    }
    flush();
  }
  return lines;
}

export const STATUS_GLYPH: Record<Status, string> = {
  pass: '✓',
  warn: '!',
  fail: '✗',
  skip: '–',
};

export const STATUS_WORD: Record<Status, string> = {
  pass: 'PASS',
  warn: 'WARN',
  fail: 'FAIL',
  skip: 'SKIP',
};

/** Short, stable label for a verdict level; the CLI prints these verbatim. */
export const VERDICT_WORD: Record<VerdictLevel, string> = {
  'NOT-READY': 'NOT-READY',
  'RESPONSES-COMPATIBLE': 'RESPONSES-COMPATIBLE',
  'CODEX-SMOKE-TESTED': 'CODEX-SMOKE-TESTED',
  'CODEX-READY': 'CODEX-READY',
};

export interface Palette {
  enabled: boolean;
  reset: string;
  bold: string;
  dim: string;
  red: string;
  green: string;
  yellow: string;
  cyan: string;
}

/**
 * Colour is opt-out via the conventional `NO_COLOR` and opt-in via
 * `FORCE_COLOR`, and off whenever stdout is not a terminal. Reports are read in
 * CI logs as often as in a shell, so the safe default is plain text.
 */
export function createPalette(
  enabled: boolean,
): Palette {
  const wrapAnsi = (code: string) => (enabled ? code : '');
  return {
    enabled,
    reset: wrapAnsi('\u001b[0m'),
    bold: wrapAnsi('\u001b[1m'),
    dim: wrapAnsi('\u001b[2m'),
    red: wrapAnsi('\u001b[31m'),
    green: wrapAnsi('\u001b[32m'),
    yellow: wrapAnsi('\u001b[33m'),
    cyan: wrapAnsi('\u001b[36m'),
  };
}

export function shouldUseColor(env: NodeJS.ProcessEnv, isTty: boolean): boolean {
  if (env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '') return false;
  if (env['FORCE_COLOR'] !== undefined && env['FORCE_COLOR'] !== '' && env['FORCE_COLOR'] !== '0') return true;
  if (env['TERM'] === 'dumb') return false;
  return isTty;
}

/** Longest common prefix length over a list of strings, for compact display. */
export function commonPrefix(values: string[]): string {
  if (values.length === 0) return '';
  let prefix = values[0] ?? '';
  for (const value of values.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < value.length && prefix[i] === value[i]) i += 1;
    prefix = prefix.slice(0, i);
    if (prefix === '') break;
  }
  return prefix;
}

/**
 * The single point where a report's free text meets the redactor.
 *
 * Snippets and capture URLs were always redacted, because they pass through the
 * redactor inside the runner. Everything the *assertions* built from those
 * captures was not: an `actual` or `evidence` string is assembled in a scenario,
 * and a transport error therefore reached all four formats carrying the raw host
 * it failed to reach. The same was true of the endpoint notes and the CLI smoke
 * `configDir`. That is the bypass this function closes.
 *
 * It is deliberately one function over the whole envelope rather than a
 * `redactor.text()` call at each construction site: a new free-text field added
 * later is covered by construction, and `tests/redaction.test.ts` can assert the
 * property for every format at once. Redaction is idempotent, so applying it
 * twice (or to a value that was already masked) cannot corrupt the report.
 */
export function redactEnvelope(envelope: ReportEnvelope, redactor: Redactor): ReportEnvelope {
  // Bound once: `Redactor.text` reads instance state, so it must not be passed
  // around as a detached function reference.
  const text = (value: string): string => redactor.text(value);
  const assertion = (item: AssertionResult): AssertionResult => ({
    ...item,
    name: text(item.name),
    expected: text(item.expected),
    actual: text(item.actual),
    evidence: text(item.evidence),
  });
  const cliSmoke = envelope.scope.cliSmoke;

  return {
    ...envelope,
    endpoint: {
      ...envelope.endpoint,
      // The endpoint is a URL, so it goes through the URL-aware mask: that is
      // what replaces the host with `[REDACTED-HOST]` while keeping the path
      // readable, which is the documented promise of `endpoint.display`.
      display: redactor.url(envelope.endpoint.display),
      normalized: redactor.url(envelope.endpoint.normalized),
      notes: envelope.endpoint.notes.map(text),
    },
    verdict: {
      ...envelope.verdict,
      reasons: envelope.verdict.reasons.map(text),
      criticalFailures: envelope.verdict.criticalFailures.map(text),
      completenessNote: text(envelope.verdict.completenessNote),
    },
    scenarios: envelope.scenarios.map((scenario) => ({
      ...scenario,
      skippedReason: scenario.skippedReason === undefined ? undefined : text(scenario.skippedReason),
      assertions: scenario.assertions.map(assertion),
    })),
    assertions: envelope.assertions.map(assertion),
    scope: {
      ...envelope.scope,
      tested: envelope.scope.tested.map(text),
      notTested: envelope.scope.notTested.map(text),
      endpointType: text(envelope.scope.endpointType),
      cliSmoke:
        cliSmoke === null
          ? null
          : {
              ...cliSmoke,
              configDir: cliSmoke.configDir === null ? null : text(cliSmoke.configDir),
              configDirKept: cliSmoke.configDirKept,
              notes: cliSmoke.notes.map(text),
            },
    },
    rawSnippets: envelope.rawSnippets?.map((entry) => ({
      ...entry,
      // The id is built from a capture URL, which the runner redacts before it is
      // ever read — but a snippet id is a URL too, so it gets the URL-aware mask.
      id: redactor.url(entry.id),
      // Snippets are redacted where they are captured; this is the second net, so
      // a future capture path that forgets cannot turn the report into the leak.
      snippet: { ...entry.snippet, text: text(entry.snippet.text) },
      warning: text(entry.warning),
    })),
  };
}
