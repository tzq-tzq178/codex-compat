# Limitations

This tool produces one sentence about an endpoint, and the honest half of that sentence is what it
cannot establish. The scope text below is shipped inside every report rather than kept in this file, so
a reader who only sees the verdict still sees the caveats (`src/cli.ts:65-82`, `src/verdict.ts:9-11`).

## Manual equivalent traces are not a real Codex session

The live suite is a set of hand-crafted, documented-shape transcripts. Replaying them establishes that
an endpoint speaks the Responses dialect for the five scenarios. It does not establish that the Codex
CLI works against it: `PROTOCOL_CEILING_NOTE` says so in one sentence, "It does not drive the Codex
CLI, so it cannot prove that a CLI session completes"
(`src/verdict.ts:99-101`), and every report whose run did not drive a CLI session carries the scope
line "A real Codex CLI session. Until `codex-smoke` produces a recorded run, this report speaks about
the wire format only" (`src/cli.ts:81-82`).

## The top two rungs are unreachable without a real CLI session

`RESPONSES-COMPATIBLE` means every critical check passed and nothing more. `CODEX-SMOKE-TESTED` and
`CODEX-READY` require `realCliTested`, which a protocol-only run never sets, so such a run can never
print `CODEX-READY` no matter how clean the results are (`src/verdict.ts:32-35`, `165`). The report
states the highest rung the wire-format evidence can justify as a separate field, `protocolCeiling`,
with the invariant `rank(protocolCeiling) <= rank(level)` (`src/verdict.ts:189-199`).

`--codex-smoke` is the only path that can raise the ceiling, and three things about it are worth stating
plainly. First, the wiring exists: a successful probe plus a successful session sets `realCliTested`
(`src/cli.ts:261-264`, `409-433`). Second, a session is driven in a throwaway `CODEX_HOME` that codex-compat
creates itself, fills with a complete `config.toml` (a `codex-compat` provider with `wire_api = "responses"`,
`base_url` pointing at the endpoint under test, and the key handed over through the `env_key` variable rather
than stored in the file), and deletes again afterwards — `--keep-logs` keeps it for inspection, and only the
directory's basename ever reaches the report, because the absolute path carries the operator's user name
(`src/codex-smoke/index.ts:77-106`, `281-320`). Third, it has been verified end to end exactly once: on
2026-12-18 a real Codex CLI (`0.179.0`) completed both a text session and a tool round trip through this path, so
`realCliTested` was set and the run reached `CODEX-READY` (`docs/cases/l2-self-hosted-gateway.md`). The
repository still carries no recorded run of its own, no `codex` binary is on `PATH` on the machine this was built
on, and the smoke path refuses to guess flags when the installed CLI does not expose the expected subcommand
shape. One gateway is not a track record.

`--mock` cannot be combined with `--codex-smoke`, and a mock run never publishes a CLI rung even when a session
was recorded: the bundled fake endpoint shows that the checker and its own fixture agree, which is not evidence
about any gateway, so the fixture cannot raise the ceiling.

## A verdict is scoped to what the report names

The model, the endpoint, the tool version and the generation timestamp are recorded in the report, and
the closing line says the judgements "describe the model, endpoint and date recorded above only". A
verdict is not a permanent property of a gateway: the compatibility of a gateway moves, and a report
written today must not be read as a standing claim (`src/fixes.ts:14-16`). `compareVerdicts` refuses to
rank two runs on different rungs for the same reason (`src/verdict.ts:252-265`).

## There is no percentage and no score

The tool never reports a combined percentage instead of a verdict. The level is one of four words, and
the counts next to it are counts: `N/M assertions`, requests spent against the budget, warnings raised,
assertions that could not be evaluated. A "58 of 77 assertions passed" line is a coverage statement, not
a grade, and it cannot be converted into one: `critical` and `warning` assertions do not trade off
against each other, and a skipped assertion is not a passed one.

## One wrong scenario does not mean every workflow is broken

A scenario can fail for its own reasons. The verdict says so explicitly: when a critical check decides
the outcome, it adds "severity note: a critical check decides the verdict, so this run stops at
NOT-READY — the failures above are protocol gaps rather than proof that every path is broken"
(`src/verdict.ts:148-152`). When some scenarios did not run at all, the verdict is described as "a lower
bound on what is wrong rather than a complete picture" (`src/verdict.ts:153-157`). The per-scenario and
per-mode tables exist to keep a single failure attributable: scenario d reports its two continuation
styles separately, and `D-NO-FALSE-GLOBAL-FAILURE` exists precisely to prevent one style's failure from
being generalised into "all tool workflows are broken".

