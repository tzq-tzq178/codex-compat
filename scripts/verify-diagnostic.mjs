/**
 * verify-diagnostic.mjs — TEMPORARY diagnostic wrapper, reverted once the CI failure is localised.
 *
 * Why: `npm run verify` is the step the `verify` job runs, and when it fails the detail goes
 * into a log that needs GitHub authentication to read. Check-run *annotations* are readable
 * without it, so this wrapper mirrors the four commands of the real `verify` chain, keeps the
 * same short-circuit order and exit-code semantics, and on failure turns the first few
 * diagnostic lines into `::error` workflow commands — public annotations.
 *
 * It runs the tools through `process.execPath` (not through npm and not through a shell) so
 * the Windows and Linux paths behave identically.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NODE = process.execPath;
const MAX_ANNOTATIONS = 5;

/** Same order and short-circuit as `typecheck && lint && test:coverage && build`. */
const STEPS = [
  { name: 'typecheck', entry: 'node_modules/typescript/bin/tsc', args: ['--noEmit'] },
  { name: 'lint', entry: 'node_modules/eslint/bin/eslint.js', args: ['.'] },
  { name: 'tests under coverage', entry: 'node_modules/vitest/vitest.mjs', args: ['run', '--coverage'] },
  { name: 'build', entry: 'node_modules/tsup/dist/cli-default.js', args: [] },
];

const PATTERNS = [
  /FAIL/,
  /AssertionError/,
  /expected/i,
  /error TS\d+/,
  /does not meet threshold/i,
  /ERROR: Coverage/i,
  /EADDRINUSE/,
  /cannot find module/i,
  /✗|×/,
];

const escapeCommand = (text) =>
  text.replace(/\r/g, '').replace(/%/g, '%25').replace(/\n/g, '%0A').slice(0, 400);

for (const step of STEPS) {
  const entry = join(ROOT, step.entry);
  if (!existsSync(entry)) {
    console.log(`::error::[verify-diagnostic] the tool entry for "${step.name}" is missing: ${step.entry}`);
    process.exit(1);
  }

  const result = spawnSync(NODE, [entry, ...step.args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const status = result.status;

  if (status === 0) {
    console.log(`[verify-diagnostic] ${step.name}: ok`);
    continue;
  }

  console.log(result.stdout ?? '');
  console.error(result.stderr ?? '');
  console.log(`::error::[verify-diagnostic] step "${step.name}" failed with exit code ${status ?? 'null (signal)'}`);

  const lines = output
    .split('\n')
    .map((line) => line.replace(/\r/g, '').trimEnd())
    .filter((line) => line.length > 0);
  const matched = lines.filter((line) => PATTERNS.some((pattern) => pattern.test(line)));
  const chosen = (matched.length > 0 ? matched : lines).slice(0, MAX_ANNOTATIONS);
  for (const line of chosen) {
    console.log(`::error::[${step.name}] ${escapeCommand(line.trim())}`);
  }

  process.exit(status === null ? 1 : status);
}

console.log('[verify-diagnostic] all four steps passed');
