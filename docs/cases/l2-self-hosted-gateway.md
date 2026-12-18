# Case: a self-hosted gateway that reaches `CODEX-READY`

**Date:** 2026-12-18 · **Level:** L2 (self-hosted gateway, operator's own key, loopback only) · **Verdict:**
`CODEX-READY`, five of five scenarios passed, six warning-level checks listed below.

This is the first run where the top rung of the ladder is real rather than implemented: a gateway the maintainer
started locally, a real Codex CLI session driven against it (text **and** a tool round trip), and a defect in
this tool that only a driven session could expose.

Nothing here names the hosted model provider. The gateway is a self-hosted proxy the maintainer started; the
model behind it was reached through a loopback proxy with an operator-supplied key. A loopback endpoint is not
a public gateway, which is why this row is listed under its own class and not as a vendor claim.

## What ran

| Component | Version | Note |
| --- | --- | --- |
| codex-compat | `0.1.2` (the tree committed as `c878d44`) | this repository's tree at the time |
| Gateway | LiteLLM proxy `1.114.0` | started on `127.0.0.1:4123`, `master_key` from the environment |
| Gateway extra | `a2a-sdk` `1.4.1` | **required**: `litellm[proxy]` alone crashes on start, see below |
| Codex CLI | `codex-cli 0.179.0` | pinned; installed from npm into a scratch prefix |
| Python | 3.12.14 | runs the gateway venv |
| Model alias | a single local `model_name` | the provider behind it is deliberately unnamed |

**The `[proxy]` extra is not enough.** LiteLLM 1.114.0's first start died with
`TypeError: NoneType takes no arguments` at `litellm/a2a_protocol/card_resolver.py:229`
(`class LiteLLMA2ACardResolver(_SdkCardResolver)`), because `pip install "litellm[proxy]"` does not pull the
optional `a2a` SDK. Installing `a2a-sdk` fixed it. Anything that installs the proxy from the documented extra
alone will hit the same wall.

## The endpoint run

```bash
# The key is read from the environment; it never appears in argv and never in a report.
export CODEX_COMPAT_API_KEY=…        # the gateway's master key
node dist/cli.js check \
  --base-url http://127.0.0.1:4123/v1 \
  --model "$LOCAL_MODEL_ALIAS" \
  --api-key-env CODEX_COMPAT_API_KEY \
  --codex-smoke \
  --timeout 60000 \
  --format terminal,json,md,html \
  --out reports --out-base l2-self-hosted-gateway
```

```
codex-compat 0.1.1 · 2026-12-18T12:29:14.792Z
  model     codex-golden
  VERDICT CODEX-READY
    why   every scenario completed and no critical check failed
    why   a real Codex CLI session was driven against this endpoint and completed
    why   6 warning(s) were raised and are listed below; none of them decide the verdict
  requests 7/8 · timeouts 0 · skipped scenarios 0
```

The capture above was taken on the fixed tree **before** the version bump, which is why its header still prints
`0.1.1`; the code it exercised is what `c878d44` commits as `0.1.2`.

| Scenario | What it sends | Result |
| --- | --- | --- |
| a — non-streaming text | `stream: false` | PASS |
| b — streaming text | SSE, full event order | PASS (3 warnings) |
| c — tool call | function-call item in the response | PASS (1 warning) |
| d — tool round trip | stateless replay **and** `previous_response_id` | PASS (1 warning, 1 failed warning) |
| e — error shapes | a malformed request, judged for shape | PASS |

The six warning-level checks, verbatim from the JSON report:

| Id | Status | Actual |
| --- | --- | --- |
| `B-DONE-SENTINEL` | warn | no `[DONE]` sentinel (not required by the dialect) |
| `B-DUPLICATE-EVENTS` | warn | repeated events: `response.output_item.added` ×2, `response.output_item.done` ×2 |
| `B-OUT-OF-ORDER-EVENTS` | warn | caused by those duplicates |
| `C-PROTOCOL-VS-EXECUTION` | warn | the tool-call wire format was exercised; no tool was executed by a model |
| `D-STATEFUL-PREVIOUS-ID-ECHOED` | warn | the response does not echo `previous_response_id` |
| `D-STATEFUL-CONTINUE` | **fail (warning level)** | HTTP 400 Bad Request — `HTTP 400; no usable second answer` |

### Why one `curl` is not enough

This gateway answers `curl -X POST …/responses` with **HTTP 200** and passes every scenario, and still fails one
check that matters for the second round of a tool round trip: a follow-up turn carrying
`previous_response_id` is rejected with HTTP 400 (359 bytes). The gateway's own log names the reason —
`Previous response with id '…' not found` — and adds `No fallback was attempted`. A client that hard-requires
server-side state breaks there; a client willing to replay the full `input` array does not. That is the class
of defect a 200 response cannot show you, and the suggested fix
`F-PREVIOUS-RESPONSE-ID-UNAVAILABLE` is reported with `applies to: vLLM, SGLang, LiteLLM, one-api, new-api,
self-hosted gateway`.

> **Attribution correction (0.1.3).** The `400` above was produced by `codex-compat` 0.1.2, whose continuation
> leg sent the fixture's template `previous_response_id` (`resp_fixture_0001`) instead of the response id the
> first leg had really created — an id no gateway ever issued. The status code, the byte count, the gateway's
> log line and the `D-STATEFUL-CONTINUE` failure are reported exactly as observed, but they are evidence about
> the **tool**, not about this gateway's stateful support: the request never referenced a response that existed.
> 0.1.3 injects the first leg's real `response.id` and `call_id` into both continuation legs, so this row has to
> be re-measured before it is read as a property of the gateway. The stateless-replay result
> (`D-STATELESS-CONTINUE`, PASS) is unaffected: it never depended on an id the fixture could not supply.

## The real Codex CLI smoke

`--codex-smoke` drove two sessions; both are recorded below without any key or secret in the record.

**Group A — a plain text task.** Run by the tool itself in a throwaway `CODEX_HOME` it writes and then deletes
(unless `--keep-logs`): `attempted: true`, `ok: true`, `cliVersion: 0.179.0`, `exit code 0 after 6079 ms`.
The CLI's own log store (kept for inspection) recorded **one thread, one turn, no error rows** — no retry was
needed and none happened.

**Group B — a session that must use a shell tool.** Driven separately with an identical config shape, because
the prompt has to force a tool call and a second round trip:

```
prompt        : Run the shell command: echo codex-tool-round-trip-ok — then reply with the exact output you received.
exit code     : 0
duration      : 9,981 ms (first run), 39,500 ms (repeat on an idle machine)
items         : error (benign metadata warning), reasoning, command_execution, agent_message
command       : <shell> -Command 'echo codex-tool-round-trip-ok'
command output: codex-tool-round-trip-ok
command exit  : 0
agent reply   : `codex-tool-round-trip-ok`
```

The model asked for the command, the CLI ran it locally, the output travelled back to the model, and the
answer quotes it — that is the round trip completing. One nuance worth recording: Codex reads this provider as
the Responses dialect but drives its **built-in shell tool**, so the event stream shows a `command_execution`
item rather than a Responses `function_call` item; the wire-level `function_call` shape is what the protocol
suite's scenarios `c` and `d` exercise.

**Retry and degradation record.** No retry, no fallback and no degradation was observed: the gateway log
shows the CLI's own requests answering `200` (no `400` in that window), and the CLI's log store holds one turn.
Scenario d's `previous_response_id` failure did not touch this session, because the CLI's follow-up turn never
referenced a previous response id — and, as the attribution correction above records, that failure came from the
tool sending a template id rather than from the gateway. That is the honest reading: whether this gateway can
continue a response statefully is **not established by this run**, and the client replayed the input without
announcing it.

## The defect this run found (in this tool, not in the gateway)

The first attempt of the same command failed: `attempted: true, ok: false`, "exit code 1 after 9832 ms", with
**stdout and stderr both empty**. The gateway log had the answer — six lines of

```
INFO:     127.0.0.1:xxxxx - "POST /v1/responses/responses HTTP/1.1" 405 Method Not Allowed
```

The `config.toml` the smoke had written carried `base_url = "…/v1/responses"`, i.e. this tool's already
normalized endpoint; the Codex CLI appends `/responses` itself for a provider declaring
`wire_api = "responses"`, so the session posted to `/v1/responses/responses` and died before the first token.
A/B on the same gateway, model and prompt: with the suffix the session exited 1 having printed nothing; with
the base URL (`…/v1`) it exited 0 in 8,516 ms and answered `pong`.

Fixed in `src/codex-smoke/index.ts` (`cliProviderBaseUrl()` strips the trailing `/responses` before the URL is
handed to the CLI, for the config file and the child's `OPENAI_BASE_URL`), pinned by
`tests/codex-smoke.test.ts`, which drives the real code path with a stub CLI on `PATH` and asserts both the
written `config.toml` and the URL the child received. The smoke path had never been driven before this case,
which is exactly why the defect was still there.

## What this does not prove

- **Not a certification.** A green ladder means the wire format held on this date against this gateway; it says
  nothing about answer quality, latency or cost.
- **One gateway, one model alias.** Every conclusion here is about this LiteLLM version behind this loopback
  setup — not about the software in general, and not about any hosted provider.
- **No tool execution by the tool itself.** `codex-compat` checks that a tool call is handed over well-formed;
  it never runs one. Group B is the CLI's evidence, not the tool's.
- **Stateful continuation is untested beyond scenario d.** The single `previous_response_id` round is all the
  suite exercises, and here it failed.
- **Privacy.** The endpoint is loopback, the model alias is local, the report carries no key, no host name and
  no raw snippets. The raw reports stay outside the repository (`reports/` is git-ignored), and the case bundle
  under discussion holds `terminal.txt`, `.json`, `.md` and `.html`.
- **Where the raw bundle lives.** The maintainer's archive of this run is `reports/l2-self-hosted-gateway/`
  (`.json`, `.md`, `.html`), and the first attempt that hit the defect is
  `reports/l2-self-hosted-gateway-first-attempt/terminal.txt`. `reports/` is git-ignored, so an independent
  re-check means asking the maintainer for those files — the timings quoted above were read from them.
