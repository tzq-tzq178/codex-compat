/**
 * Regenerate `examples/verdicts/**` from the built CLI.
 *
 * One command, byte-identical output: `npm run examples`. Everything the sample
 * reports would otherwise pick up from the machine is pinned here — the fake
 * endpoint's port (`--port 8790`, so the endpoint line is the same everywhere),
 * the wall-clock timestamp, and every measured duration. The timestamp and the
 * durations are the fields a real report cannot avoid, so they are normalised to
 * fixed values *after* generation and the samples say so; the tool itself never
 * invents a time or a latency.
 *
 * The CI job runs this and then `git diff --exit-code examples/`, which is what
 * keeps these samples honest: they are either a fresh run of the current code or
 * the build fails.
 *
 * Requires a build: `npm run build && npm run examples`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'dist', 'cli.js');

/** Fixed so every sample quotes the same address; see the README in examples/. */
const PORT = 8790;
/** Fixed so regeneration is byte-identical; the samples label it as normalised. */
const GENERATED_AT = '2026-01-01T00:00:00.000Z';
/** Fixed for the same reason: a shared CI machine measures 14ms and 15ms on identical traces. */
const DURATION = '1ms';

const MODES = [
  { mode: 'pass', exit: 0 },
  { mode: 'fail-no-tools', exit: 1 },
];

/*
 * Two archived modes are the sample: a healthy report, and the failure that
 * matters most for Codex (no `function_call` item, so no tool can ever run). The
 * other three mock modes stay runnable — CI asserts their exit codes — but
 * archiving five near-identical pairs cost ~130 kB of the published tarball for
 * facts examples/README.md already states. Anything an older revision left
 * behind is removed here, so the archive cannot quietly keep a mode this list no
 * longer builds.
 */
const ARCHIVE = join(ROOT, 'examples', 'verdicts');
if (existsSync(ARCHIVE)) {
  for (const entry of readdirSync(ARCHIVE, { withFileTypes: true })) {
    if (entry.isDirectory() && !MODES.some(({ mode }) => mode === entry.name)) {
      rmSync(join(ARCHIVE, entry.name), { recursive: true, force: true });
      console.log(`${entry.name}: removed (not in MODES)`);
    }
  }
}

const ISO_INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
/** `471 bytes in 14ms`, `timed out after 1500 ms` — measured, not promised. */
const DURATION_MS = /\d+(?:\.\d+)?\s?ms\b/g;

if (!existsSync(CLI)) {
  console.error(`${CLI} is missing; run \`npm run build\` first (these samples come from the built CLI).`);
  process.exit(1);
}

let failed = false;
for (const { mode, exit } of MODES) {
  const out = join('examples', 'verdicts', mode);
  const args = ['check', '--mock', mode, '--port', String(PORT), '--format', 'md,json', '--out', out, '--out-base', 'report', '--quiet'];
  let status = 0;
  try {
    execFileSync(process.execPath, [CLI, ...args], { cwd: ROOT, stdio: 'pipe' });
  } catch (error) {
    status = error.status ?? 1;
  }
  if (status !== exit) {
    console.error(`${mode}: expected exit ${exit}, got ${status}`);
    failed = true;
    continue;
  }

  const sizes = [];
  for (const file of ['report.json', 'report.md']) {
    const path = join(ROOT, out, file);
    const before = readFileSync(path, 'utf8');
    const after = before.replace(ISO_INSTANT, GENERATED_AT).replace(DURATION_MS, DURATION);
    if (after !== before) writeFileSync(path, after);
    sizes.push(`${file} ${after.length} B`);
  }
  console.log(`${mode}: exit ${status}, ${sizes.join(', ')}`);
}

if (failed) process.exit(1);
console.log(`\nRegenerated ${MODES.length} sample reports with --port ${PORT}; generatedAt normalised to ${GENERATED_AT} and durations to ${DURATION}.`);