## Provider error wording is not compared against any vendor

No vendor's error catalogue is embedded in this repository. Error assertions judge shape and class, not
sentences: `E-BAD-REQUEST-STATUS` uses the status code, `E-BAD-REQUEST-JSON-ERROR` and
`E-ERROR-OBJECT-SHAPE` use parseability and the presence of `error.message` with a `type` or `code`, and
`E-MODEL-NOT-FOUND-ERROR-CLASS` combines a 404 with a local check for a model-related message. The tool
never asserts that a particular product words its errors a particular way, and it never compares an
observed message against documented vendor text.

## The fix library states confidence, and never a confirmed defect

Each of the 18 remediation entries carries a confidence: `verified` means "we have seen this failure on
this stack", `likely` means "this is the usual cause of this symptom", `unverified` means "possible, not
confirmed" (`src/fixes.ts:6-23`). In this build 11 entries are `verified` and 7 are `likely`; none is
`unverified` and none names a vendor as defective. The calibration note is explicit about what
`verified` covers: the symptom-to-cause mapping was reproduced against the bundled mock endpoint, and
the vendor association is "`likely` at best and is labelled as such in the action text". A fix is a
hypothesis with a label, not a diagnosis of somebody else's platform.

## `usage` and event richness are warnings

A missing `usage` block, a missing `[DONE]` sentinel, absent `content_part.*` events, duplicate events,
a non-monotonic `sequence_number` and an unknown event name are all `warning`-level. They are reported
because they are real differences, and they never decide the verdict: a gateway that runs but is merely
event-light or silent about tokens must not be killed by this tool
(`src/verdict.ts:107-109`, `src/validators/registry.ts:150-157`, `235-241`).

## Skips are gaps, not evidence

In the bundled passing run, 12 of 67 assertions could not be evaluated. Some are structurally
unevaluable against a self-contained run: an endpoint the tool does not control cannot be asked to
return 401 or 429 on demand, so the auth and rate-limit classifiers are skipped with that stated reason
rather than reported as passes (`src/scenarios.ts:807-813`). The report lists every skip with its
reason, and the verdict states how many there were. A clean verdict with many skips means "nothing
critical contradicted this", not "everything was checked".

## The failure-mode detectors are verified against the mock only

Shapes that only a broken server produces — a truncated stream, a lost `call_id`, malformed SSE
framing, a Chat-Completions envelope — are covered by the mock fail modes and the unit tests, never by
asking a healthy gateway to misbehave (`CONTRIBUTING.md:128-133`). That is how the detectors themselves
are verified, and it is also the limit of the claim: this checkout contains no observation of a real
gateway failing these ways. The four mock fail modes and their expected verdicts are checked into
`examples/verdicts/`, generated against the bundled fake endpoint, "so nothing here is evidence about
any real server".

## Not measured at all

The scope list in every report names what a clean run still does not prove
(`src/cli.ts:72-79`), and this is the same list:

- tool execution: the tool never runs a tool, it only checks that the protocol hands over a well-formed
  call;
- streaming shapes only a broken server can produce, as above;
- stateful continuation: the HTTP scenario d only exercises stateless full-transcript replays, and the stateful shape is reported as `not-applicable` (it belongs to WebSocket continuation, which is out of scope here);
- long-context, truncation and token-limit behaviour: responses are judged by shape, not by size;
- authentication failures and rate limiting against somebody else's endpoint;
- endpoints other than the Responses API: Chat Completions, embeddings and Realtime are out of scope.

Latency and duration are recorded in assertion evidence, but no assertion judges them: there is no
performance threshold anywhere, so a slow endpoint is not a finding. Cost is not measured either.

## What the test suite does not cover

The coverage gate in `npm run verify` (85/70/85/85, `vitest.config.ts`) is measured over
`src/**` **minus two entries**, and the exclusion is a claim, not a gap that was overlooked:

- `src/cli.ts` — the argument wiring and the exit handling. The suite drives the CLI
  end-to-end instead, in process, through `main(argv)` (`tests/pipeline.test.ts`), which is
  where the exit-code contract is actually pinned; the remaining lines are option plumbing
  that a unit test could only assert against itself.
- `src/codex-smoke/**` — needs a real `codex` binary and a real endpoint, so it belongs to the
  smoke rung, not to unit tests. Its argument building and its probe parsing are still
  exercised through stubs in `tests/codex-probe.test.ts` and `tests/redaction.test.ts`.

So "89.9% statements" is a statement about the modules it measures, and the two excluded
modules are covered by other means — never by the number. The rationale is recorded in
`DECISIONS.md` ("Coverage is scoped", `vitest.config.ts`).

