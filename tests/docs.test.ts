/**
 * The policy page is documentation only as long as nothing checks it.
 *
 * `docs/assertion-policy.md` restates three sets of facts that live in code: which assertion ids are
 * `critical`, which are `warning`, and what each fix's confidence and scope are. Restating a fact is
 * how documentation goes stale — this file makes the restatement falsifiable, so a level change that
 * is not carried into the page fails the suite instead of quietly misleading a reader.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { fixIndex } from '../src/fixes.js';
import type { Level } from '../src/types.js';
import { CHECK_REGISTRY, transportFailureId } from '../src/validators/registry.js';

const doc = readFileSync(new URL('../docs/assertion-policy.md', import.meta.url), 'utf8');

/** The text of one `## ` section, up to the next top-level heading. */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  expect(start, `docs/assertion-policy.md has no "${heading}" heading`).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + heading.length);
  const end = rest.indexOf('\n## ');
  return end === -1 ? rest : rest.slice(0, end);
}

/** The ids in the table under "`critical` (N):" or "`warning` (N):". */
function idsInTable(text: string, level: Level): string[] {
  const start = text.indexOf(`\`${level}\` (`);
  expect(start, `the ${level} table is missing`).toBeGreaterThanOrEqual(0);
  // The heading line is followed by a blank line, and the table by another one.
  const afterHeading = text.indexOf('\n\n', start);
  expect(afterHeading, `the ${level} table has no body`).toBeGreaterThan(start);
  const rest = text.slice(afterHeading + 2);
  const end = rest.indexOf('\n\n');
  const body = end === -1 ? rest : rest.slice(0, end);
  return [...body.matchAll(/^\| `([A-Z][A-Z0-9-]+)`/gm)].map((match) => match[1] ?? '');
}

/** The count written in the heading above a table. */
function countInHeading(text: string, level: Level): number {
  const match = new RegExp(`\`${level}\` \\((\\d+)\\)`).exec(text);
  expect(match, `the ${level} heading does not state a count`).not.toBeNull();
  return Number(match?.[1] ?? 'NaN');
}

const registry = Object.values(CHECK_REGISTRY);
const idsOfLevel = (level: Level) =>
  registry
    .filter((entry) => entry.level === level)
    .map((entry) => entry.id)
    .sort();

const registrySection = section(doc, '## Registry');
const librarySection = section(doc, '## Remediation library');

describe('docs/assertion-policy.md keeps its promises', () => {
  it('lists every critical id, and nothing else', () => {
    expect(idsInTable(registrySection, 'critical').sort()).toEqual(idsOfLevel('critical'));
  });

  it('lists every warning id, and nothing else', () => {
    expect(idsInTable(registrySection, 'warning').sort()).toEqual(idsOfLevel('warning'));
  });

  it('states counts that match the registry', () => {
    expect(countInHeading(registrySection, 'critical')).toBe(idsOfLevel('critical').length);
    expect(countInHeading(registrySection, 'warning')).toBe(idsOfLevel('warning').length);
    expect(doc).toContain(`The registry holds ${registry.length} ids: ${idsOfLevel('critical').length} \`critical\``);
  });

  it('documents all 18 fixes with a confidence and a scope', () => {
    const rows = [
      ...librarySection.matchAll(/^\| `(F-[A-Z0-9-]+)` \| ([^|]+) \| (verified|likely|unverified) \| ([^|]+) \|$/gm),
    ];
    const documented = rows.map((row) => `${row[1] ?? ''}:${row[3] ?? ''}`).sort();
    const coded = fixIndex()
      .map((fix) => `${fix.id}:${fix.confidence}`)
      .sort();
    expect(documented).toEqual(coded);
    expect(rows).toHaveLength(18);
    for (const row of rows) {
      expect((row[4] ?? '').trim().length, `${row[1] ?? ''} states no scope`).toBeGreaterThan(0);
    }
  });

  it('documents the streaming continuation as critical and the remaining single-style ids as warnings', () => {
    // The single-style assertions used to be critical, which turned "your gateway supports one of the
    // two continuation styles" into NOT-READY. 0.1.5 moved the streaming continuation back: it is the
    // shape Codex itself sends, so a refusal there is a refusal of the tool round trip, and a passing
    // stateless replay must not average it away.
    const singleStyleWarnings = ['D-STATEFUL-CONSUMES-TOOL-OUTPUT', 'D-STATELESS-CONTINUE', 'D-STATELESS-INPUT-ECHO'];
    const warnings = idsInTable(registrySection, 'warning');
    for (const id of singleStyleWarnings) {
      expect(CHECK_REGISTRY[id as keyof typeof CHECK_REGISTRY].level).toBe('warning');
      expect(warnings).toContain(id);
    }
    expect(CHECK_REGISTRY['D-STATEFUL-CONTINUE'].level).toBe('critical');
    expect(idsInTable(registrySection, 'critical')).toContain('D-STATEFUL-CONTINUE');
    expect(CHECK_REGISTRY['D-AT-LEAST-ONE-CONTINUATION'].level).toBe('critical');
    expect(idsInTable(registrySection, 'critical')).toContain('D-AT-LEAST-ONE-CONTINUATION');
    expect(librarySection).toContain('scope statement, not an accusation');
  });

  it('pins the protocol baseline rather than leaving it implicit', () => {
    const baseline = section(doc, '## Protocol baseline');
    expect(baseline).toContain('response.created');
    expect(baseline).toContain('B-TRUNCATED-STREAM');
    expect(baseline).toContain('B-UNKNOWN-EVENT-TOLERATED');
    expect(baseline).toContain('No assertion has been calibrated against a real gateway yet');
  });
});

/**
 * The registry declares ids a healthy run cannot emit, so "declared" and "reported" are two
 * different numbers that live in three places: the registry itself, `README.md`, and
 * `README.zh-CN.md`. BUGHUNT R1 found both READMEs contradicting the measurement (one summed
 * to 64), because the count was restated in prose and nothing recomputed it. The split is
 * recomputed here, so a level change or a new conditional id fails the suite instead of
 * quietly ageing the two pages.
 */
describe('the declared/reported split in the two READMEs', () => {
  const emitted = Object.entries(CHECK_REGISTRY).filter(([id]) => id !== transportFailureId('e'));
  const critical = emitted.filter(([, entry]) => entry.level === 'critical').length;
  const warning = emitted.length - critical;

  it('states the same split the registry produces, in both languages', () => {
    const en = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const zh = readFileSync(new URL('../README.zh-CN.md', import.meta.url), 'utf8');
    expect(en).toContain(`**${emitted.length} of them**`);
    expect(en).toContain(`(${critical} \`critical\`, ${warning} \`warning\`)`);
    expect(zh).toContain(`**${emitted.length} 条**`);
    expect(zh).toContain(`（${critical} critical / ${warning} warning）`);
  });
});
