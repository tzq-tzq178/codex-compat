# Decisions

Every non-obvious choice in this tool, with the reason it was made and what it costs. If you are reading the
code and wondering "why is it like this", the answer should be here. Dates are omitted on purpose: this file
describes the released design, not a development diary.

## The product is a verdict, not a score

**Decision.** The output is one of four rungs — `NOT-READY` < `RESPONSES-COMPATIBLE` < `CODEX-SMOKE-TESTED` <
`CODEX-READY` — plus a list of failed assertions. There is no percentage, no weighted score, no letter grade.

**Why.** A compatibility question is answered by *which capability* does not hold, not by how close a number is
to 100. A score invites arguing about the threshold; a rung forces the report to name the broken capability
(`C-ARGUMENTS-JSON`, `D-NO-FALSE-GLOBAL-FAILURE`, …). Every rung above the ladder is gated by evidence the tool
can actually produce, and the report says in one sentence why it stopped where it stopped.

**Consequence.** `compareVerdicts()` exists so a CI pipeline can compare runs on rank, not prose. Reports stay
machine-comparable (`verdict.level` in JSON) while remaining readable in the terminal.

## The ladder has a ceiling this tool cannot reach

**Decision.** `CODEX-READY` is structurally unreachable from a normal run, and `CODEX-SMOKE-TESTED` is
unreachable without driving the real `codex` CLI. `PROTOCOL_CEILING_NOTE` states this in the report itself.

**Why.** A protocol conformance check cannot prove that a real client works against a real endpoint. Claiming
`CODEX-READY` from a replayed trace would be exactly the kind of unfalsifiable claim this tool exists to replace.
Reaching `CODEX-SMOKE-TESTED` requires `--codex-smoke` with a `codex` binary on `PATH` whose run produced the
expected output; reaching `CODEX-READY` additionally requires that the same run report a *real* endpoint, not the
bundled mock. Both conditions are checked in `src/verdict.ts`, not promised in prose.

**Consequence.** A green mock run reports `RESPONSES-COMPATIBLE` and prints why it stopped one rung below. That
is the honest ceiling, and it is visible in the first screen of output.

## Traces are hand-crafted, never recorded

**Decision.** `fixtures/*.json` contain hand-written SSE streams. Every scenario declares `hand-crafted: true`
and `recorded: false`, and the loader refuses a file that contradicts itself.

**Why.** A trace recorded from a vendor endpoint carries whatever was in the request: keys, hostnames, org ids,
prompt content. Shipping that in a public repository is a leak that no amount of `.gitignore` prevents. It also
freezes someone else's behaviour as the expected one — including their bugs. Hand-written traces encode what the
dialect *requires*, which is the thing being graded.

**Consequence.** The fixtures are evidence of the spec, not of a vendor. They are also diffable: a scenario change
is a reviewable JSON diff, not a binary blob.

The loader additionally scans strings for credential shapes and refuses to load a fixture that looks like it
contains one, and validates the manifest in both directions (a scenario without a manifest entry and a manifest
entry without a scenario are both errors). This is a *fixture* guard, not a substitute for keeping real data out
of the repo.

## Fixtures stay outside the bundle

**Decision.** `tsup` does not bundle the JSON traces; they are read from disk at runtime, and the package ships
`fixtures/`.

**Why.** An operator with a stubborn endpoint must be able to add a trace, or to keep a set of local traces with
internal hostnames, without rebuilding or forking the tool. The schema is validated on load, so an edited file
either conforms or fails loudly.

**Consequence.** `dist/cli.js` resolves the fixtures directory relative to itself with a small candidate list,
and a missing directory is a hard error naming the path it looked in — never a silent fallback to "no scenarios".

## Two authority channels: assertion ids and fix ids

**Decision.** Each assertion has an id of the form `X-SOMETHING` in one of five groups (A response envelope, B
streaming, C tool calls, D state, E error shapes) and a *level*: `critical` (26 assertions) or `warning` (28
assertions). Fixes are a separate namespace, `F-…` (18 entries), referenced from assertions by `fixId` (35
references).

