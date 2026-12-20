/**
 * Version consistency across sources (work order: 0.1.8 version-deviation fix).
 *
 * The 0.1.7 round shipped a build that called itself `0.1.6`: only `package.json` was bumped,
 * `src/constants.ts` kept the previous literal, and the published tarball's `--version` output
 * and its machine-readable `tool.version` metadata both reported the old number.
 *
 * `npm run verify` was green through all of that, because nothing compared the two sources:
 * `tests/baseline.test.ts` compared `VERSION` against a fixture it had itself built from
 * `VERSION`, and `tests/cli-arguments.test.ts` pinned a literal that goes stale in lockstep
 * with the constant — so "both wrong together" passed every run.
 *
 * This file is the cross-source assertion that was missing, plus a guard on that pinned literal.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { VERSION } from '../src/constants.js';

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { name: string; version: string };

describe('version consistency across sources', () => {
  it('bakes the version package.json declares, not the previous release', () => {
    expect(VERSION).toBe(pkg.version);
  });

  it('keeps the version pinned in cli-arguments.test.ts equal to the constant', () => {
    // The pinned literal is checked rather than removed: it is a tripwire on the `--version`
    // output, and this assertion is what stops it from silently expiring the next time the
    // constant moves (pinned literal and constant drifting together is exactly the 0.1.7 shape).
    const source = readFileSync(new URL('./cli-arguments.test.ts', import.meta.url), 'utf8');
    const pinned = /expect\(version\.stdout\)\.toContain\('([^']+)'\)/.exec(source);
    expect(pinned, 'cli-arguments.test.ts no longer pins the --version output').not.toBeNull();
    expect(pinned![1]).toBe(VERSION);
  });
});
