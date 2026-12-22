/**
 * D03 is a read-only view over a verdict report. It may not recompute a level, invent a
 * number for a field the report does not carry, or turn "not applicable" into "passed".
 * These cases run the committed evidence — the two bundled examples, the two real-gateway
 * reports kept under `gui/d03/samples/`, and the three malformed fixtures — through the
 * view model and pin the figures the acceptance notes quote, so a report regenerated with
 * different content fails here instead of quietly changing what the page says.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildD03View, type D03View } from '../src/gui/d03-view.js';

const sample = (name: string): string =>
  readFileSync(new URL(`../gui/d03/samples/${name}`, import.meta.url), 'utf8');

const fixture = (name: string): string =>
  readFileSync(new URL(`../src/gui/d03/fixtures/${name}`, import.meta.url), 'utf8');

const view = (raw: string): D03View => buildD03View(raw);

const PASS = 'example-pass.report.json';
const FAIL_NO_TOOLS = 'example-fail-no-tools.report.json';
const REAL_CALLBOX = 'real-callbox.report.json';
const REAL_APIYI = 'real-apiyi.report.json';

describe('D03 reads a report without recomputing it', () => {
  it('renders the bundled all-pass example as mock evidence and quotes its own level', () => {
    const v = view(sample(PASS));

    expect(v.ok).toBe(true);
    expect(v.mock).toBe(true);
    expect(v.verdict.level.value).toBe('RESPONSES-COMPATIBLE');
    expect(v.verdict.level.source).toBe('verdict.level');
    expect(v.questions).toHaveLength(4);
    expect(v.questions.every((q) => q.answer.length > 0 && q.source.length > 0)).toBe(true);
    expect(v.counts.passed).toBe(58);
    expect(v.counts.warned).toBe(4);
    expect(v.counts.failed).toBe(0);
    expect(v.counts.skipped).toBe(15);
    expect(v.counts.skippedNotApplicable).toBe(15);
    expect(v.counts.skippedUnverified).toBe(0);
    expect(v.counts.distinctIds).toBe(67);
    expect(v.counts.duplicateIdRows.value).toBe(10);
    expect(v.notTested.items).toHaveLength(9);
    expect(v.notTested.source).toBe('scope.notTested');
    expect(v.failures).toHaveLength(4);
    expect(v.ceilings.relation).toBe('equal');
  });

  it('keeps a fail verdict failing, and explains its ladder relation without blaming the report', () => {
    const v = view(sample(FAIL_NO_TOOLS));

    expect(v.verdict.level.value).toBe('NOT-READY');
    expect(v.ceilings.relation).toBe('evidence-higher');
    expect(v.counts.failed).toBe(1);
    expect(v.failures.some((row) => row.status === 'fail')).toBe(true);
    expect(v.ceilings.explanation).toContain('证据上限高于协议上限');
    expect(v.ceilings.explanation).not.toContain('异常');
  });

  it('treats the two real-gateway reports as real evidence, with their own counters', () => {
    const callbox = view(sample(REAL_CALLBOX));
    const apiyi = view(sample(REAL_APIYI));

    for (const v of [callbox, apiyi]) {
      expect(v.ok).toBe(true);
      expect(v.mock).toBe(false);
      expect(v.sourceLabel).toContain('真实来源');
      expect(v.counts.totalRows).toBeGreaterThan(0);
      expect(v.counters.requests.value).toBeGreaterThan(0);
    }
    expect(callbox.counts.passed).toBe(46);
    expect(callbox.counts.warned).toBe(6);
    expect(callbox.counts.failed).toBe(1);
    expect(callbox.counts.skippedNotApplicable).toBe(12);
    expect(callbox.counts.skippedUnverified).toBe(2);
    expect(apiyi.counts.passed).toBe(49);
    expect(apiyi.counts.failed).toBe(0);
    expect(apiyi.counts.skippedUnverified).toBe(2);
  });

  it('separates "not applicable" from "not verified" instead of merging them into skipped', () => {
    const v = view(sample(REAL_CALLBOX));
    const rows = v.scenarios.flatMap((scenario) => scenario.rows);
    const notApplicable = v.counts.skippedNotApplicable ?? 0;
    const unverified = v.counts.skippedUnverified ?? 0;

    expect(rows.some((row) => row.skipKind === 'not-applicable')).toBe(true);
    expect(rows.some((row) => row.skipKind === 'unverified')).toBe(true);
    expect(v.counts.skipped).toBe(notApplicable + unverified);
    expect(v.unverified.rows.length).toBe(unverified);
  });

  it('never claims a numeric ceiling difference', () => {
    const v = view(sample(PASS));

    expect(v.ceilings.explanation).toContain('同为第 2 级');
    expect(v.ceilings.explanation).not.toContain('%');
    expect(v.ceilings.explanation).not.toMatch(/评分|打分/);
  });
});

describe('D03 shows what it does not know', () => {
  it('reports an empty file as empty and leaves every unreadable field missing', () => {
    const v = view(fixture('empty.json'));

    expect(v.ok).toBe(false);
    expect(v.error?.kind).toBe('empty');
    expect(v.verdict.level.value).toBe(null);
    expect(v.verdict.level.display).toBe('未提供');
    expect(v.counts.passed).toBe(null);
    expect(v.counts.skipped).toBe(null);
    expect(v.questions).toHaveLength(4);
  });

  it('reports unparseable bytes and a non-report shape as different failures', () => {
    const junk = view(fixture('junk.json'));
    const wrongShape = view(fixture('wrong-shape.json'));

    expect(junk.error?.kind).toBe('unreadable-json');
    expect(wrongShape.error?.kind).toBe('not-a-report');
    expect(wrongShape.error?.detail ?? '').toContain('顶层字段');
  });

  it('names the fields the two real reports do carry, and never upgrades a skip', () => {
    const v = view(sample(REAL_APIYI));

    expect(v.verdict.realCliTested.value).toBe(false);
    expect(v.unverified.criticalUnverified.value).toBe(0);
    expect(v.unverified.notApplicable.value).toBeGreaterThan(0);
    expect(v.unverified.notApplicable.display).not.toBe('未提供');
  });
});