**Why.** The assertion id is what the user quotes in a bug report or a CI allowlist; the fix id is what the report
recommends doing. Overloading one namespace would make "which check failed" and "what should I change" the same
string, and a fix can legitimately apply to several assertions.

**Consequence.** `CHECK_REGISTRY` in `src/validators/registry.ts` is the single declaration of every assertion, and
`checkRegistryIntegrity()` plus `tests/registry.test.ts` enforce it: no duplicate ids, every declared id is
emitted by a scenario or the verdict, every emitted id is declared, and every `fixId` points at a real fix. The
registry test also runs all five mocked modes and asserts that more than forty ids were actually observed end to
end — a declaration that nothing ever fires is a lie the tests can catch.

## Levels are attached to assertions, not to scenarios

**Decision.** A scenario's result (`PASS` / `FAIL`) is derived from the assertions it emitted, and severity lives
on those assertions (`critical` = a Codex CLI session breaks, `warning` = it works but surprised).

**Why.** The same scenario can be a hard failure on one endpoint shape and merely surprising on another. Scenario
-level severity would force one of those to lie. It also lets `--min-level` and CI policies be written in terms of
the thing that actually decides the verdict.

**Consequence.** The report shows both: the per-scenario rollup (for reading) and the per-assertion level (for
deciding). A run can be `NOT-READY` with only warnings in one scenario and a single critical failure in another.

## Two legs per scenario where behaviour diverges

**Decision.** Scenario (d)-Tool-round-trip runs twice: a *stateless* leg (resend the whole transcript) and a
*stateful* leg (`previous_response_id`). The stateful leg is skipped entirely when the stateless leg already
failed.

**Why.** The two legs exercise different server-side responsibilities, and a server can implement one and not the
other. Running the second leg against a server that already failed the first produces noise (and burns requests)
without adding information about a distinct capability.

**Consequence.** In a run where the first leg fails, the report shows a lower request count. That is why a
"6 of 8 requests used" figure is normal for some failing runs, and the skipped leg carries the reason rather than
a fake result.

## A request budget that is enforced, and reported as skipped

**Decision.** The default budget is 8 requests with a hard ceiling of 64 (`--max-requests`). When the budget runs
dry the affected scenarios are marked **skipped** with a `budget: …` reason — not failed, not silently dropped.

**Why.** A diagnostic that can send unbounded requests to someone's endpoint is a denial-of-service tool with a
nice report. Keeping the default at the number that a full pass actually needs (8) means the *default* run is
complete and the ceiling is only reachable deliberately.

**Consequence.** Exhausting the budget lowers the evidence base of the verdict instead of masquerading as a
failure. `report.verdict.incomplete` and `report.verdict.completenessNote` name it, and `coverage()` counts the skips.

The budget is spent at the CLI level, before a request is issued, so it holds across scenarios rather than per
scenario.

## No retry loop, and no `--retries` flag

**Decision.** There is no retry mechanism and no flag to enable one. The configuration fields that once claimed
to configure retries were deleted.

**Why.** A compatibility verdict describes first-attempt behaviour. A retry loop converts "the endpoint
occasionally emits a malformed frame" into "the endpoint is fine", which is precisely the defect a client must
survive rather than hide. The tool reports the transient failure instead of retrying through it.

**Consequence.** A flaky endpoint is reported as flaky, and the run is deterministic in the sense that matters:
the same endpoint state produces the same verdict. The deleted fields were removed rather than left harmless
because a declared limit that no code path reads is a promise in a configuration file that the tool cannot keep.

## Redaction is lossy on purpose

**Decision.** Secrets are replaced with fixed placeholders (`[REDACTED]`), never with partial values (`sk-…abcd`).
Redaction happens at the boundary: any text that reaches a report, a log line, or an evidence field passes
through the `Redactor` first, and the runner redacts before it stores anything.

