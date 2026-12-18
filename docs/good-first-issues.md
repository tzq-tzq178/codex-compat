# Good first issues

Five ready-to-file issue drafts. Each one is small, checkable from the
repository alone, and does not require access to a real gateway or an API key.

Every draft was checked against the code as it stands at v0.1.0. Where an idea
did not hold up against the code, the draft was rewritten rather than filed as
stated; the notes say which ones and why.

To file one, copy the title into a new issue, add the suggested label, and paste
the body. Fixtures and docs referenced below exist at these paths:
`scripts/make-fixtures.mjs`, `fixtures/scenario-c.json`, `fixtures/manifest.json`,
`src/fixes.ts`, `src/validators/registry.ts`, `src/sse.ts`, `src/report/terminal.ts`,
`src/security/url-policy.ts`, `tests/sse.test.ts`, `tests/pipeline.test.ts`,
`tests/security.test.ts`, `tests/validators.test.ts`.

---

## 1. Add a fix recommendation for a validated-text run reported by a relay

**Label:** `good first issue`
**Difficulty:** small (one data entry plus one test, no behaviour change)

**Body**

`src/fixes.ts` explains that `unverified` means "possible, not confirmed", but
all 18 entries currently use `verified` or `likely`, so the third confidence
level is never exercised by the report formats. Add one entry that covers a
symptom this project can only describe, not reproduce: a relay or catch-all
layer in front of the gateway answers the Responses request with a Chat
Completions body, so both requests "succeed" while no Responses semantics exist.
Mark it `confidence: 'unverified'`, point `triggeredBy` at assertions that
actually exist, and restrict `appliesTo` to stacks that plausibly sit behind
such a relay (`LiteLLM`, `new-api`, `self-hosted gateway`,
`any Responses-compatible server`).

**Files:** `src/fixes.ts` (append one object to the `FIXES` array, which closes at
line 226), `tests/validators.test.ts` (one new `it` block).

**Acceptance:** the new id resolves through `FIXES_BY_ID` and appears in
`allFixes()`; every id in `triggeredBy` is a key of `CHECK_REGISTRY`
(`src/validators/registry.ts:89`) and every `appliesTo` value is in the
`AppliesTo` union in `src/types.ts`; the new test asserts those two
cross-references for the new entry only, plus its `confidence`; `npm test`
passes. A run whose matching assertion fails must list the new fix, which can be
checked with `npm run demo:fail`.

**Not done if:** an existing entry is edited instead; `triggeredBy` names an
assertion that does not exist; the entry names a vendor as defective; the entry
claims a cause it was never reproduced for; the test only asserts that the array
grew.

---

## 2. Add an SSE negative test for a frame with event lines but no data line

**Label:** `good first issue`
**Difficulty:** small (one test file, no source change)

**Body**

`tests/sse.test.ts` covers non-JSON data, a `data:` line with no event field, a
retry hint, unknown fields, a truncated trailing frame and a split multi-byte
character (`tests/sse.test.ts:81`, `:90`, `:97`, `:64`, `:102`). What is still
untested is the shape a broken gateway emits most often: a well-formed frame
with an `event:` line and a comment, but no `data:` line at all. Pin the current
behaviour with a test rather than changing the parser: the frame must not be
turned into a decoded event, the parse-issue list must name it, and any frames
that follow must still decode normally.

**Files:** `tests/sse.test.ts` (one new `it` block, inside the existing
`describe`), `src/sse.ts` only if the test proves the parser is wrong — if it
does, say so in the pull request instead of quietly editing the assertion.

**Acceptance:** the new test drives the parser with a literal SSE string, then
asserts the decoded event list and the exact parse-issue for the data-less
frame; it also asserts that a valid frame after the broken one still decodes;
`npm test` passes; the asserted behaviour matches what `src/sse.ts` does today
or the pull request explains the difference between the old and new behaviour.

**Not done if:** the test only asserts that no exception was thrown; the test
constructs frames through a helper that already normalises the input, so the
data-less frame never reaches the parser; `src/sse.ts` is changed to make an
invented assertion pass without saying why.

---

## 3. Add a multi-tool-call fixture trace whose bytes are split mid-character

**Label:** `good first issue`
**Difficulty:** small to medium (generator plus a targeted test)

**Body**

