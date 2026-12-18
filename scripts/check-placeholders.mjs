#!/usr/bin/env node
/**
 * Publishing placeholders are not a style problem.
 *
 * `OWNER` and the `@bob` scope are the two strings that must not survive into a published package: a CI
 * badge, a fixture `$schema` and every `npx` line in the README would point at somebody else's account,
 * and the package name itself would be one Bob cannot publish. Neither of them is visible in `npm run
 * verify`, because a placeholder is not a defect in the code — it is a decision that has not been made
 * yet.
 *
 * So "did we remember the placeholders?" is a command instead of a memory. This script walks the tree,
 * prints every remaining site with a line number, and exits non-zero while any of them is still there.
 * Run it before pushing the repository and before publishing to npm.
 *
 * Usage: node scripts/check-placeholders.mjs [--root <dir>]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The two placeholders, and who owns the decision that removes each one. */
export const PLACEHOLDERS = [
  { kind: 'github-owner', pattern: /OWNER/g, owner: 'B2 (GitHub owner)' },
  { kind: 'npm-scope', pattern: /@bob\//g, owner: 'B1 (npm scope)' },
];

/** Directories that never hold a published string. `reports/` is local evidence, not shipped. */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', 'reports']);

/**
 * The files that quote the placeholders on purpose: this script defines the patterns, the release
 * checklist spells out what to replace, and the test has to plant them to prove the gate fails.
 * Excluding them is what lets the gate treat every *other* occurrence as a defect; excluding anything
 * else would quietly weaken it.
 */
const SKIP_FILES = new Set([
  'scripts/check-placeholders.mjs',
  'docs/release-checklist.md',
  'tests/release.test.ts',
]);

const BINARY = /\.(png|jpe?g|gif|ico|woff2?|ttf|pdf|zip|gz)$/i;

/**
 * Every placeholder site under `root`.
 *
 * @param {string} root directory to walk
 * @returns {Array<{ file: string, line: number, kind: string, text: string }>}
 */
export function scan(root) {
  const findings = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
        continue;
      }
      if (!entry.isFile() || BINARY.test(entry.name)) continue;
      const name = relative(root, full).split('\\').join('/');
      if (SKIP_FILES.has(name)) continue;
      let text;
      try {
        text = readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      // A stray binary that slipped past the extension filter is not text to report on.
      if (text.includes('\u0000')) continue;
      for (const [index, line] of text.split(/\r?\n/).entries()) {
        for (const { kind, pattern } of PLACEHOLDERS) {
          pattern.lastIndex = 0;
          if (pattern.test(line)) {
            findings.push({
              file: relative(root, full).split('\\').join('/'),
              line: index + 1,
              kind,
              text: line.trim(),
            });
          }
        }
      }
    }
  };
  walk(root);
  return findings;
}

const invokedDirectly = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (invokedDirectly) {
  const at = process.argv.indexOf('--root');
  const root = at === -1 ? fileURLToPath(new URL('..', import.meta.url)) : process.argv[at + 1];
  const findings = scan(root);

  if (findings.length === 0) {
    console.log('no publishing placeholders remain: nothing in this tree points at a guessed account.');
    process.exit(0);
  }

  console.log('| File | Line | Placeholder | The line |');
  console.log('| --- | --- | --- | --- |');
  for (const finding of findings) {
    const text = finding.text.replace(/\|/g, '\\|');
    console.log(`| \`${finding.file}\` | ${finding.line} | ${finding.kind} | \`${text}\` |`);
  }
  const kinds = [...new Set(findings.map((finding) => finding.kind))].join(', ');
  console.log(`\n${findings.length} placeholder sites remain (${kinds}).`);
  console.log('Replace them before pushing or publishing — see docs/release-checklist.md.');
  process.exit(1);
}
