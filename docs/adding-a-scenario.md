# Adding a scenario or a trace

A scenario is a question asked of an endpoint; a trace is one request and its expected shape. Adding
either means touching the fixture files, the scenario definitions and the assertion registry, and the
whole change is gated by the loader's integrity rules described below.

## Where things live

| Path | What it holds |
| --- | --- |
| `fixtures/scenario-<a-e>.json` | the hand-crafted traces of one scenario |
| `fixtures/manifest.json` | the declared file list |
| `scripts/make-fixtures.mjs` | the generator that writes those files |
| `src/fixtures.ts` | loader and integrity rules |
| `src/scenarios.ts` | scenario definitions, live trace selection, assertions |
| `src/validators/registry.ts` | every assertion id, level, expectation and fix id |
| `tests/` | the tests that pin the behaviour |

The fixture files are generated: `fixtures/README.txt` says the transcripts are produced by
`scripts/make-fixtures.mjs` so they stay byte-exact, including a deliberate UTF-8 split across chunk
boundaries, and that the way to change them is to edit the generator and run
`node scripts/make-fixtures.mjs`. Hand-editing a fixture is possible, but the next generator run
overwrites it.

## The fixture file shape

Top level (`FixtureFile` in `src/types.ts:135-144`):

| Key | Type | Meaning |
| --- | --- | --- |
| `$schema` | string | informational pointer; the loader never fetches or validates it |
| `fixture-version` | number | must equal `FIXTURE_SCHEMA_VERSION` (currently 1, `src/constants.ts:11`) |
| `scenario` | `"a".."e"` | must equal the scenario of the file name it is loaded as |
| `fixture-name` | string | human label |
| `hand-crafted` | `true` | must be exactly `true` |
| `recorded` | `false` | must be exactly `false` |
| `note` | string | at least 20 characters |
| `traces` | array | non-empty; trace names must be unique within the file |

One trace (`FixtureScenario` in `src/types.ts:117-133`):

| Key | Required | Meaning |
| --- | --- | --- |
| `name` | yes | unique within the file; this is how `liveTraces` selects it |
| `description` | yes | one line used by the trace listing |
| `stream` | yes | boolean; drives both the `Accept` header and the SSE parse path |
| `request-body` | yes | the JSON body to send; `model` is replaced with the CLI's model at send time |
| `request-headers` | no | extra headers; never put `authorization` here, see the secret scan below |
| `response-body` | for non-streaming | the JSON envelope the endpoint should return |
| `sse-body` | for streaming | the raw SSE transcript, non-empty |
| `sse-frame-delay-ms` | no | delay between frames on the mock server |
| `expect-status` | no | expected status for the happy path; lets a non-streaming trace omit `response-body` |
| `modelled-after` | no | documentation only: which documented shape this trace mirrors |

Validation (`validateFixture` / `validateTrace`, `src/fixtures.ts:122-155`) rejects: a non-object top
level, a wrong `fixture-version`, a `scenario` that does not match the file, an empty `traces` array, a
duplicate trace name, a missing `name`/`description`, a non-boolean `stream`, a non-object
`request-body`, a streaming trace without a non-empty `sse-body`, and a non-streaming trace with
neither `response-body` nor `expect-status`. A mismatch on `fixture-version` is refused rather than
interpreted, "because a stale transcript produces a confidently wrong verdict"
(`src/fixtures.ts:11-14`).

## A complete minimal fixture

This is a full, valid file: scenario `a`, one additional non-streaming trace. Real usage appends the
trace to the existing `traces[]` of `fixtures/scenario-a.json` rather than replacing the file, because
the live traces named in `SCENARIO_DEFINITIONS` must keep existing.

```json
{
  "$schema": "https://raw.githubusercontent.com/OWNER/codex-compat/main/docs/fixture-format.md",
  "fixture-version": 1,
  "scenario": "a",
  "fixture-name": "non-streaming text",
  "hand-crafted": true,
  "recorded": false,
  "note": "Hand-crafted equivalent of a non-streaming Responses request. NOT recorded. No API key, hostname or account id appears in this file.",
  "traces": [
    {
      "name": "a3-non-stream-two-items",
      "description": "Non-streaming call returning two assistant message items.",
      "stream": false,
      "request-body": {
        "model": "gpt-5-codex",
        "input": [{ "role": "user", "content": "Reply twice." }],
        "stream": false,
        "max_output_tokens": 64
      },
      "response-body": {
        "id": "resp_fixture_0002",
        "object": "response",
        "created_at": 1700000002,
        "status": "completed",
        "model": "gpt-5-codex",
        "output": [
          {
            "id": "msg_fixture_0002",
            "type": "message",
            "status": "completed",
            "role": "assistant",
            "content": [{ "type": "output_text", "text": "First reply.", "annotations": [] }]
          }
        ],
        "output_text": "First reply.",
        "usage": { "input_tokens": 11, "output_tokens": 4, "total_tokens": 15 }
      },
      "expect-status": 200,
      "modelled-after": "documented non-streaming Responses shape"
    }
  ]
}
```

The `$schema` value points at `docs/fixture-format.md`, which does not exist in this checkout; the
loader never reads the field, so this is a dangling documentation reference rather than a functional
dependency.

## The integrity rules the loader enforces

