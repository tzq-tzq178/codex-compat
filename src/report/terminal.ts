/**
 * Terminal report.
 *
 * This is the shape most users will actually see, so it is ordered the way a
 * person reads a smoke test: what was tested, what the verdict is, which
 * scenario broke, then the evidence and the suggested fix. Everything is
 * column-aligned using display width so evidence containing CJK text does not
 * shear the table apart.
 */

import type { AssertionResult, ReportEnvelope, ScenarioResult, Status } from '../types.js';
import { fixLayer } from '../fixes.js';
import { computeCoverage } from '../verdict.js';
import {
  assertionsFor,
  coverageFor,
  createPalette,
  displayWidth,
  MOCK_BANNER,
  padRight,
  STATUS_GLYPH,
  STATUS_WORD,
  truncate,
  VERDICT_WORD,
  wrap,
  type Palette,
} from './shared.js';
import { NO_VERDICT_SENTENCE, NO_VERDICT_TERMINAL, isRefused } from './refusal.js';

export interface TerminalOptions {
  /** Absolute maximum line width; long evidence wraps rather than overflows. */
  width?: number;
  color?: boolean;
  /** Print every assertion instead of only failures and warnings. */
  verbose?: boolean;
}

const GUTTER = '  ';

/**
 * How many changed assertions the terminal lists before it summarises the rest. The terminal is the
 * format people read in passing; the full list stays in the JSON and markdown reports.
 */
const MAX_BASELINE_ROWS = 12;

function statusColor(palette: Palette, status: Status): string {
  if (!palette.enabled) return '';
  switch (status) {
    case 'pass':
      return palette.green;
    case 'warn':
      return palette.yellow;
    case 'fail':
      return palette.red;
    default:
      return palette.dim;
  }
}

function mark(palette: Palette, status: Status): string {
  return `${statusColor(palette, status)}${STATUS_GLYPH[status]}${palette.reset}`;
}

function verdictColor(palette: Palette, level: ReportEnvelope['verdict']['level']): string {
  if (!palette.enabled) return '';
  return level === 'NOT-READY' ? palette.red : level === 'RESPONSES-COMPATIBLE' ? palette.green : palette.cyan;
}

function table(
  headers: string[],
  rows: string[][],
  aligns: Array<'left' | 'right'>,
): string[] {
  const widths = headers.map((header, index) => {
    const cellWidths = rows.map((row) => displayWidth(row[index] ?? ''));
    return Math.max(displayWidth(header), ...cellWidths);
  });
  const render = (cells: string[]) =>
    GUTTER +
    cells
      .map((value, index) => {
        const target = widths[index] ?? 0;
        return aligns[index] === 'right'
          ? ' '.repeat(Math.max(0, target - displayWidth(value))) + value
          : padRight(value, target);
      })
      .join('  ')
      .trimEnd();
  const lines = [render(headers)];
  lines.push(GUTTER + widths.map((width) => '─'.repeat(width)).join('  '));
  for (const row of rows) lines.push(render(row));
  return lines;
}

function scenarioTable(envelope: ReportEnvelope, palette: Palette): string[] {
  const rows = envelope.scenarios.map((scenario) => {
    const coverage = coverageFor(envelope, scenario);
    return [
      scenario.id,
      truncate(scenario.title, 34),
      scenario.status === 'skipped' ? 'SKIPPED' : scenario.status.toUpperCase(),
      `${coverage.passed}/${coverage.warned}/${coverage.failed}/${coverage.skipped}`,
      String(scenario.requests),
    ];
  });
  const totalCoverage = computeCoverage(envelope.scenarios, envelope.assertions);
  rows.push([
    '—',
    'total',
    '',
    `${totalCoverage.passed}/${totalCoverage.warned}/${totalCoverage.failed}/${totalCoverage.skipped}`,
    String(envelope.counters.requests),
  ]);
  const lines = table(['#', 'scenario', 'result', 'p/w/f/s', 'req'], rows, ['left', 'left', 'left', 'left', 'right']);
  // Colour the result column without breaking alignment: the glyph is already
  // padded, so re-colouring only the cell text keeps the columns intact.
  return lines.map((line) => {
    if (!palette.enabled) return line;
    for (const scenario of envelope.scenarios) {
      const status = scenario.status === 'skipped' ? 'skip' : scenario.status === 'pass' ? 'pass' : 'fail';
      const token = scenario.status === 'skipped' ? 'SKIPPED' : scenario.status.toUpperCase();
      const index = line.indexOf(token);
      if (index >= 0 && line.includes(scenario.id)) {
        return line.slice(0, index) + statusColor(palette, status) + token + palette.reset + line.slice(index + token.length);
      }
    }
    return line;
  });
}

