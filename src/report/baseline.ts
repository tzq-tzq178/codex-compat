/**
 * Comparing one run against an earlier one.
 *
 * A single report answers "does this endpoint speak the dialect today?". The question an operator
 * actually asks after a gateway upgrade is "did anything get worse since yesterday?" — and that question
 * is only answerable from two reports, not one. This module reads a report written by an earlier run and
 * turns the pair into a per-assertion diff plus one direction word.
 *
 * The baseline is untrusted input: it is a file the user picked, possibly from another machine, possibly
 * hand-edited. It is validated (shape and schema version), and an unusable baseline stops the run with a
 * clear message instead of producing a comparison that quietly means nothing.
 */
import { closeSync, openSync, readSync } from 'node:fs';
import { z } from 'zod';

import { REPORT_SCHEMA_VERSION } from '../constants.js';
import type { BaselineComparison, Level, ReportEnvelope, Status, Verdict } from '../types.js';
import { validationBudgetProblem } from '../validators/schemas.js';
import { compareVerdicts, verdictRank } from '../verdict.js';

/** A baseline is a file the user picked: read it with a hard byte cap, not to EOF. */
const MAX_BASELINE_BYTES = 8 * 1024 * 1024;

function readBaselineText(path: string): string {
  let descriptor: number;
  try {
    descriptor = openSync(path, 'r');
  } catch (error) {
    throw new BaselineError(`cannot read ${path}: ${(error as Error).message}`);
  }
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    const chunk = Buffer.alloc(64 * 1024);
    for (;;) {
      const bytesRead = readSync(descriptor, chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_BASELINE_BYTES) {
        throw new BaselineError(`${path} exceeds the ${MAX_BASELINE_BYTES}-byte baseline size limit`);
      }
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } catch (error) {
    if (error instanceof BaselineError) throw error;
    throw new BaselineError(`cannot read ${path}: ${(error as Error).message}`);
  } finally {
    closeSync(descriptor);
  }
}

/** A baseline that cannot be used, with the reason a user can act on. */
export class BaselineError extends Error {
  constructor(readonly detail: string) {
    super(`the baseline report is unusable: ${detail}`);
    this.name = 'BaselineError';
  }
}

const VERDICT_LEVELS = ['NOT-READY', 'RESPONSES-COMPATIBLE', 'CODEX-SMOKE-TESTED', 'CODEX-READY'] as const;
const STATUSES = ['pass', 'warn', 'fail', 'skip'] as const;
const LEVELS = ['critical', 'warning'] as const;

/**
 * The part of a report this module reads. Everything else in the file is ignored on purpose: a report
 * from a newer minor build is still comparable as long as the schema version matches, and rejecting it
 * over an unknown extra field would make baselines expire for no reason.
 */
const baselineSchema = z
  .object({
    schemaVersion: z.string().min(1),
    tool: z.object({ name: z.string().min(1), version: z.string().min(1) }).passthrough(),
    generatedAt: z.string().min(1),
    mode: z.enum(['mock', 'live']),
    verdict: z
      .object({
        level: z.enum(VERDICT_LEVELS),
        realCliTested: z.boolean(),
      })
      .passthrough(),
    assertions: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string().default(''),
          level: z.enum(LEVELS),
          status: z.enum(STATUSES),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export interface BaselineReport {
  schemaVersion: string;
  tool: { name: string; version: string };
  generatedAt: string;
  mode: 'mock' | 'live';
  verdict: Pick<Verdict, 'level' | 'realCliTested'>;
  assertions: Array<{ id: string; name: string; level: Level; status: Status }>;
}

/**
 * Read and validate a baseline report.
 *
 * @param path a JSON report written by an earlier `codex-compat check`
 * @throws BaselineError when the file is missing, unreadable, not JSON, not a report, or written by a
 * different schema version
 */
export function readBaseline(path: string): BaselineReport {
  const text = readBaselineText(path);

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new BaselineError(`${path} is not JSON: ${(error as Error).message}`);
  }

  const excessive = validationBudgetProblem(json);
  if (excessive !== null) {
    throw new BaselineError(`${path} is not a codex-compat JSON report (${excessive})`);
  }

  const parsed = baselineSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? issue.path.join('.') : 'the document root';
    throw new BaselineError(`${path} is not a codex-compat JSON report (${where}: ${issue?.message ?? 'unexpected shape'})`);
  }

  if (parsed.data.schemaVersion !== REPORT_SCHEMA_VERSION) {
    throw new BaselineError(
      `${path} was written with schema ${parsed.data.schemaVersion}, this build writes ${REPORT_SCHEMA_VERSION}: regenerate the baseline with the same version`,
    );
  }

  // Projected down to the fields this module actually reads, so the returned object matches the type
  // exactly and nothing downstream can accidentally depend on a field the validation never checked.
  return {
    schemaVersion: parsed.data.schemaVersion,
    tool: { name: parsed.data.tool.name, version: parsed.data.tool.version },
    generatedAt: parsed.data.generatedAt,
    mode: parsed.data.mode,
    verdict: { level: parsed.data.verdict.level, realCliTested: parsed.data.verdict.realCliTested },
    assertions: parsed.data.assertions.map((assertion) => ({
      id: assertion.id,
      name: assertion.name,
      level: assertion.level,
      status: assertion.status,
    })),
  };
}

