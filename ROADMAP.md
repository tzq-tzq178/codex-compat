# Roadmap

This is a plan, not a promise. Every item below is a proposal: it may change,
slip, or be dropped. Nothing here is committed for a date.

A note on what v1.0 is. The tool speaks the Responses API wire format over HTTP.
It does not drive the Codex CLI, so it cannot, on its own, prove that a CLI
session completes. The four-rung ladder exists precisely to keep that honest:
two rungs are reachable from protocol evidence, the upper two are not. Anything
below that would weaken that split is listed as out of scope rather than
scheduled.

## v1.0 (current)

Shipped in this repository.

- Four-level verdict ladder (NOT-READY, RESPONSES-COMPATIBLE, CODEX-SMOKE-TESTED,
  CODEX-READY) computed from assertion results only, with a reported protocol
  ceiling that no amount of wire-format evidence can raise.
- Five replay scenarios (a to e) driven from hand-crafted fixtures: basic
  non-streaming request, streaming with a byte-level split inside a CJK
  character, forced and parallel tool calls, stateful continuations, and error
  envelopes.
- A built-in mock endpoint with one passing mode and four failing modes, so the
  checker can be exercised without a gateway.
- The SSE parser with UTF-8 safety across chunk boundaries, an assertion
  registry (54 checks) with a self-consistency gate, a fix recommendation
  library with per-entry confidence, four report formats (terminal, Markdown,
  JSON, self-contained HTML), a redaction layer, and URL, redirect, timeout,
  request and response-size limits.
- The commander CLI with three exit codes: 0 for a run at or above the requested
  level, 1 for a run below it, 2 for a run that could not establish anything.

## v1.0.x

Proposals, in the order they would probably land.

- Complete the real Codex CLI smoke test, if it could not be completed in this
  environment. The code path exists (`codex-compat codex-smoke`, and
  `check --codex-smoke`), but no smoke record against a real endpoint is in the
  repository yet, so CODEX-SMOKE-TESTED and CODEX-READY remain unclaimed.
- Add the first real-endpoint evidence once the maintainer supplies a key: one
  redacted report from a real gateway, committed under `examples/` next to the
  existing mock and fail-mode examples. Until that exists, every positive verdict
  in this repository is evidence about the fixtures, not about a gateway.
- Fill in the document the code and the fixtures still point at but that does not
  exist yet: `docs/fixture-format.md`, referenced from the `$schema` line of
  every file in `fixtures/` and from the fixture generator
  (`scripts/make-fixtures.mjs`). The other documents the source refers to
  (`docs/how-it-works.md`, `docs/assertion-policy.md`, `docs/security.md`) now
  exist.
- Add the repository's first snapshot test for the terminal report, so the
  assertion line shape is frozen rather than only checked for substrings.
- File the five drafts in `docs/good-first-issues.md` as real issues.

## v1.1

Proposals. Nothing here is started.

- Profile support for other CLI agents: a profile selects the transcript shapes
  and the smoke command for Claude Code or the Gemini CLI, reusing the same
  scenario, assertion and report machinery. This is the largest item on this
  page; expect it to be split into more than one release.
- A `Tested endpoints` table in the README, fed by anonymized volunteer reports
  (the report template under `.github/ISSUE_TEMPLATE/`). Entries would carry the
  gateway class, the verdict level, the tool version and the date, and would
  state that the level was measured on a date rather than asserted forever.
- More gateway-specific fix entries, especially for symptoms that a relay in
  front of a gateway produces, each carrying the confidence it actually earned.
- Extend the report schema in a backwards-compatible way if the volunteer
  reports show fields that are missing for comparison across gateways.
- Resolve-and-pin for the URL policy. The guard classifies hostnames as written
  (`docs/limitations.md`, "Names are classified, never resolved"), so a name that
  resolves inward is still followed. Pinning the resolved address per request
  would close that, and the honest version of the item has to carry the cost: a
  lookup per hop, a diagnostic that behaves like a resolver, and a rebinding
  attacker who can still change the answer between the lookup and the socket.
- Snapshot test for the terminal report. The width fix in `src/report/terminal.ts`
  is guarded by `tests/demo.test.ts`, but a full golden transcript would make the
  layout itself reviewable in a diff — the reason the report is 110 columns wide.

## Later, or explicitly out of scope

These are not scheduled. Several of them are listed here to say no.

- No web platform. A hosted checker that stores endpoints or keys is a different
  product with a different threat model. Proposal: not now.
- No account system, sign-in, or stored credentials of any kind. Proposal: not
  ever in this repository.
- No telemetry, no phone-home, no automatic upload of reports. Proposal: not
  ever in this repository.
- No automatic gateway fixing. The tool recommends; it does not reconfigure
  someone else's deployment. Proposal: not now.
- No claiming CODEX-READY without a reproducible CLI smoke record. This is not a
  schedule item; it is a constraint on every future release.
