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
    const continuation = tracesOf('scenario-d.json')[1] as FixtureScenario;
    expect(continuation).toBeDefined();
    const config = applyFailMode('fail-streaming-continuation', configFromTrace(continuation), {
      scenario: 'd',
      trace: continuation.name,
    });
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
      const typed = trace as FixtureScenario;
      expect(applyFailMode('fail-streaming-continuation', configFromTrace(typed), { scenario: 'd', trace: typed.name }).kind).toBe('ok');
    }
  });

  it('names the trace it touches', () => {
    expect(FAIL_MODE_TARGETS['fail-streaming-continuation']).toEqual([{ scenario: 'd', trace: 'd1-stateful-continuation' }]);
  });
});

/*
 * 0.1.6, four-way audit (fault-injection pollution): a failure mode used to be
 * applied to every trace of every queue and then decide for itself whether to
 * fire, so a run that meant to break scenario c also broke scenario d's
 * continuation leg. The mode is scoped now, and the scope is enforced before the
 * transform runs: a trace outside the declared list comes back as the *same
 * object*, not merely as an equivalent one.
 */
describe('a failure mode only touches the traces it declares', () => {
  const dTraces = (): FixtureScenario[] => tracesOf('scenario-d.json');

  it('hands back an untouched trace when the scenario does not match', () => {
    for (const trace of dTraces()) {
      const base = configFromTrace(trace);
      expect(applyFailMode('fail-no-tools', base, { scenario: 'a', trace: trace.name })).toBe(base);
      expect(applyFailMode('fail-http', base, { scenario: 'c', trace: trace.name })).toBe(base);
    }
  });

  it('hands back an untouched trace when the trace name does not match', () => {
    for (const trace of dTraces()) {
      const base = configFromTrace(trace);
      expect(applyFailMode('fail-http', base, { scenario: 'd', trace: trace.name })).toBe(base);
    }
  });

  it('declares only targets that exist in the fixtures, and never declares none', () => {
    // Guard the guard: a mode added without a declared target would be scoped to
    // nowhere and the run would inject nothing at all, and a target that no
    // fixture defines would scope the mode to a trace that never gets served.
    const known = new Set<string>();
    for (const letter of ['a', 'b', 'c', 'd', 'e']) {
      for (const trace of tracesOf(`scenario-${letter}.json`)) known.add(`${letter}/${trace.name}`);
    }

    for (const [mode, targets] of Object.entries(FAIL_MODE_TARGETS)) {
      expect(targets.length, `mode ${mode} declares no target`).toBeGreaterThan(0);
      for (const target of targets) expect(known.has(`${target.scenario}/${target.trace}`), `${mode} targets ${target.scenario}/${target.trace}`).toBe(true);
    }
  });
});