**Why.** A partial secret is still a secret, and a masked-but-present one leaks the length and the prefix. The
`Redactor` also counts what it replaced, so "nothing was redacted" is a checkable fact rather than a hope. URLs
are redacted by parsing (userinfo dropped, sensitive query values replaced), not by regex, because regex URL
redaction fails on exactly the escaping that endpoints use.

**Consequence.** Report evidence fields are safe to paste into a public issue, which is the workflow the report
format is designed for. The cost is that a debugging session sometimes needs the raw value — which is why the
redactor is a library (`Redactor`) and the CLI redacts unconditionally.

## The key is read from the environment or not at all

**Decision.** The API key comes from `CODEX_COMPAT_API_KEY`, then `OPENAI_API_KEY`, or from the variable named
by `--api-key-env`. There is no `--api-key`-style flag, and the CLI refuses to run if a literal key appears in
argv (`assertNoPlaintextKey`).

**Why.** A key on the command line is a key in `ps`, in shell history, and in the CI log of the pipeline that
invoked the tool. Passing the *name* of the variable keeps the ergonomics and removes the leak. The refusal is
deliberate friction: a tool whose whole output is "here is my endpoint's behaviour" must not teach its users to
paste credentials into terminals.

**Consequence.** `FORBIDDEN_KEY_FLAGS` is a named list, so a future contributor adding `--token` fails a test
rather than a review. Reports never contain the key; the `keySource` field records *which* variable was used.

## The URL policy is enforced, not advisory

**Decision.** A public target requires `--allow-remote`; a private-network target requires `--allow-private`;
loopback and `*.localhost` need neither. Without the flag the run stops with exit code 2 before the first request.

**Why.** Printing "note: this looks like a production host" and continuing is a warning that gets ignored, and a
tool that mails your API key to whatever host it was pointed at is a credential-exfiltration path with a
diagnostic attached. Loopback is exempt because the bundled mock and a local gateway are the intended targets.
The tool classifies; it never discovers.

**Consequence.** Pointing the tool at a public endpoint is a deliberate two-step act, and the refusal message
names the flag and the exact normalised URL that would be called.

## Loopback is the default target, the public URL is never a default

**Decision.** With no arguments the CLI runs against the bundled mock. A live run requires an explicit
`--base-url`; there is no implicit fallback to `api.openai.com`.

**Why.** A default that spends money on someone's real account, or that interprets "no argument" as consent to
call a third party, is a footgun in a tool meant to be run casually and often. `--mock` is also a real mode, not
a stub: it is the same pipeline against a fixture, so the zero-config run demonstrates the report format.

**Consequence.** `npx codex-compat` is always safe to run and always prints a complete report. Convenience is
traded for an explicit flag on live runs, which is the right trade for a tool whose most common first action is
being tried out.

## The JSON report is the document; renderers read it, not the other way round

**Decision.** `--format json` writes a complete `ReportEnvelope`, and the markdown, HTML and terminal renderers
must be able to render *from that document*.

**Why.** A JSON report that cannot be re-rendered is a second, divergent description of the run. The round-trip
requirement keeps one source of truth and makes the JSON safe to archive and re-read later — which is how a CI
pipeline stores evidence.

**Consequence.** Per-scenario assertion groups are *derived* from the flat `assertions` array by the report layer
(`assertionsFor` / `coverageFor` in `src/report/shared.ts`) rather than stored per scenario, and a regression test
renders the round-tripped document in all three formats. This was a real defect found by that test: the renderers
originally read `scenario.assertions`, which does not exist in the JSON document.

## Terminal width is a correctness property

**Decision.** The terminal renderer wraps to the real width (default 110 columns, clamped to 60–200), and a
regression test renders both a passing and a failing envelope at four widths with colour on and off, asserting
that **no** line exceeds the width once ANSI escapes are stripped.

**Why.** A report that wraps in the middle of a fix instruction or a verdict reason is a report that will be
misread, and auto-wrapped lines destroy the alignment that makes the tables readable. Width is part of the
contract because the terminal is the default output.

