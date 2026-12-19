# Case: a gateway that answers the first leg and refuses the streamed continuation

**Date:** 2026-12-18 (Part A observed) · 2026-12-19 (0.1.5 reproducer) · **Level:** L3 (one real endpoint,
host redacted; plus one local reproducer) · **Verdict:** `NOT-READY`

Two things are collected here, and they are different in kind. Part A is a redacted report from a real
third-party gateway. Part B is the failure shape that motivated the 0.1.5 critical promotion: it is
attributed to an operator's field report, and **no raw artifact for it is in hand** — what ships instead is
the local reproducer that pins the checker's behaviour, plus the command that captures the field artifact.
This page says which is which on purpose: a case page that presented a report as a recording would be the
same defect this tool exists to catch.

## Part A — a real gateway that never answered the basic request

| Component | Version | Note |
| --- | --- | --- |
| codex-compat | `0.1.0` | the tree at the time of the run |
| Model name | `gpt-6.1-sol` | as recorded in the report |
| Endpoint | `https://[REDACTED-HOST]/v1/responses` | remote HTTPS endpoint (host redacted in the report) |
| Mode | `live` | the key came from the environment and is not in the report |
| Requests spent | 5 / 8 | one per scenario; the continuation legs never ran |

```
codex-compat 0.1.0 · 2026-12-18T04:13:44.291Z
  VERDICT NOT-READY
    why   the endpoint did not return a usable Responses response to the basic request:
    why   A-HTTP-STATUS (non-stream HTTP 2xx) failed: HTTP 400 Bad Request
          [HTTP 400 Bad Request | content-type=application/json | 222 bytes in 1318ms]
    why   A-JSON-ENVELOPE (JSON envelope) failed: object="undefined" [top-level keys: error]
    why   A-OUTPUT-ITEM-TYPE (output item shape) failed: output[] is missing or empty [top-level keys: error]
    why   C-FUNCTION-CALL-ITEM (function_call item emitted) failed: no function_call item was emitted
```

| Scenario | What it sends | Result |
| --- | --- | --- |
| a `Non-streaming text` | a plain Responses call | **fail** — HTTP 400, top-level key `error` |
| b `Streaming text` | a streamed text turn | pass |
| c `Tool call` | a forced tool call | **fail** — no `function_call` item was emitted |
| d `Tool round trip` | the first leg of a tool round trip | pass, 1 request: the first leg failed, so the continuation legs were never sent |
| e `Error shapes` | a deliberately invalid request | pass |

The suggested fix the run attaches is `F-CHAT-COMPLETIONS-ONLY` (confidence: **verified**): the host
answers 400 with an `error` envelope because it speaks Chat Completions, not the Responses API. That is a
dialect mismatch, not a broken transport, and the report says so rather than blaming the network.

The raw report (all three formats) stayed with the operator outside this repository. Everything quoted
above is reproduced from it verbatim, with the host removed; the model name is kept because a case page
without the model is not reproducible.

## Part B — the streamed continuation that gets refused

The shape, as reported from the field:

| Leg | Request | Reported answer |
| --- | --- | --- |
| First leg | streamed turn that produces a tool call | 200 |
| Continuation | **streamed** `previous_response_id` + `function_call_output` (what Codex itself sends) | **400** |
| Continuation | stateless replay of the whole `input` array | 200 |

`0.1.4` came out `RESPONSES-COMPATIBLE` on that gateway: the refusal was recorded as an `unverified` skip
on a warning-level id, and the passing stateless replay satisfied `D-AT-LEAST-ONE-CONTINUATION`. The
verdict described the fixture's tolerance rather than what a tool-using session would hit. `0.1.5` closes
that: a continuation leg that was attempted with real ids and answered with a non-2xx status is graded as a
rejection of that style, `D-STATEFUL-CONTINUE` is critical, and a passing stateless leg no longer averages
it away.

The local reproducer ships as a mock failure mode, so the checker's own behaviour is reproducible without
an endpoint:

```bash
node dist/cli.js check --mock fail-streaming-continuation --format terminal
```

```
  VERDICT NOT-READY
    why   the endpoint answered, but the Responses dialect is not fully met:
    why   D-HTTP-STATUS (round-trip HTTP 2xx) failed: scenario-d/streaming-stateful was answered with HTTP 400
          Bad Request [HTTP 400 Bad Request | content-type=application/json; charset=utf-8 | 202 bytes in 1ms]
    why   D-STATEFUL-CONTINUE (streaming previous_response_id continuation) failed: the streaming continuation
          was refused: HTTP 400 Bad Request | content-type=application/json; charset=utf-8 | 202 bytes in 1ms
  a  Non-streaming text … pass        b  Streaming text … pass        c  Tool call … pass
  d  Tool round trip … fail (3 request(s))                             e  Error shapes … pass
```

The passing scenarios in that output are the point: the first leg and the stateless replay are untouched
by the mode, so the run demonstrates that a refusal on the streamed continuation alone is now enough to
end at `NOT-READY`.

To capture the field artifact for Part B on a real gateway:

```bash
node dist/cli.js check \
  --base-url https://<gateway>/v1 \
  --model <model> \
  --api-key-env CODEX_COMPAT_API_KEY \
  --format terminal,json,md,html \
  --out reports --out-base l3-streamed-continuation
```

Read the `d` scenario rows in that report: `d/streaming-stateful` carries `D-STATEFUL-CONTINUE` (accepted
at all) and `d/stateless` carries `D-STATELESS-CONTINUE` (graded independently). A `fail` on the former
with a `pass` on the latter is exactly the shape above, and the run ends at `NOT-READY`.

## What this case does not claim

- It does not claim the Part A host is broken for every client — only that it does not answer the
  Responses dialect this tool sends, on that date, with that model.
- It does not claim Part B was reproduced here: it is a report plus a local reproducer of the checker's
  behaviour, and the raw artifact is still outstanding.
- It does not upgrade a mock run into field evidence. The reproducer shows the checker and its fixture
  agree, which is a claim about this repository.
