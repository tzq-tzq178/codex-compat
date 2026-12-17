#!/usr/bin/env node
/**
 * Regenerates the numbers the documents quote.
 *
 * Prose that carries a count nobody can regenerate is prose that goes stale, so
 * every file/line total, assertion count and fix count in README.md, docs/ and
 * DECISIONS.md is supposed to come from this script. Run `npm run inventory`
 * and paste what it prints.
 *
 * It is deliberately dependency-free and read-only: walking the tree and
 * counting with regexes means it cannot drift from the source it is describing.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', 'reports']);
// Generated, not authored: counting the lockfile would drown the signal.
const SKIP_FILES = new Set(['package-lock.json']);
const COUNTED = /\.(ts|mjs|cjs|js|json|md|ya?ml)$/;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name), out);
    } else if (COUNTED.test(entry.name) && !SKIP_FILES.has(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function measure(file) {
  const text = readFileSync(file, 'utf8');
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  return { lines: body.split('\n').length, bytes: Buffer.byteLength(text, 'utf8') };
}

const groups = new Map();
let totalLines = 0;
let totalBytes = 0;

for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).split(sep).join('/');
  const top = rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : '(root)';
  const { lines, bytes } = measure(file);
  totalLines += lines;
  totalBytes += bytes;
  if (!groups.has(top)) groups.set(top, []);
  groups.get(top).push({ rel, lines, bytes });
}

const pad = (value, width) => String(value).padEnd(width);

console.log('| Group | Files | Lines | Bytes |');
console.log('| --- | --: | --: | --: |');
for (const [top, files] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const lines = files.reduce((sum, f) => sum + f.lines, 0);
  const bytes = files.reduce((sum, f) => sum + f.bytes, 0);
  console.log(`| \`${top}\` | ${files.length} | ${lines} | ${bytes} |`);
}
console.log(`| **total** | **${[...groups.values()].reduce((n, f) => n + f.length, 0)}** | **${totalLines}** | **${totalBytes}** |`);

console.log('\nLargest files:\n');
console.log('| File | Lines |');
console.log('| --- | --: |');
const flat = [...groups.values()].flat().sort((a, b) => b.lines - a.lines).slice(0, 12);
for (const file of flat) console.log(`| \`${file.rel}\` | ${file.lines} |`);

const registry = readFileSync(join(ROOT, 'src/validators/registry.ts'), 'utf8');
const critical = (registry.match(/level: 'critical'/g) ?? []).length;
const warning = (registry.match(/level: 'warning'/g) ?? []).length;
const fixes = (readFileSync(join(ROOT, 'src/fixes.ts'), 'utf8').match(/^\s*id: 'F-/gm) ?? []).length;

console.log('\nCounts quoted by the docs:\n');
console.log(`- assertions in ` + '`src/validators/registry.ts`' + `: ${critical + warning} (${critical} critical, ${warning} warning)`);
console.log(`- fix recommendations in \`src/fixes.ts\`: ${fixes}`);
const scenarioLine = readFileSync(join(ROOT, 'src/constants.ts'), 'utf8').match(/^export const SCENARIOS = \[([^\]]+)\]/m)?.[1] ?? '';
console.log(`- scenarios in \`src/constants.ts\`: ${(scenarioLine.match(/'[a-z]'/g) ?? []).length}`);
console.log(`\nGenerated ${new Date().toISOString().slice(0, 10)} from ${pad(process.version, 9)} (${process.platform}).`);
console.log('Skipped: node_modules/, dist/, coverage/, .git/, reports/, package-lock.json.');