**Consequence.** This produced a second real defect: `wrap()` could spend a separator space on an already-full
line, and several long lines bypassed wrapping entirely. The deeper constraint is recorded in the code — the
width helper counts ANSI escape characters as columns, so only strings that fit on one line may be coloured whole;
anything that might wrap is wrapped as plain text first.

## Exit codes are a contract

**Decision.** `0` = `RESPONSES-COMPATIBLE` or better; `1` = a valid run whose verdict is below the floor
(`--min-level`, which defaults to `RESPONSES-COMPATIBLE`); `2` = the run did not happen (a refused or missing
target, or the request budget running out mid-run — measured 2026-12-18, see the consequence below).

**Why.** CI needs to distinguish "the endpoint is incompatible" (a finding) from "the tool could not run" (an
infrastructure problem). Collapsing them makes a broken pipeline look like a broken endpoint.

**Consequence.** Exit `2` never carries a verdict. A transport failure is *not* exit 2: the run happened, the
assertions fail, the verdict is `NOT-READY` and the exit code is `1` (measured: `--base-url http://127.0.0.1:9/v1`
against a closed port). Exit `2` is reserved for runs that cannot produce a complete picture at all — and when the
budget runs out the report is still written, marks itself `verdict.incomplete: true` and gives the reason in
`verdict.completenessNote`.

**Precedence: `1` beats `2`.** A run that established at least one critical failure has already decided something
about the endpoint, so a budget that runs out afterwards still reports `1`; the report carries
`verdict.incomplete: true` and the reason in `verdict.completenessNote`, which is what tells a reader the run was
partial. `2` is therefore reserved for a partial run that established *nothing* critical — one that genuinely
cannot say whether the endpoint works. Pinned by the "exit code precedence" block in `tests/pipeline.test.ts`:
`check --mock fail-http --max-requests 1` → `1` with `incomplete: true`; `check --mock pass --max-requests 1` →
`2` with `incomplete: true`.

## The mock server is simulated in-process, not containerised

**Decision.** The bundled mock is a real `http` server on an ephemeral port, started and stopped in-process,
with a per-scenario queue that decides which trace a request receives. No docker, no external process, no
fixed port.

**Why.** Determinism: a fixed port collides, an external process needs a lifecycle, and a container needs a
runtime on the user's machine. Port 0 plus sequential scenario execution gives an unambiguous mapping from
request to trace, which is what makes the tool's own assertions trustworthy.

**Consequence.** The mock is fast and offline. `--mock` is not by itself an exit-code state: a recognised mode
decides what the endpoint does, and an unrecognised mode *name* is a parameter error — the run stops with exit `2`
before the first request and prints the allowed names. That is deliberate. While an unknown name silently meant
"off", `--mock nope --base-url <real-url> --allow-remote` skipped the simulation and spent real requests against a
real endpoint; refusing the flag is what stops a typo from becoming a live run. It also means the mock is not a
conformance reference — a green mock run proves the checker and the fixture agree, and the report says so.

## `fail-http` is an extra mode beyond the spec

**Decision.** Alongside `pass`, `fail-missing-events`, `fail-no-tools` and `fail-bad-stream`, there is a fifth
mode, `fail-http`, which fails at the transport layer.

**Why.** The documented failure modes all describe a *dialect* defect. Nothing covered the case that most often
confuses users in practice: the endpoint is not speaking HTTP SSE at all (wrong path, auth failure, JSON error
body, HTML login page).

**Consequence.** This is an addition beyond the original specification, so it is recorded here rather than
presented as spec. It is the mode that exercises `A-HTTP-STATUS` and the "no 2xx" verdict path.

## `A-HTTP-STATUS` and `B-CONTENT-TYPE` are exempt from the completeness rule

**Decision.** These two transport-level assertions never count as "not evaluated" for the purpose of the
"every scenario ran, every check was evaluated" rule.

**Why.** They are decided by the HTTP response itself. If a scenario never got far enough for the transport
checks to matter, the transport verdict is already expressed by the failure that stopped it; counting them as
unevaluated would muddy an otherwise exact statement about what the run proved.