/** How one assertion moved between the two runs. */
function classify(from: Status | 'absent', to: Status | 'absent'): 'regression' | 'improvement' | 'neutral' {
  // Absence is decided first, because "was failing, is gone now" would otherwise match the
  // fail → not-fail rule below and be reported as an improvement. A vanishing id is a statement
  // about the registry, not about the endpoint: the check was dropped, not fixed.
  if (to === 'absent') return 'neutral';
  // A missing assertion is not the same as a passing one: it means the run did not evaluate it at all,
  // so a newly appearing pass is an improvement and a newly appearing failure is a regression.
  if (from === 'absent') return to === 'pass' || to === 'warn' ? 'improvement' : 'neutral';
  if (to === 'fail' && from !== 'fail') return 'regression';
  if (from === 'fail' && to !== 'fail') return 'improvement';
  if (from === 'pass' && to === 'warn') return 'regression';
  if (from === 'warn' && to === 'pass') return 'improvement';
  // A check that passed and is skipped now is lost coverage, not a neutral fact: the endpoint is no
  // longer verified where it was verified before. This tool counts a skip as unverified everywhere
  // else, so it has to count as worse here too.
  if (from === 'pass' && to === 'skip') return 'regression';
  return 'neutral';
}

function describeMode(mode: 'mock' | 'live'): string {
  return mode === 'mock' ? 'against the built-in fake endpoint (mock)' : 'against a live endpoint';
}

/**
 * Diff a baseline against the run that just finished.
 *
 * The direction word is deliberately conservative: a level that dropped is always a regression, and at
 * an unchanged level a regression only counts when nothing improved at the same time — "two fixed, three
 * broken" is reported as `mixed` rather than rounded to good news.
 */
export function compareToBaseline(
  baseline: BaselineReport,
  current: Pick<ReportEnvelope, 'assertions' | 'verdict' | 'mode'>,
): BaselineComparison {
  const baselineVerdict: Pick<Verdict, 'level' | 'realCliTested'> = {
    level: baseline.verdict.level,
    realCliTested: baseline.verdict.realCliTested,
  };
  const rungs = compareVerdicts(baselineVerdict, current.verdict);
  // A mock baseline describes the built-in fake endpoint and a live run describes a real gateway. The
  // assertion ids are the same but the thing being measured is not, so a diff across that line compares
  // two different experiments; saying so is cheaper than a reader trusting it.
  const modeComparable = baseline.mode === current.mode;
  const comparable = rungs.comparable && modeComparable;
  const note = modeComparable
    ? rungs.note
    : `the baseline was recorded ${describeMode(baseline.mode)} and this run ${describeMode(current.mode)}, so the two describe different endpoints`;

  const before = new Map(baseline.assertions.map((assertion) => [assertion.id, assertion]));
  const after = new Map(current.assertions.map((assertion) => [assertion.id, assertion]));
  const changed: BaselineComparison['changed'] = [];

  for (const [id, now] of after) {
    const was = before.get(id);
    const from: Status | 'absent' = was ? was.status : 'absent';
    if (from === now.status) continue;
    changed.push({ id, name: now.name, level: now.level, from, to: now.status, kind: classify(from, now.status) });
  }
  for (const [id, was] of before) {
    if (after.has(id)) continue;
    changed.push({ id, name: was.name, level: was.level, from: was.status, to: 'absent', kind: classify(was.status, 'absent') });
  }

  const regressions = changed.filter((change) => change.kind === 'regression').length;
  const improvements = changed.filter((change) => change.kind === 'improvement').length;
  const rankFrom = verdictRank(baseline.verdict.level);
  const rankTo = verdictRank(current.verdict.level);

  let direction: BaselineComparison['direction'];
  if (!comparable) {
    // No direction word when the two runs do not describe the same thing. "regressed" printed next to
    // "not comparable" is a contradiction the reader has to resolve, and they resolve it the wrong way.
    direction = 'unchanged';
  } else if (rankTo < rankFrom) direction = 'regressed';
  else if (rankTo > rankFrom) direction = 'improved';
  else if (regressions > 0 && improvements === 0) direction = 'regressed';
  else if (improvements > 0 && regressions === 0) direction = 'improved';
  else if (regressions > 0) direction = 'mixed';
  else direction = 'unchanged';

  const movement = `verdict ${baseline.verdict.level} → ${current.verdict.level}`;
  const counts = `${regressions} worse, ${improvements} better`;
  const base = comparable
    ? `${direction}: ${movement}; ${counts}`
    : `not comparable: ${movement}; ${counts} — ${note}`;
  // A partial run is not evidence about the endpoint: when scenarios did not execute, part of the diff
  // describes coverage rather than behaviour, and saying so here keeps the reader from reading a
  // smaller run as a worse endpoint.
  const summary = current.verdict.incomplete
    ? `${base} — this run was partial, so part of this diff is coverage rather than behaviour`
    : base;

  return {
    baselineGeneratedAt: baseline.generatedAt,
    baselineToolVersion: baseline.tool.version,
    baselineLevel: baseline.verdict.level,
    currentLevel: current.verdict.level,
    baselineMode: baseline.mode,
    currentMode: current.mode,
    modeComparable,
    comparable,
    note,
    direction,
    summary,
    changed,
  };
}

/** One line for the terminal summary, so a regression is impossible to miss. */
export function baselineHeadline(comparison: BaselineComparison): string {
  return comparison.summary;
}
