/**
 * The exit-code contract, from the outside.
 *
 * Exit 0 means "this run answered the question it was asked". Two cases used to look like answers
 * when they were not: a run with no usable credential (it measured the gateway's rejection of an
 * empty key and reported NOT-READY) and a restricted or partial run (its level is a lower bound,
 * so a clean `--only a` run read as a pass). Both now exit 2 — "could not decide" — and the third
 * case here keeps a 5xx from being answered with advice about mounting routes.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fixesForFailures } from '../src/index.js';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function run(args: string[], env: Record<string, string> = {}): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 120_000,
  });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('a run that cannot present a credential', () => {
  it('stops as a configuration error, sends nothing, and prints no verdict', () => {
    const result = run(
      ['check', '--base-url', 'http://127.0.0.1:9/v1', '--model', 'm', '--allow-private', '--api-key-env', 'CC_EMPTY_KEY'],
      { CC_EMPTY_KEY: '' },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('CC_EMPTY_KEY is set but that variable is empty or missing');
    expect(result.stderr).toContain('Nothing was sent');
    // The point of this case: no verdict line at all, so a reader cannot mistake the run for a
    // statement about the endpoint.
    expect(`${result.stdout}${result.stderr}`).not.toContain('VERDICT');
  });
});

describe('a run that measured only part of the surface', () => {
  it('exits 2 instead of reporting a pass', () => {
    const result = run(['check', '--mock', 'pass', '--only', 'a']);
    expect(result.code).toBe(2);
    expect(`${result.stdout}${result.stderr}`).toContain('this run is partial');
  });

  it('still exits 0 for the complete offline run', () => {
    const result = run(['check', '--mock', 'pass']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('VERDICT');
  });
});

describe('advice after an operational failure', () => {
  it('drops the route and base-URL hints when a 5xx came back, and keeps them otherwise', () => {
    const ordinary = fixesForFailures(['E-BAD-REQUEST-STATUS']).map((fix) => fix.id);
    expect(ordinary).toContain('F-V1-RESPONSES-ROUTE');
    const afterFiveHundred = fixesForFailures(['E-BAD-REQUEST-STATUS'], [], ['F-V1-RESPONSES-ROUTE', 'F-ENDPOINT-BASE-URL']).map(
      (fix) => fix.id,
    );
    expect(afterFiveHundred).not.toContain('F-V1-RESPONSES-ROUTE');
    expect(afterFiveHundred).not.toContain('F-ENDPOINT-BASE-URL');
  });
});