**Consequence.** `UNREACHABLE_IDS` in `src/verdict.ts` is the explicit, testable list. Any other unevaluated
assertion makes the report `incomplete` and prevents a positive verdict from overstating itself.

## Advisory signals do not fail a run

**Decision.** Some checks describe a *client* behaviour that is not a protocol violation (for example whether a
`thinking`-style event leaked into a visible channel). These are `warning`-level and opt-in per fixture.

**Why.** The tool grades the endpoint, not the client's display layer. A warning lets the operator see the
surprise while the verdict keeps meaning "Codex will work".

**Consequence.** Warnings are counted separately (`warn`) and are visible in the report's per-scenario rollup, so
they cannot be mistaken for either a pass or a failure.

## Only two runtime dependencies

**Decision.** `commander` for argument parsing and `zod` for the fixture and report schemas. Everything else —
SSE framing, HTTP, redaction, rendering, colour handling — is written here.

**Why.** Argument parsing and schema validation are the two places where hand-rolling produces subtle bugs with
bad failure modes (silently ignored flags, accepted-but-wrong JSON). Framing an SSE stream is the opposite: the
tool's entire value is its exact handling of buffering, partial frames and `[DONE]`, so delegating it would hide
the behaviour under test. Dependencies are also a supply-chain surface for a tool that handles API keys.

**Consequence.** The dependency count is a feature that is tested by review, not by code: adding one is a
decision that belongs in this file.

## The package is ESM-only, Node ≥ 20, and `npx`-able

**Decision.** `type: module`, `target: node20`, built with `tsup`, published under a scope with a
`codex-compat` bin.

**Why.** The audience is people who will run one command to find out whether their gateway works, and then
possibly import the library. Shipping both formats doubles the surface for no benefit here, and Node 20 is the
floor where the HTTP and stream primitives used here are stable.

**Decided, 2026-12-18.** The bare name `codex-compat` is already taken on npm — published and maintained by
`cosmicfish` — so first publication uses the unscoped name `codex-compat-cli`, version `0.1.0`, on the GitHub
repository `tzq-tzq178/codex-compat`. The `codex-compat` bin name and `TOOL_NAME` deliberately stay as they are:
the bin is what people type and the tool name is what the report prints, so neither follows the package name.
`scripts/check-placeholders.mjs` carried this decision while it was open — the gate was red until the name
existed, and it is now green — and CI keeps it that way.

**Consequence.** A dual-format build is listed in `ROADMAP.md`, not implemented. The shebang lives in exactly
one place (`src/cli.ts`), because `tsup` adding a second one produced a `dist/cli.js` whose first line was a
duplicate banner — a defect that only shows up when the built artifact is actually executed, which is why the
acceptance check runs `dist/cli.js`, not `src/cli.ts`.

## The CLI module is importable

**Decision.** `src/cli.ts` exports `main(argv)` and performs its side effect only when it is the process entry
point. The PEP-style guard is explicit.

**Why.** A CLI that runs on import cannot be tested in-process, and the acceptance checks and the tests both need
to invoke the real command function rather than a subprocess. Subprocess tests would also be slower and would
hide stdout wiring behind a pipe.

**Consequence.** `tests/pipeline.test.ts` calls `main()` with a silenced stdout, which is how the report
round-trip defect was caught. Library consumers get `src/index.ts`, which re-exports the pipeline without
`commander`.

## Coverage is scoped

**Decision.** `vitest.config.ts` excludes `src/cli.ts`, `src/fixtures.ts`, `src/types.ts` and the smoke module
from coverage thresholds.

**Why.** Those modules are covered by scenario-level acceptance runs (the CLI is executed end to end by the
acceptance checks) or contain no executable logic (type declarations). A threshold on a module that is exercised
by a shell command produces a number that is neither enforced nor informative.

**Consequence.** The threshold applies to the logic modules where a missing branch is a missing check. The
exclusions are declared in one place and reviewed like any other decision.
