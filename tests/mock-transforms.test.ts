import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { applyFailMode, configFromTrace, FAIL_MODE_TARGETS } from '../src/mock/transforms.js';
import type { FixtureScenario } from '../src/types.js';

/*
 * The mock applies a failure mode to every trace it serves, so a transform has to
 * recognise its own target from the response alone. If that recognition breaks,
 * the injected defect lands somewhere else and the run either passes or fails for
 * the wrong reason — which is exactly the failure this mode exists to make
 * visible, so it is asserted here on the transform rather than only on a verdict.
 */

const fixturesDir = join(process.cwd(), 'fixtures');

function tracesOf(file: string): FixtureScenario[] {
  const raw = JSON.parse(readFileSync(join(fixturesDir, file), 'utf8')) as { traces: FixtureScenario[] };
  return raw.traces;
}

describe('fail-streaming-continuation', () => {
  it('refuses the streaming continuation leg it is aimed at', () => {
    const continuation = tracesOf('scenario-d.json')[1];
    expect(continuation).toBeDefined();
    const config = applyFailMode('fail-streaming-continuation', configFromTrace(continuation as FixtureScenario));
    expect(config.kind).toBe('fail');
    if (config.kind !== 'fail') return;
    expect(config.status).toBe(400);
    const body = JSON.parse(config.body) as { error: { code: string; param: string } };
    expect(body.error.code).toBe('unsupported_stateful_continuation');
    expect(body.error.param).toBe('previous_response_id');
  });

  it('leaves the first leg and the stateless replay alone', () => {
    const traces = tracesOf('scenario-d.json');
    for (const trace of [traces[0], traces[2]]) {
      expect(trace).toBeDefined();
      const config = applyFailMode('fail-streaming-continuation', configFromTrace(trace as FixtureScenario));
      expect(config.kind).toBe('ok');
    }
  });

  it('names the trace it touches', () => {
    expect(FAIL_MODE_TARGETS['fail-streaming-continuation']).toEqual([{ scenario: 'd', trace: 'd1-stateful-continuation' }]);
  });
});
