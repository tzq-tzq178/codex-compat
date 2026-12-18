/**
 * A dry run answers one question: can the plan be paid for? It must not answer
 * with a success exit code when the budget it was given cannot cover the run it
 * would start, otherwise a caller that checks exit codes reads "fine" from a
 * run that never happened.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));

function dryRun(maxRequests: string): { status: number | null; output: string } {
  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', CLI, 'check', '--mock', 'pass', '--dry-run', '--max-requests', maxRequests],
    { cwd: ROOT, encoding: 'utf8' },
  );

  return { status: run.status, output: `${run.stdout ?? ''}${run.stderr ?? ''}` };
}

describe('a dry run reports the budget in its exit code', () => {
  it('refuses with exit code 2 when the budget cannot pay for the plan', () => {
    const run = dryRun('1');
    expect(run.status).toBe(2);
    expect(run.output).toContain('--max-requests');
    expect(run.output).toContain('raise the budget');
  });

  it('keeps exit code 0 when the budget covers the plan', () => {
    const run = dryRun('8');
    expect(run.status).toBe(0);
  });
});