`FixtureStore.integrityReport()` (`src/fixtures.ts:92-119`) returns a list of human-readable problems,
which the CLI prints as warnings (`src/cli.ts:177`, `186-189`) and which the test suite asserts to be
empty (`tests/pipeline.test.ts:298`). Per fixture file:

- `hand-crafted` must be `true`; `recorded` must be `false`. A fixture may never claim to be a
  recording of a real session.
- `note` must be present and at least 20 characters long.
- Every trace is serialised and scanned for credential-shaped text: the pattern
  `/sk-|Bearer |api[-_]key|authorization/i` must not match under any trace. This is why a fixture must
  not carry an `authorization` header, a `Bearer` value or an `api_key` field; the real
  `Authorization` header is added by the runner from the environment, not by the fixture.

Per directory, in both directions:

- every file listed in `manifest.json` must exist on disk;
- every `scenario-*.json` on disk must be declared in the manifest;
- a missing or unparseable `manifest.json` is itself an issue.

Add a file and you must add it to `fixtures/manifest.json`, in the same change.

## Making a trace live

Replaying a trace costs one request, so a trace is only sent when the scenario names it in
`SCENARIO_DEFINITIONS[].liveTraces` (`src/scenarios.ts:90-121`). Traces that are not named are
"extended" shapes: they are not replayed live because a healthy endpoint cannot be asked to produce
them, and they are used by the unit tests and by the mock fail modes instead.

`selectLiveTraces` (`src/scenarios.ts:126-143`) returns either the named traces or a failure whose
reason names exactly which traces are missing. When a selection fails, the scenario is reported as
skipped with that reason, and the verdict then describes a lower bound rather than complete coverage.

Two details that decide how a trace behaves on the wire:

- `requestBodyFor` always overwrites `request-body.model` with the CLI's `--model`, so a fixture cannot
  pin one, and it merges a `metadata.trace` routing hint only in mock mode (`src/scenarios.ts`).
- `headersFor` sends `content-type: application/json`, an `accept` header derived from `stream`, a
  `codex-compat` user agent, then the fixture's `request-headers`, and finally
  `authorization: Bearer <key>` when a key was resolved from the environment.

## Registering an assertion

Every assertion id must exist in `CHECK_REGISTRY` before a scenario can emit it. Minimal entry, added
to the `CheckId` union and to `CHECK_REGISTRY` in `src/validators/registry.ts`:

```ts
// in the CheckId union
  | 'A-ANSWER-NO-REPLACEMENT-CHARS'

// in CHECK_REGISTRY
  'A-ANSWER-NO-REPLACEMENT-CHARS': {
    id: 'A-ANSWER-NO-REPLACEMENT-CHARS',
    name: 'answer has no replacement chars',
    level: 'warning',
    statement: 'The assistant text contains no U+FFFD replacement characters.',
    expected: 'zero replacement characters in output_text',
    fixId: 'F-ITEM-TYPES-REWRITTEN',
  },
```

Then use it from the scenario through the collector:

```ts
collector.expect(
  'A-ANSWER-NO-REPLACEMENT-CHARS',
  replacementCount === 0,
  `${replacementCount} replacement character(s)`,
  `${replacementCount} replacement character(s) appeared in the answer`,
  'output_text',
);
```

`AssertionCollector.resolve` throws `unknown assertion id "<id>" used by scenario "<scenario>"` for an
id that is not declared, so a typo fails immediately rather than producing an unattributed result
(`src/validators/assert.ts:13-17`). Note the two directions of drift:

- **Unknown id** (used but not declared): throws at the collector, and the CLI additionally prints
  `internal: assertion id(s) emitted outside the registry: ...` after the run
  (`src/cli.ts:273-276`).
- **Unused id** (declared but never used): `checkRegistryIntegrity(usedIds)` reports it
  (`src/validators/assert.ts:91-98`). `CONTRIBUTING.md:125-127` describes this as failing the test
  suite, but in this build no test calls `checkRegistryIntegrity`; the only integrity assertion in
  `tests/` is the fixture one above. Treat the unused-id direction as reported-but-not-yet-gated and do
  not rely on it to catch a mistake.

Choose the level deliberately: a failing `critical` assertion ends the run at `NOT-READY`, a failing
`warning` assertion is reported and does not move the verdict (`CONTRIBUTING.md:121-124`). Mark
negative-path assertions with `negative: true`, as `C-MISSING-CALL-ID` does, so that "the defect was
detected" reads as a pass.

## Checklist

1. Edit `scripts/make-fixtures.mjs` (or the fixture file) and regenerate; declare any new file in
   `fixtures/manifest.json`.
2. Confirm `integrityReport()` is empty: notes of 20 characters or more, no credential-shaped text.
3. Name the trace in `SCENARIO_DEFINITIONS[].liveTraces` if it should be replayed, and re-check the
   request budget — the default ceiling is 8 requests, and a scenario that spends four leaves little
   room for the other four.
4. Declare every new assertion in `src/validators/registry.ts`, then use it from the scenario.
5. Add the test that pins the new behaviour; shapes only a broken server produces belong in the mock
   fail modes and the unit tests, "never by asking somebody's healthy gateway to misbehave"
   (`CONTRIBUTING.md:128-133`).
6. Run `npm run verify` (typecheck, lint, tests, build) and `npx --no-install tsx src/cli.ts check
   --dry-run --mock pass` to see the planned request count before spending anything.