function assertionLines(
  assertions: AssertionResult[],
  palette: Palette,
  width: number,
  verbose: boolean,
): string[] {
  const lines: string[] = [];
  const shown = verbose ? assertions : assertions.filter((assertion) => assertion.status === 'fail' || assertion.status === 'warn');
  if (shown.length === 0) {
    lines.push(`${GUTTER}${palette.dim}no failures or warnings; ${assertions.length} assertion(s) passed or were skipped${palette.reset}`);
    return lines;
  }
  for (const assertion of shown) {
    const head = `${mark(palette, assertion.status)} ${padRight(assertion.id, 30)} ${palette.dim}${STATUS_WORD[assertion.status]} ${assertion.level}${palette.reset}`;
    lines.push(`${GUTTER}${head}`);
    const bodyWidth = Math.max(24, width - GUTTER.length - 4);
    for (const column of [
      ['expected', assertion.expected],
      ['actual  ', assertion.actual],
      ['evidence', assertion.evidence],
      // §2.5: one redacted line of the body itself; skipped when the body had no text.
      ['body    ', assertion.responseBodySummary ?? ''],
    ] as Array<[string, string]>) {
      const [label, value] = column;
      if (value.trim() === '' || (label.trim() === 'evidence' && assertion.status === 'pass')) continue;
      const wrapped = wrap(value.replace(/[\r\n]+/g, ' ⏎ '), bodyWidth, 12);
      for (const [index, piece] of wrapped.entries()) {
        const prefix = index === 0 ? `${palette.dim}${label}${palette.reset}` : ' '.repeat(label.length);
        lines.push(`${GUTTER}  ${prefix}  ${piece}`);
      }
    }
  }
  return lines;
}

function scenarioDetail(
  envelope: ReportEnvelope,
  scenario: ScenarioResult,
  palette: Palette,
  width: number,
  verbose: boolean,
): string[] {
  const lines: string[] = [];
  if (scenario.skippedReason) {
    lines.push(`${GUTTER}${palette.yellow}skipped:${palette.reset} ${scenario.skippedReason}`);
  }
  if (scenario.modes && scenario.modes.length > 0) {
    const rows = scenario.modes.map((mode) => [
      mode.id,
      truncate(mode.title, 40),
      mode.status === 'pass' ? 'PASS' : mode.status === 'fail' ? 'FAIL' : mode.status === 'warn' ? 'WARN' : 'SKIP',
    ]);
    lines.push(...table(['continuation', 'covers', 'result'], rows, ['left', 'left', 'left']));
  }
  lines.push(...assertionLines(assertionsFor(envelope, scenario), palette, width, verbose));
  return lines;
}