`fixtures/scenario-c.json` already carries a single forced tool call and two
parallel tool calls (`c1-single-tool-call`, `c2-parallel-tool-calls`), and
scenario (b) already contains the byte-split-inside-a-CJK-character property
(`sse-frame-delay-ms`, plus the `__fixture_split` marker that
`splitPointsFor` in `src/mock/transforms.ts:74` consumes). No trace combines
them, so nothing proves an implementation accumulates parallel tool-call
arguments correctly when a frame boundary lands inside a multi-byte character.
Add one trace to scenario (c) that does both: arguments split across deltas for
two calls, with the cut placed inside the CJK argument value.

**Files:** `scripts/make-fixtures.mjs` (the generator owns `fixtures/*.json`;
add the trace there, using the existing `frame`, `functionCallItem` and
`__fixture_split` helpers), then regenerate `fixtures/scenario-c.json`
(`node scripts/make-fixtures.mjs`). `fixtures/manifest.json` needs a change only
if file names change; it currently lists the five `scenario-*.json` files.

**Acceptance:** the regenerated `fixtures/scenario-c.json` carries the new trace
with `hand-crafted: true`, `recorded: false`, a description, and both
`call_id` values present; a new test loads scenario (c) through
`FixtureStore.create().load('c')`, finds the new trace, and asserts that
`configFromTrace(trace).splits` is non-empty while the arguments still parse
into two complete calls; `npm test` passes, including the existing fixture
integrity tests at `tests/pipeline.test.ts:286`.

**Not done if:** only `fixtures/scenario-c.json` is hand-edited and the
generator is left stale; the trace reuses an existing name; the split is placed
in ASCII text (that would duplicate scenario (b) without testing anything new);
the test asserts only that the trace count increased.

---

## 4. Snapshot the terminal report's assertion line for an assertion level

**Label:** `good first issue`
**Difficulty:** small (one test, one committed snapshot file)

**Body**

The terminal report builds each assertion line out of a status glyph, the
assertion id padded to 30 columns, the status word and the assertion level
(`src/report/terminal.ts:135`). Today that shape is only checked indirectly: the
tests assert that colour codes are present or absent and that a phrase appears
(`tests/pipeline.test.ts:159`, `:164`), and the repository contains no snapshot
file at all. Add one snapshot test that renders a fixed envelope with
`renderTerminal(envelope, { color: false })` and freezes the assertion lines for
a `critical` failure and a `warning`, so a future column or wording change
cannot slip through unnoticed.

**Files:** `tests/pipeline.test.ts` (one new `it` block; the report renderers are
already imported there at line 10), plus the generated snapshot under
`tests/__snapshots__/`.

**Acceptance:** the test calls the exported `renderTerminal`
(`src/report/index.ts:15`) with `color: false` on a hand-built envelope, not on a
live run, so the snapshot cannot drift with timing or request counts; the
snapshot contains the id, the padded column, the status word and the level; the
committed snapshot is added to the repository; `npm test` passes twice in a row
(a second run must not rewrite the snapshot).

**Not done if:** the snapshot is produced with colour enabled (escape codes make
the diff unreadable); the snapshot is regenerated on every run because the
envelope contains a timestamp, a port number or a duration; the test snapshot
captures the whole report and thereby freezes unrelated sections.

---

## 5. Make the endpoint-class label test check the labels it claims to check

**Label:** `good first issue`
**Difficulty:** small (one test block; no source change)

**Body**

`endpointTypeLabel` in `src/security/url-policy.ts:163` returns a fixed string
for each of the four values of the `UrlClass` union, and the report shows that
string instead of the hostname. The existing test only checks for a substring of
each label (`tests/security.test.ts`, the `labels the endpoint class for the
report` case, around line 235), so a rewrite that keeps the word "loopback" but
loses the rest of the sentence passes. Replace that case with:
the four exact strings, one per class; a check that the four labels are pairwise
distinct; and a check that `endpointTypeLabel` is total over the union, so a
fifth class cannot be added without a label. `docs/security.md` already describes
the four classes and the two confirmation flags, so no new document is needed —
reference it from the test comment if that helps.

**Files:** `tests/security.test.ts` (rewrite the existing label case; the helper
is already imported there at line 24).

**Acceptance:** the test asserts equality against the exact returned strings for
all four classes; it asserts that no two labels are equal; it drives the union
exhaustively (a `Record<UrlClass, string>` of expected labels, or the equivalent)
so a new class fails to compile rather than silently skipping the test;
`npm test` passes; no file under `src/` changes.

**Not done if:** only a substring assertion is added next to the existing
substring assertions; the expected labels are copied from the test's own output
without being read from the source; the test is made to pass by editing
`endpointTypeLabel`; `docs/security.md` is rewritten instead (it already covers
these classes, and this issue is about the test).

