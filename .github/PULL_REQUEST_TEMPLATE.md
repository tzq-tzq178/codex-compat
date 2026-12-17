# Pull request

## What this changes

<!-- One paragraph. What behaviour differs after this PR, and why it needs to. -->

## Checklist

Every box is either checked or explained. A box checked without evidence is worse
than an unchecked box.

- [ ] **`npm run verify` passes.** That is `typecheck && lint && test && build`.
      Paste the tail of the output below. If a step could not be run, say so and
      write the command that would run it -- an unrun step is reported, not
      implied.
- [ ] **New checks are registered.** Any new assertion has an entry in
      `src/validators/registry.ts` (id, name, severity `critical`|`warning`),
      the scenario that emits it refers to that id, and
      `checkRegistryIntegrity()` passes. Ids are referenced between scenarios
      and the registry; they are never invented inline.
- [ ] **Verdict-ladder changes are written down.** If this PR changes what any
      rung of `NOT-READY` / `RESPONSES-COMPATIBLE` / `CODEX-SMOKE-TESTED` /
      `CODEX-READY` *means*, or adds or removes a rung, `docs/DECISIONS.md` is
      updated in this same PR with the reasoning and the migration note.
- [ ] **No plaintext secrets anywhere in the diff.** Not in code, not in
      fixtures, not in report samples, not in pasted evidence, not in a commit
      message. The tool reads a key from the environment only and never prints
      it; a PR is not an exception.
- [ ] **No fabricated verification results.** No invented exit codes, no
      "verified locally" without the output, no expected-for-actual. Steps that
      were not executed are marked `NOT RUN` with the next reproducible command.

## Extras, where they apply

- [ ] Fixture format changed: `FIXTURE_SCHEMA_VERSION` in `src/constants.ts`
      was bumped, and `scripts/make-fixtures.mjs` regenerates the changed
      fixtures.
- [ ] Report JSON shape changed in a breaking way: `REPORT_SCHEMA_VERSION` in
      `src/constants.ts` was bumped.
- [ ] Exit-code contract changed (0 reached the verdict floor, 1 completed
      below it, 2 could not run or ran out of budget): the change and its
      rationale are recorded, since consumers key off these codes.
- [ ] Scope text changed: the "what a clean run still does not prove" list in
      `src/cli.ts` (`NOT_TESTED_BASE`) was updated to match, because a report
      that lists only successes reads as a guarantee.

## Evidence

<!-- Paste the real output: the tail of `npm run verify`, a report excerpt, or an exit code. -->