export function renderTerminal(envelope: ReportEnvelope, options: TerminalOptions = {}): string {
  const width = Math.max(60, Math.min(options.width ?? 110, 200));
  const palette = createPalette(options.color === true);
  const verbose = options.verbose === true;
  const lines: string[] = [];

  if (envelope.mode === 'mock') {
    // First thing on screen, because the verdict at the bottom of this report is
    // the one people quote. Wrapped rather than boxed: a drawn frame shears on a
    // narrow terminal, and this has to survive being piped into a bug report.
    for (const line of wrap(MOCK_BANNER, width - 5, 0)) {
      lines.push(`${palette.bold}${palette.yellow}DEMO${palette.reset} ${palette.yellow}${line}${palette.reset}`);
    }
    lines.push('');
  }

  const level = VERDICT_WORD[envelope.verdict.level];
  lines.push(
    `${palette.bold}codex-compat${palette.reset} ${palette.dim}${envelope.tool.version} · ${envelope.generatedAt}${palette.reset}`,
  );
  lines.push(
    `${GUTTER}${palette.dim}endpoint${palette.reset}  ${truncate(envelope.endpoint.display, width - 12)}` +
      `${envelope.mode === 'mock' ? ` ${palette.dim}(bundled fake endpoint)${palette.reset}` : ''}`,
  );
  lines.push(`${GUTTER}${palette.dim}model   ${palette.reset}  ${envelope.model}`);
  if (envelope.endpoint.notes.length > 0) {
    // The line prefix is `${GUTTER}note     ` — eleven columns, so the text
    // budget is width minus eleven and not the three this used to subtract.
    for (const note of wrap(envelope.endpoint.notes.join(' · '), width - GUTTER.length - 9, 0)) {
      lines.push(`${GUTTER}${palette.yellow}note${palette.reset}     ${note}`);
    }
  }
  lines.push('');
  // B1: a refused run has no verdict to print. Printing `VERDICT NOT-READY` for a rejected
  // credential would present a configuration mistake as a finding about the endpoint.
  lines.push(
    isRefused(envelope.verdict)
      ? `${GUTTER}${palette.bold}${NO_VERDICT_TERMINAL}${palette.reset}  ${NO_VERDICT_SENTENCE}`
      : `${GUTTER}${palette.bold}VERDICT ${verdictColor(palette, envelope.verdict.level)}${level}${palette.reset}`,
  );
  for (const reason of envelope.verdict.reasons) {
    for (const [index, piece] of wrap(reason, width - 10, 0).entries()) {
      lines.push(`${GUTTER}${index === 0 ? '  why  ' : '       '} ${piece}`);
    }
  }
  if (!isRefused(envelope.verdict) && envelope.verdict.protocolCeiling !== envelope.verdict.level) {
    lines.push(
      `${GUTTER}${palette.dim}protocol-only evidence can justify at most ${VERDICT_WORD[envelope.verdict.protocolCeiling]}${palette.reset}`,
    );
  }
  if (!isRefused(envelope.verdict) && envelope.verdict.evidenceCeiling !== envelope.verdict.level) {
    // The clamp (0.1.6, four-way audit): the level was lowered because of what
    // the evidence is, not what the assertions said.
    lines.push(
      `${GUTTER}${palette.dim}the evidence in this run can justify at most ${VERDICT_WORD[envelope.verdict.evidenceCeiling]}${palette.reset}`,
    );
  }
  /*
   * The two halves of the claim, then what each capability group actually
   * established. Without this block "RESPONSES-COMPATIBLE" hides whether the
   * tool call half held, and a mock run reads exactly like a live one.
   */
  const verdictLines: string[] = [];
  /*
   * A refused run prints no rung here either: the protocol line is the other place a
   * `NOT-READY` could be read out of a bad credential. What it saw instead travels in
   * the `why` block above, and the rows below are the raw evidence.
   */
  if (!isRefused(envelope.verdict)) {
    verdictLines.push(
      `protocol ${envelope.verdict.protocolCeiling === 'NOT-READY' ? 'not established' : VERDICT_WORD[envelope.verdict.protocolCeiling]}` +
        ` · evidence ${envelope.verdict.source}` +
        ` · scope ${envelope.verdict.scope}` +
        (envelope.verdict.incomplete ? ' · PARTIAL' : ''),
    );
    /*
     * 0.2 (DB-005): where the run stopped, said out loud. `NOT-READY` is printed
     * for a wrong address and for a wrong payload alike, and the advice that fits
     * depends on which of the two this was.
     */
    if (envelope.verdict.failureLayer === 'connection') {
      verdictLines.push('failure layer connection: nothing in this run reached HTTP, so this is a reachability result rather than a protocol result');
    }
  }
  // The two halves of the claim, on two lines: a reader should not have to read a long mixed
  // sentence to learn that the wire format held while no CLI session was ever driven.
  verdictLines.push(
    `CLI      ${envelope.verdict.cliVerified ? VERDICT_WORD[envelope.verdict.cliLevel ?? 'CODEX-SMOKE-TESTED'] : 'not verified'}`,
  );
  for (const tier of envelope.verdict.tiers) {
    const mark = tier.status === 'verified' ? '✓' : tier.status === 'failed' ? '✗' : '?';
    const tone = tier.status === 'verified' ? palette.green : tier.status === 'failed' ? palette.red : palette.yellow;
    verdictLines.push(`${mark} ${tier.name}: ${tone}${tier.status}${palette.reset}${tier.note === '' ? '' : ` — ${tier.note}`}`);
  }
  if (envelope.verdict.criticalUnverified > 0) {
    verdictLines.push(`${envelope.verdict.criticalUnverified} critical check(s) this run was meant to grade were not graded`);
  }
  if (envelope.verdict.criticalNotApplicable > 0) {
    verdictLines.push(`${envelope.verdict.criticalNotApplicable} critical check(s) did not apply here and are unverified, not satisfied`);
  }
  if (envelope.verdict.criticalUnrecorded > 0) {
    verdictLines.push(`${envelope.verdict.criticalUnrecorded} critical check(s) are declared by the registry but produced no record at all in this run, so they are neither passed nor graded`);
  }
  for (const line of verdictLines) {
    for (const [index, piece] of wrap(line, width - 10, 0).entries()) {
      lines.push(`${GUTTER}${index === 0 ? '  scope' : '       '} ${piece}`);
    }
  }
  lines.push('');

  if (envelope.baseline) {
    const baseline = envelope.baseline;
    const tone =
      baseline.direction === 'regressed' || baseline.direction === 'mixed'
        ? palette.red
        : baseline.direction === 'improved'
          ? palette.green
          : palette.dim;
    for (const [index, piece] of wrap(baseline.summary, width - GUTTER.length - 11, 0).entries()) {
      lines.push(`${GUTTER}${index === 0 ? `${tone}baseline ${palette.reset}  ` : '           '}${piece}`);
    }
    for (const change of baseline.changed.slice(0, MAX_BASELINE_ROWS)) {
      const mark = change.kind === 'regression' ? 'worse ' : change.kind === 'improvement' ? 'better' : 'moved ';
      lines.push(`${GUTTER}${palette.dim}${mark}${palette.reset}  ${change.id} ${change.from} → ${change.to}`);
    }
    if (baseline.changed.length > MAX_BASELINE_ROWS) {
      lines.push(`${GUTTER}${palette.dim}…and ${baseline.changed.length - MAX_BASELINE_ROWS} more change(s)${palette.reset}`);
    }
    lines.push('');
  }

  lines.push(`${palette.bold}Scenarios${palette.reset}`);
  lines.push(...scenarioTable(envelope, palette));
  // The legend is prose too, so it wraps like everything else instead of running
  // past the width on a narrow terminal.
  const legend = 'p = pass, w = warn, f = critical fail, s = skip (not applicable, not counted as pass)';
  for (const piece of wrap(legend, width - GUTTER.length, 0)) {
    lines.push(`${GUTTER}${palette.dim}${piece}${palette.reset}`);
  }
  lines.push('');

  for (const scenario of envelope.scenarios) {
    const interesting = scenario.status !== 'pass' || (scenario.modes ?? []).some((mode) => mode.status !== 'pass');
    const assertions = assertionsFor(envelope, scenario);
    const noteworthy = verbose || assertions.some((assertion) => assertion.status === 'fail' || assertion.status === 'warn');
    if (!interesting && !noteworthy) continue;
    lines.push(
      `${palette.bold}${scenario.id} — ${scenario.title}${palette.reset}` +
        ` ${statusColor(palette, scenario.status === 'pass' ? 'pass' : scenario.status === 'skipped' ? 'skip' : 'fail')}` +
        `${scenario.status.toUpperCase()}${palette.reset}`,
    );
    lines.push(...scenarioDetail(envelope, scenario, palette, width, verbose));
    lines.push('');
  }

  if (envelope.fixes.length > 0) {
    /*
     * 0.2: the layer is printed with every hint, and a run whose hints are all
     * connection-layer hints says so once, at the heading — a reader who was
     * handed "check your base URL" for a wrong port has to be able to see that
     * this is reachability advice and not a finding about the wire format.
     */
    const connectionOnly = envelope.fixes.every((fix) => fixLayer(fix) === 'connection');
    lines.push(
      `${palette.bold}Suggested fixes${palette.reset}` +
        (connectionOnly ? `${palette.dim} — connection layer: how to reach the endpoint, not what it speaks${palette.reset}` : ''),
    );
    for (const fix of envelope.fixes) {
      const headline = `${fix.id} ${fix.title} [${fix.confidence}]`;
      const wrappedHeadline = wrap(headline, width - GUTTER.length, 0);
      // Escape sequences count as printed columns for the wrapper, so only a
      // headline that still fits on one line may carry colour.
      if (wrappedHeadline.length === 1) {
        lines.push(`${GUTTER}${palette.cyan}${fix.id}${palette.reset} ${fix.title} ${palette.dim}[${fix.confidence}]${palette.reset}`);
      } else {
        for (const piece of wrappedHeadline) lines.push(`${GUTTER}${palette.bold}${piece}${palette.reset}`);
      }
      for (const piece of wrap(fix.action, width - GUTTER.length - 2, 0)) lines.push(`${GUTTER}  ${piece}`);
      const provenance =
        `layer: ${fixLayer(fix)} · applies to: ${fix.appliesTo.join(', ') || 'unknown'} · triggered by: ${fix.triggeredBy.join(', ') || '—'}`;
      for (const piece of wrap(provenance, width - GUTTER.length - 2, 0)) {
        lines.push(`${GUTTER}  ${palette.dim}${piece}${palette.reset}`);
      }
    }
    lines.push('');
  }

  lines.push(`${palette.bold}Scope${palette.reset}`);
  lines.push(`${GUTTER}${palette.green}tested  ${palette.reset}  ${envelope.scope.tested.length} item(s)`);
  for (const item of envelope.scope.tested) {
    for (const piece of wrap(`· ${item}`, width - GUTTER.length - 2, 0)) lines.push(`${GUTTER}  ${piece}`);
  }
  lines.push(`${GUTTER}${palette.dim}untested${palette.reset}  ${envelope.scope.notTested.length} item(s)`);
  for (const item of envelope.scope.notTested) {
    for (const piece of wrap(`· ${item}`, width - GUTTER.length - 2, 0)) {
      lines.push(`${GUTTER}  ${palette.dim}${piece}${palette.reset}`);
    }
  }
  lines.push('');

  lines.push(
    `${GUTTER}${palette.dim}requests ${envelope.counters.requests}/${envelope.counters.maxRequests} · ` +
      `timeouts ${envelope.counters.timeouts} · skipped scenarios ${envelope.counters.skippedScenarios}${palette.reset}`,
  );
  lines.push(`${GUTTER}${palette.dim}third-party tool, not affiliated with OpenAI${palette.reset}`);
  return `${lines.join('\n')}\n`;
}
