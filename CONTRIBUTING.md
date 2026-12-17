# Contributing

`codex-compat` answers exactly one question: **can this LLM endpoint actually run
Codex?** It replays hand-crafted Codex-style Responses API traces and grades the
endpoint, printing a terminal, Markdown, HTML, or JSON report.

This file covers how to run the project, the three rules that are not
negotiable, and what to do when you touch the verdict ladder or the assertion
registry.

## Development environment

Requirements are deliberately boring.

- **Node.js >= 20** (declared in `package.json` `engines`). CI runs the suite on
  Node 20 and 22; development and every measurement recorded in this repository
  were made on Node v26.13.1 / npm 11.20.0 (Windows 11).
- npm with a committed lockfile.

```bash
npm ci

npm run typecheck   # tsc --noEmit
npm run lint        # eslint .
npm run test        # vitest run
npm run test:coverage  # vitest run --coverage -- enforces the 85/70/85/85 thresholds
npm run build       # tsup
npm run verify      # typecheck && lint && test:coverage && build -- the gate CI runs
```

The zero-config demo needs no endpoint, no key, and no network:

```bash
npm run demo        # replays the suite against the bundled fake endpoint (mock pass)
npm run demo:fail   # mock fail-missing-events -- watch a scenario fail on purpose
```

Running the CLI with no arguments at all does the same thing as `npm run demo`:
the bundled fake endpoint is replayed in full. Useful flags while you work:
`--only <a|b|c|d|e>` runs a single scenario, `--verbose` prints every assertion
rather than only failures and warnings, `--quiet` prints one summary line, and
`--dry-run` prints what would be sent and stops.

## Three hard rules

These are properties of the tool, not style preferences. A change that breaks
one of them is not mergeable, however small it looks.

### 1. A key only ever comes from the environment

The API key is read from the environment -- `CODEX_COMPAT_API_KEY`, falling back
to `OPENAI_API_KEY`, or the variable named by `--api-key-env <NAME>`. Passing a
key on the command line is **rejected**, not ignored: `assertNoPlaintextKey`
rejects `--api-key`, `--key`, `--token`, `--apikey`, `--api_key`, `--auth`,
`--bearer`, and `--access-token` before the argument parser runs, and the process
exits with code 2 (could not run). Argument lists end up in shell history,
process listings, CI logs, and crash dumps; a key on the command line is a key
already leaked.

Corollary: never add a flag, a helper, or a test that accepts a key as an
argument, and never print a key in an error message.

Two more guards sit in the same place, and both run **before any request is
sent**:

- The URL policy classifies the target as loopback, private network, or public.
  Loopback runs as-is; a private-network endpoint needs `--allow-private`; a
  public endpoint needs `--allow-remote`.
- Requests are spent against a budget: `--max-requests` (default 8, and the live
  suite spends 7), `--timeout` (the overall deadline for one exchange),
  `--idle-timeout` (the gap between body chunks), and `--max-response-bytes` all
  clamp to the hard ceiling in `src/security/limits.ts` (`ABSOLUTE_LIMITS`) even
  when asked to go higher.

### 2. Reports and logs are redacted

Everything the report carries passes through the redactor (`src/security/redact.ts`)
before it is rendered or written. Raw request and response snippets are opt-in
via `--include-raw-snippets` and are byte-capped (`maxSnippetBytes`, default
2048); they are redacted too, which is why turning them on is safe and why
turning them off is the default.

The whole `reports/` directory is git-ignored on purpose, not file-by-file. A
report from a real endpoint is the one artefact that must never reach the public
repository, and a blind `git add -A` cannot be trusted to respect a name-based
rule.

If you add a field to a report, ask where its value came from and whether it
could carry a credential, a URL with embedded userinfo, or a response body
verbatim. When in doubt, route it through the redactor and add the check that
proves it.

### 3. "Verified" means an actual run produced it

Every claim in an issue, a PR, a report, or a doc has to be backed by real
output. This is the rule the tool itself is built on.

- A step you did not run is written as `NOT RUN` together with the next
  reproducible command. Not "should work", not "verified locally" without the
  paste.
- Do not invent exit codes, request counts, timings, hashes, or report excerpts.
- Do not edit pasted output, except to remove a secret -- and if you had to
  remove one, say so.
- The report's own scope caveats (the `NOT_TESTED_BASE` list in `src/cli.ts`)
  exist for the same reason: a report that lists only successes reads as a
  guarantee. Keep them honest and keep them travelling inside the verdict.

## Changing the verdict ladder or the assertion registry

The ladder is four rungs and no rung may be skipped:

| Rung | Means |
| --- | --- |
| `NOT-READY` | A critical check failed: either nothing usable came back, or the endpoint answered in a dialect that is not the Responses one. |
| `RESPONSES-COMPATIBLE` | Every critical check passed, but no live Codex CLI session was driven. This is the ceiling for a protocol-only run. |
| `CODEX-SMOKE-TESTED` | A real Codex CLI session was driven against it and completed. Only the smoke test can set this. |
| `CODEX-READY` | Smoke-tested and it also survived every scenario. Requires `CODEX-SMOKE-TESTED` first. |

### Adding a check

1. **Pick an id** in the family that matches the scenario exercising it: `A-*`
   (non-streaming), `B-*` (streaming), `C-*` (tool calls), `D-*` (continuation),
   `E-*` (error shapes).
2. **Declare it once** in `CHECK_REGISTRY` in `src/validators/registry.ts` with
   its name and severity. Severity decides everything: a failing `critical`
   check ends the run at `NOT-READY`, a failing `warning` check is reported and
   does not move the verdict.
3. **Use it from a scenario**, referring to the id -- never construct the id
   inline. `checkRegistryIntegrity()` fails the test suite both ways: an id used
   but not declared, and an id declared but never used.
4. **Add the test** that pins the behaviour, and check the fixture side if the
   shape cannot be produced by a live endpoint. Shapes only a broken server
   makes -- a truncated stream, a lost `call_id`, malformed SSE framing -- are
   covered by the mock fail modes (`fail-missing-events`, `fail-no-tools`,
   `fail-bad-stream`, `fail-http`) and the unit tests, never by asking somebody's
   healthy gateway to misbehave.

### Changing the ladder

If the change alters what any rung *means*, or adds or removes a rung, then
every report previously issued has had its meaning changed. That requires:

1. The code change, with the invariant spelled out (the current build asserts
   that `rank(protocolCeiling) <= rank(level)`, and that a protocol-only run can
   never print `CODEX-READY`).
2. An entry in **`DECISIONS.md`** recording what changed, why, and what a
   consumer holding an old report should now read their verdict as.
3. A `REPORT_SCHEMA_VERSION` bump in `src/constants.ts` when the report JSON
   changes in a breaking way. (`FIXTURE_SCHEMA_VERSION` gets the same treatment
   for fixture-format changes.)
4. Updated scope text in `src/cli.ts` if what a clean run does *not* prove has
   moved.

## Reporting bugs and proposing changes

Use the issue templates under `.github/ISSUE_TEMPLATE/`. Both ask for what
actually ran: the command, the exit code, and the real output. Never paste an
API key -- not a real one, not a revoked one, not a test one. If a real endpoint
was involved, paste the redacted excerpt from the report instead.

For anything that is a question rather than a reproducible bug, use
Discussions; the issue tracker is reserved for the two templates.

## Conduct

This project follows the [Contributor Covenant v2.1](CODE_OF_CONDUCT.md).
