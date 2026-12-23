#!/usr/bin/env node
/**
 * Contract probe — the repo-side acceptance probe for the 0.2.1 repair.
 *
 * It re-checks, against the source tree as it is right now, the three things
 * an acceptance run must not have to take on trust:
 *
 *  1. the permanent regressions for the two critical misses still pass
 *     (C-FUNCTION-CALL-ITEM status missing/null, B-OUTPUT-ITEM-DONE done-only
 *     ghost and duplicate added) — a case that starts passing for the wrong
 *     reason fails the probe;
 *  2. the named fail cases really are present in the run (not deleted or
 *     renamed), so a green suite cannot hide a removed regression;
 *  3. the test totals the documents quote still equal what the suite actually
 *     contains (`vitest list --json`), in README.md, README.zh-CN.md and
 *     tests/README.md.
 *
 * Exits non-zero on any disagreement; prints one PASS/FAIL line per check.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VITEST = join(REPO_ROOT, 'node_modules', 'vitest', 'vitest.mjs');
const REPAIR_TEST = 'tests/item-contract-repair.test.ts';
const EXPECTED_REPAIR_TESTS = 55;

function runVitest(args) {
  const run = spawnSync(process.execPath, [VITEST, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = run.stdout ?? '';
  const stderr = run.stderr ?? '';
  if (run.status !== 0 && !stdout.includes('{') && !stdout.includes('[')) {
    throw new Error(`vitest ${args[0]} failed (exit ${String(run.status)}): ${stderr.slice(-500)}`);
  }
  return stdout;
}

function parseJsonTail(stdout, open, close) {
  const start = stdout.indexOf(open);
  const end = stdout.lastIndexOf(close);
  if (start < 0 || end < start) throw new Error('no JSON document in vitest output');
  return JSON.parse(stdout.slice(start, end + 1));
}

let checks = 0;
let failed = 0;
function report(ok, name, detail) {
  checks += 1;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
}

/* ---- 1. actual totals from the suite ---- */
const listed = parseJsonTail(runVitest(['list', '--json']), '[', ']');
const actualFiles = new Set(listed.map((row) => row.file)).size;
const actualTests = listed.length;

const readmeEn = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
const readmeZh = readFileSync(join(REPO_ROOT, 'README.zh-CN.md'), 'utf8');
const testsReadme = readFileSync(join(REPO_ROOT, 'tests', 'README.md'), 'utf8');

const enMatch = readmeEn.match(/the vitest suite \((\d+) files, (\d+) tests\)/);
const zhMatch = readmeZh.match(/vitest 全量测试（(\d+) 个文件、(\d+) 个用例）/);
const trMatch = testsReadme.match(/The vitest suite: (\d+) files/);

report(
  enMatch !== null && Number(enMatch[1]) === actualFiles && Number(enMatch[2]) === actualTests,
  'README.md test totals',
  enMatch ? `doc ${enMatch[1]} files / ${enMatch[2]} tests, actual ${actualFiles} / ${actualTests}` : 'line not found',
);
report(
  zhMatch !== null && Number(zhMatch[1]) === actualFiles && Number(zhMatch[2]) === actualTests,
  'README.zh-CN.md test totals',
  zhMatch ? `doc ${zhMatch[1]} 个文件 / ${zhMatch[2]} 个用例, actual ${actualFiles} / ${actualTests}` : 'line not found',
);
report(
  trMatch !== null && Number(trMatch[1]) === actualFiles,
  'tests/README.md file total',
  trMatch ? `doc ${trMatch[1]} files, actual ${actualFiles}` : 'line not found',
);

/* ---- 2. the repair regressions, run and counted ---- */
const runJson = parseJsonTail(runVitest(['run', REPAIR_TEST, '--reporter=json']), '{', '}');
report(
  runJson.numTotalTests === EXPECTED_REPAIR_TESTS &&
    runJson.numPassedTests === EXPECTED_REPAIR_TESTS &&
    runJson.numFailedTests === 0,
  'repair regressions pass',
  `${String(runJson.numPassedTests)}/${String(runJson.numTotalTests)} passed, ${String(runJson.numFailedTests)} failed`,
);

/* ---- 3. the named critical cases are present and green ---- */
const titles = new Map();
for (const file of runJson.testResults ?? []) {
  for (const result of file.assertionResults ?? []) titles.set(result.title, result.status);
}
const required = [
  ['a complete closed function_call passes', 'C-FUNCTION-CALL-ITEM complete item passes'],
  ['status missing fails', 'C-FUNCTION-CALL-ITEM status missing fails'],
  ['status null fails', 'C-FUNCTION-CALL-ITEM status null fails'],
  ['added then done passes', 'B-OUTPUT-ITEM-DONE added then done passes'],
  ['done without any added (done-only ghost) fails', 'B-OUTPUT-ITEM-DONE done-only ghost fails'],
  ['duplicate added for the same item fails', 'B-OUTPUT-ITEM-DONE duplicate added fails'],
  ['two items claiming the same output_index fails (done in add order)', 'B-OUTPUT-ITEM-DONE same output_index (add order) fails'],
  ['unknown item type on done only fails (same output_index)', 'B-OUTPUT-ITEM-DONE unknown type on done fails'],
  ['item type changed between added and done fails', 'B-OUTPUT-ITEM-DONE type changed fails'],
];
for (const [title, label] of required) {
  const state = titles.get(title);
  report(state === 'passed', label, state === undefined ? 'case not found in the run' : `case ${state}`);
}

console.log(`contract probe: ${String(checks - failed)}/${String(checks)} checks passed`);
process.exit(failed === 0 ? 0 : 1);
