/**
 * DB-003: a run that measured part of the surface has to say so on the line it prints.
 *
 * A restricted (`--only`) or otherwise partial run's level is a lower bound, so the quiet summary —
 * the whole report a CI reads under `--quiet` — used to print `codex-compat: RESPONSES-COMPATIBLE
 * (…)`, the same sentence a complete pass prints. The exit code was already 2; the sentence was the
 * part a human (or a log reader) would get wrong. These cases pin the marker in every channel, and
 * pin the opt-in escape hatch that lets a CI which runs part of the surface on purpose read exit 0
 * without losing the marker or the floor.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function run(args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    env: process.env,
    timeout: 120_000,
  });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** The one summary line `--quiet` prints, wherever the channel sends it. */
function summaryLine(combined: string): string {
  const line = combined.split('\n').find((candidate) => candidate.startsWith('codex-compat:'));
  return line ?? '';
}

describe('DB-003: the partial marker', () => {
  it('appears in the quiet summary of a restricted run, which still exits 2', () => {
    const result = run(['check', '--mock', 'pass', '--only', 'a', '--quiet']);
    expect(result.code).toBe(2);
    expect(summaryLine(result.stdout)).toContain('PARTIAL');
    expect(result.stderr).toContain('this run is partial');
  });

  it('stays in the summary when --allow-partial-exit-0 moves the exit code to 0', () => {
    const result = run(['check', '--mock', 'pass', '--only', 'a', '--quiet', '--allow-partial-exit-0']);
    expect(result.code).toBe(0);
    expect(summaryLine(result.stdout)).toContain('PARTIAL');
    // The hatch is visible in the sentence, not only in the code.
    expect(result.stderr).toContain('--allow-partial-exit-0 was given');
  });

  it('is absent from a complete offline run', () => {
    const result = run(['check', '--mock', 'pass', '--quiet']);
    expect(result.code).toBe(0);
    expect(summaryLine(result.stdout)).not.toContain('PARTIAL');
  });

  it('does not lift a partial run above the floor', () => {
    // The hatch moves the exit code, never the level: a partial pass read against a higher floor
    // is still below that floor, so it still exits 1.
    const result = run(['check', '--mock', 'pass', '--only', 'a', '--quiet', '--allow-partial-exit-0', '--min-level', 'CODEX-READY']);
    expect(result.code).toBe(1);
    expect(summaryLine(result.stdout)).toContain('PARTIAL');
  });

  it('keeps the terminal report marker it already had', () => {
    const result = run(['check', '--mock', 'pass', '--only', 'a']);
    expect(result.code).toBe(2);
    expect(`${result.stdout}${result.stderr}`).toContain('PARTIAL');
  });

  it('is offered by `check` only', () => {
    const result = run(['doctor', '--allow-partial-exit-0']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('unknown option');
  });
});