## The samples are generated, and normalised

`examples/verdicts/**` is produced by `npm run examples` from the fake endpoint, and two
fields are normalised afterwards so regenerating is byte-identical: `generatedAt` and every
measured duration. Two of the five mock modes are archived — a healthy run and `fail-no-tools` —
because the other three cost ~130 kB of the published tarball for facts `examples/README.md`
already states; `npm run examples` prunes any directory an older revision left behind.
A sample therefore shows the *shape* of a report, not this machine's
timings; `examples/README.md` says so next to the command. CI regenerates them and fails on
any diff.

## Names are classified, never resolved

The URL policy reads the host **as written**. It does not resolve names, and that
leaves two things outside it:

- **DNS decides the real destination.** `https://gateway.example/v1/responses` is
  classified by the string `gateway.example`. If that name resolves to `127.0.0.1`
  or to a private address, every request still goes there: a split-horizon entry,
  an `/etc/hosts` line, or a rebinding attacker who answers public for the check
  and private for the request are all invisible to a classifier that never asks a
  resolver.
- **The redirect guard has the same limit.** Each hop is classified by name
  (`makeRedirectGuard`, `src/security/url-policy.ts`), which is the cheapest useful
  check — it stops `302 http://169.254.169.254/…` and every literal private
  address, and says nothing about a name that resolves inward.

Resolving names and pinning the address per request would turn a diagnostic into
an address scanner, and would still lose to an attacker who changes the answer
between the lookup and the connection. It is listed as an open hardening item in
`ROADMAP.md` rather than promised here.

## Operational limits

A run that exhausts its request budget exits `2` and the report covers a partial run; a verdict from
such a run is a lower bound (`src/cli.ts:346-351`, `src/verdict.ts:178-180`). The tool is read-only
against the endpoint: it sends protocol requests and never writes to the far side, and it does not
modify any gateway, its configuration or its routing. The bundled mock server is local and ephemeral.

## No telemetry, no account system, no web UI

The runtime dependencies are `commander` and `zod`; there is no analytics, no update check, no licence
call-home and no account. The `html` output format is a static file written by `--out <dir>`: there is
no web UI, no server component and nothing uploaded anywhere. The only outbound request is the one to
the endpoint the operator named, plus the loopback mock in mock mode.

## Known gaps in this checkout

Three things a reader should know before treating this repository as finished evidence.

**The Codex smoke path has been run once, against one gateway.** The wiring exists and a successful probe
plus a successful session sets `realCliTested` (`src/cli.ts:261-264`, `409-433`). On 2026-12-18 a real Codex
CLI (`0.179.0`, pinned from npm) was driven against a self-hosted gateway through this path: a text session
and a shell-command round trip both completed, `realCliTested` was set, and the run reached `CODEX-READY`
(`docs/cases/l2-self-hosted-gateway.md`). That run also found a defect in this tool — the smoke had been
handing the CLI an endpoint URL that already ended in `/responses`, which the CLI appends itself — now fixed
and pinned by `tests/codex-smoke.test.ts`. One run is not a track record: a second CLI version, a CLI without
the expected subcommand shape, and a gateway that speaks only one continuation style are all still untested.

**Real endpoints have been run once, and the result is not a pass.** Every archived sample under `examples/`
is still offline: produced against the bundled mock or the loopback test server used by the unit tests, so
none of them is evidence about a vendor. On 2026-12-18 the tool met its first real gateways and the README
tested-endpoints table records all three runs: a public streaming-only gateway answered the non-streaming
scenario with HTTP 400 `stream_required` and came back `NOT-READY`; a loopback proxy in front of a hosted model
came back `RESPONSES-COMPATIBLE` with one warning (`D-STATEFUL-CONTINUE`); and a self-hosted gateway reached
`CODEX-READY` with a real Codex CLI session and six warning-level checks. The redacted reports stay in the
maintainer's local `reports/` folder (ignored by git) and are not committed. No public gateway has passed yet,
and a green run — mock or live — says nothing about model quality.

**The counts in this file describe the bundled fixture.** "58 of 77 assertions passed, 4 warnings, 15 skipped"
is what the passing mock run produces. A live run has its own counts, because a real endpoint decides which
checks are even reachable.

Two documentation references that used to dangle now resolve: `docs/fixture-format.md` exists and is what the
`$schema` value in every fixture points at, and `DECISIONS.md` exists at the repository root, which is where
`CONTRIBUTING.md` sends a contributor changing the verdict ladder.
