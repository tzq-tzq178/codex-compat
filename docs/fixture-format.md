# Fixture format

The fixtures are the wire transcripts the checker replays. Every one of them is hand-crafted from the
documented Responses API shape, and the loader refuses to accept a fixture that claims otherwise — that
is the anti-fabrication guard at the data layer, not a matter of etiquette. For the workflow of adding
one, see [`docs/adding-a-scenario.md`](adding-a-scenario.md); for what the scenarios assert once the
transcript is replayed, see [`docs/assertion-policy.md`](assertion-policy.md).

`fixtures/manifest.json` declares the files, and each file declares its own scenario:

```json
{
  "$schema": "https://raw.githubusercontent.com/tzq-tzq178/codex-compat/main/docs/fixture-format.md",
  "fixture-version": 1,
  "scenario": "d",
  "fixture-name": "tool round trip",
  "hand-crafted": true,
  "recorded": false,
  "note": "Hand-crafted round-trip transcripts …",
  "traces": [ { "name": "d0-first-leg-tool-call", "…": "…" } ]
}
```

## Top level

| Key | Type | Required | Rule |
| --- | --- | --- | --- |
| `$schema` | string | yes | Points at this file. The loader never reads it, so it is documentation, not validation (`src/fixtures.ts:123-127`). |
| `fixture-version` | number | yes | Must equal `FIXTURE_SCHEMA_VERSION` (`src/constants.ts`); anything else is a `FixtureError` (`src/fixtures.ts:125-128`). |
| `scenario` | string | yes | One of `a`–`e`. It must match the id the scenario definition asks for, and the file name must be `scenario-<id>.json`. |
| `fixture-name` | string | yes | Human label, printed in the report. |
| `hand-crafted` | boolean | yes | Must be `true` (`src/fixtures.ts:95`). A fixture recorded from a live session is rejected. |
| `recorded` | boolean | yes | Must be `false` (`src/fixtures.ts:96`). |
| `note` | string | yes | At least 20 characters (`src/fixtures.ts:97`); say where the shape came from and what it is modelling. |
| `traces` | array | yes | At least one trace. The order is the order they are replayed in. |

Unknown keys are ignored by the loader rather than rejected, so a stray field will not fail a build —
keep the file to the fields below instead of relying on that.

## Trace level

| Key | Type | Required | Rule |
| --- | --- | --- | --- |
| `name` | string | yes | Non-empty and unique within the file; it appears in evidence lines (`src/fixtures.ts:194`). |
| `description` | string | yes | Non-empty (`src/fixtures.ts:195`). |
| `stream` | boolean | yes | Selects the body shape (`src/fixtures.ts:196`). |
| `request-body` | object | yes | The JSON body sent to the endpoint, verbatim (`src/fixtures.ts:197-198`). |
| `sse-body` | string | when `stream` | A non-empty SSE transcript (`src/fixtures.ts:201`). It is *not* re-framed by the loader: chunk boundaries in the replay come from `sse-frame-delay-ms`, not from how the string happens to be split. |
| `response-body` | string | when not `stream` | A non-empty JSON body. |
| `expect-status` | number | when not `stream` (or either shape) | The status the endpoint is expected to answer with; a mismatch is evidence for `A-HTTP-STATUS` / `E-*` rather than a crash (`src/fixtures.ts:202`). |
| `sse-frame-delay-ms` | number | no | Delay between frames in the mock server, defaulting to no delay; used to exercise reordering and buffering shapes. |
| `modelled-after` | string | no | What documented behaviour the trace imitates. It is free text, but a fixture that cannot name its source has probably invented one. |

## What the loader checks beyond the fields

- **Both directions of the manifest.** Every file named in `manifest.json` must exist, and every
  `scenario-*.json` on disk must be declared (`src/fixtures.ts:111-113`). An undeclared fixture is a
  `FixtureError`, not a silent extra.
- **Credential-shaped text.** Every trace is scanned, and a fixture that looks like it carries a token,
  key or authorization header is reported (`src/fixtures.ts:99-100`). Fixtures are public; a real
  credential in one is a leak, not a richer test.
- **Strict tool schemas.** A tool declared `strict: true` must require every property it declares and
  must not require one it does not declare; the check runs while the fixture loads
  (`src/fixtures.ts:152-191`, pinned by `tests/fixture-strict.test.ts`). Upstreams enforce the same rule,
  so a fixture that breaks it makes a *supported* gateway look unsupported: the tool is rejected with
  `invalid_function_parameters`, the turn ends in `response.failed`, and the report blames the endpoint
  for the fixture's mistake. That is why the rule is a load-time refusal rather than a warning — the
  bundled `get_weather` tool shipped with `required: ["city"]` against two declared properties until
  `0.1.6` and cost exactly that failure on a real gateway.
- **A missing file is loud.** `FixtureStore.resolveDir` looks in `./fixtures`, `../fixtures`,
  `../../fixtures` and `<cwd>/fixtures` (`src/fixtures.ts:40`) so the built CLI finds them next to
  itself; if none of them answers, loading the scenario throws instead of replaying an empty transcript.
- **Problems are warnings, not silence.** `FixtureStore.integrityReport()` (`src/fixtures.ts:92-119`)
  returns human-readable problems that the CLI prints, and the test suite asserts the bundled set is
  clean.

## Changing the format

A change that alters what an existing fixture *means* is a schema change: bump
`FIXTURE_SCHEMA_VERSION` (`src/constants.ts`), update the version in every file, update this page, and
record the reasoning in [`DECISIONS.md`](../DECISIONS.md). The report's own schema version is
independent — see [`docs/how-it-works.md`](how-it-works.md).
