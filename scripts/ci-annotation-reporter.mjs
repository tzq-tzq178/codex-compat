/**
 * ci-annotation-reporter.mjs — TEMPORARY diagnostic, not a permanent part of the suite.
 *
 * Why: the `verify` job's failure detail lives in a log that needs GitHub authentication, while
 * check-run annotations are readable without it. A failing test that prints a `::error` workflow
 * command therefore becomes visible through the public check-runs API — which is how this failure
 * gets localised without anyone handing over a token.
 *
 * Wiring (temporary, reverted once the failing test name is known):
 *   vitest.config.ts -> test.reporters: ['default', './scripts/ci-annotation-reporter.mjs']
 *
 * One annotation per failing test: repo-relative file, line, test name, first assertion line.
 * Suite-level errors get their own annotation so a collection failure cannot hide behind
 * "no failing test was reported".
 */
export default class AnnotationReporter {
  onFinished(files = [], errors = []) {
    const collect = (task, out) => {
      const children = task?.tasks ?? [];
      if (children.length > 0) {
        for (const child of children) collect(child, out);
      } else {
        out.push(task);
      }
      return out;
    };

    let failed = 0;
    for (const file of files) {
      const path = String(file?.name ?? 'unknown').replace(/\\/g, '/');
      for (const test of collect(file, [])) {
        if (test?.result?.state !== 'fail') continue;
        failed += 1;
        const message = String(test.result.errors?.[0]?.message ?? 'failed').split('\n')[0].slice(0, 220);
        const line = Number(test.location?.line ?? 1) || 1;
        console.log(`::error file=${path},line=${line}::[vitest] ${test.name} — ${message}`);
      }
    }

    for (const error of errors) {
      const message = String(error?.message ?? error ?? 'unknown suite-level error').split('\n')[0].slice(0, 220);
      console.log(`::error::[vitest] suite-level failure (no failing test reported it): ${message}`);
    }

    if (failed === 0 && errors.length === 0) {
      console.log('::notice::annotation reporter: every test it saw reported pass, vitest reported no suite-level error');
    }
  }
}
