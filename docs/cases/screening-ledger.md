# Case: the screening ledger behind "approximately 35 providers, two positives"

**Date:** 2026-12-19 (the runs quoted below) · **Kind:** screening archive, not a verdict · **State:** redacted.

This file exists because [README.md](../../README.md) and [README.zh-CN.md](../../README.zh-CN.md) publish a
number — "approximately 35 providers, two positive cases" — and a number without a ledger is a claim, not
evidence. It records the part of that self-selected sample which can still be checked, and it states plainly
which part cannot.

## 1. What the number is, and what it is not

- **"Approximately 35 providers" is a self-reported count, and no ledger for it survives.** It is how many
  providers the maintainer registered with and probed while the tool settled. There is no per-provider record
  for the whole count, so the number cannot be audited and must not be read as a test result. Read it as "how
  many we signed up for".
- **Ten entries do have a record.** They are the numbered rows below (S01–S10). They are the auditable part,
  and only two of them carry a raw report inside this repository.
- **Two positives are checkable in-tree.** `gui/d03/samples/real-callbox.report.json` (S01) and
  `gui/d03/samples/real-apiyi.report.json` (S03), both `RESPONSES-COMPATIBLE`, `mode: live`, endpoints
  emptied. Those two *are* the two positive cases the README counts.
- **Nothing here is a market statement.** The sample was self-selected, the two positives are one dialect on
  the wire, and no provider outside the ledger was screened to a verdict.

Screened host names are withheld except where the repository already publishes them (the two report
filenames above name their provider; the remaining rows are numbered only). No keys, no host strings and no
raw response bodies appear in this file.

## 2. The ledger

| Id | Entry | Run date (UTC) | codex-compat | Outcome | Verdict | Evidence | Report in this repository | Report SHA-256 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S01 | Callbox (named by its report filename) | 2026-12-19T18:00:12Z | `0.1.6` | completed, 7/8 requests, 0 timeouts | `RESPONSES-COMPATIBLE` | raw report, 67 rows: 46 pass / 6 warn / 1 warning-level fail / 14 skip; five of five scenarios; `cliSmoke: null` | [gui/d03/samples/real-callbox.report.json](../../gui/d03/samples/real-callbox.report.json) | `7686d20c2674a675d4354ae3e12b2d68e2ecc1d0553ed782f204f5a722b1c519` |
| S02 | earlier run of the same provider as S03 | before 2026-12-19 | — | completed | historical record only; no verdict is quoted for it here | no raw JSON retained | — | — |
| S03 | API易 (named by its report filename) | 2026-12-19T19:10:42Z | `0.1.6` | completed, 7/8 requests, 0 timeouts | `RESPONSES-COMPATIBLE` | raw report, 67 rows: 49 pass / 4 warn / 0 fail / 14 skip; five of five scenarios; `cliSmoke: null` | [gui/d03/samples/real-apiyi.report.json](../../gui/d03/samples/real-apiyi.report.json) | `5b7dff0d451e7c4dbd5c5e468a2d76ef81b8f11c156e58e039197ad3774b3224` |
| S04–S10 | seven further entries, names withheld | 2026-12-19 | `0.1.6` | not retained | **unverified** | no raw evidence; the earlier `NOT-READY` claim for these rows was never substantiated | — | — |

The report hashes are the files in this tree, so `sha256sum gui/d03/samples/real-callbox.report.json` and its
API易 counterpart re-check the two positive rows without asking anyone.

## 3. What the two positives are not

- **Not `CODEX-READY`.** Both reports carry `cliSmoke: null`: no Codex CLI session was driven against these
  two providers. The ladder's top rung is a *different* piece of evidence — the self-hosted gateway case in
  [l2-self-hosted-gateway.md](l2-self-hosted-gateway.md) — and the two must not be merged into one claim.
- **Not a task-capability result.** The protocol suite judges the wire format; it never runs a tool and never
  scores answer quality, latency or cost.
- **Not protocol negatives, the other way round.** The seven `evidence-incomplete` rows in S04–S10 have no raw
  report. An earlier note claimed `NOT-READY` for them; without a report that claim is unproven, so those rows
  are counted as "screened, not established" — neither positive nor negative. See
  [limitations.md](../limitations.md) for how the tool words an unproven result.

## 4. Reproducing this file

- S01/S03: read the two JSON files above and compare their `sha256sum`, `tool.version`, `generatedAt`,
  `verdict.level`, `mode`, `scope`, `counters` fields against this table.
- The ±35 count: **cannot be reproduced** — that is the point of §1, and the two READMEs now say so in the
  same words this file does.
