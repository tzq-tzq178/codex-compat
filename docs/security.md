# Security and safety guardrails

The tool exists to be pointed at an endpoint somebody else operates, with a real API key in the
environment. Two failures would be unacceptable: leaking that key, and turning a diagnostic into a
scanner. Everything below is a guard against one of those two, and the honest state of each guard is
stated where it is weaker than it sounds.

## No key on the command line

`assertNoPlaintextKey` runs before the argument parser ever sees argv (`src/cli.ts:689`, guard in
`src/config.ts:66-85`). Two inputs are refused:

- any flag in `FORBIDDEN_KEY_FLAGS` (`src/config.ts:50-59`): `--api-key`, `--key`, `--token`,
  `--apikey`, `--api_key`, `--auth`, `--bearer`, `--access-token`;
- a bare positional argument matching `/^(sk-|sk-ant-|Bearer\s)/i` (`src/config.ts:81-84`).

The refusal explains why: "Command lines leak into shell history, process listings and CI logs", and it
shows the environment-variable form instead. The exit code is `2` and no request is sent.

## Keys come only from the environment

| Source | Order |
| --- | --- |
| `--api-key-env <NAME>` | used alone when given; if unset or empty, a warning is recorded |
| `CODEX_COMPAT_API_KEY` | first candidate by default |
| `OPENAI_API_KEY` | second candidate by default |

`KEY_ENV_CANDIDATES` is ordered in `src/constants.ts:23`, and `resolveApiKey` treats an empty or
whitespace-only value as "not set" so that a stray `export OPENAI_API_KEY=` in a shell profile does not
produce a confusing 401 (`src/config.ts:94-112`). The resolved key is held in `Config.apiKey`, which is
documented as "never logged, never serialised, never written to disk" (`src/config.ts:28-29`), and the
report only records which variable was used (`keyEnvName`) plus the source (`env` or `none`).

The bundled mock server checks the key it receives: a request carrying the CLI's own key is answered
with `400 mock_canary_tripped`. That is defensive, not decorative: the CLI must not send its key to the
local fake endpoint either (`src/mock/server.ts:165-171`).

## The redaction layer

There is exactly one redaction implementation, `src/security/redact.ts`, and the rule is that nothing
else in the codebase scrubs strings, "because scattered `replace()` calls are exactly how one forgotten
path leaks a key" (`src/security/redact.ts:1-11`). The placeholder is `[REDACTED]`.

Masking is value-based first and pattern-based second:

| Layer | Behaviour |
| --- | --- |
| Literal secrets | registered verbatim (the resolved key); values shorter than 6 characters are ignored (`src/security/redact.ts:79`) |
| Secret patterns | 11 patterns (`SECRET_PATTERNS` in `src/security/redact.ts`): `sk-...`, `sk-ant-...`, `Bearer ...`, `Basic ...`, JWT triples, AWS `AKIA`/`ASIA`, GCP `AIza`, GitHub `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`, Slack `xox[abprs]-`, PEM private-key blocks, and JSON `"api_key"`/`"token"`/`"secret"`/`"password"`/`"authorization"` fields |
| Headers | any of `authorization`, `proxy-authorization`, `api-key`, `x-api-key`, `openai-api-key`, `cookie`, `set-cookie`, `x-auth-token`, `x-access-token`, `x-forwarded-authorization` has its value replaced |
| JSON bodies | keys matching a credential-ish pattern are replaced; the tree is walked to depth 12 |
| URLs | userinfo is replaced, sensitive query parameter names are replaced, and the endpoint host becomes `[REDACTED-HOST]` — except a loopback host, which names nobody and is left readable so the sample reports stay legible |
| Truncation | `truncate` cuts on a character boundary and marks the result, so a multi-byte character is never split |

`leaks(text)` answers "does this text still contain a known literal secret", and it is what makes
`E-ERROR-NOT-LEAKING-SECRETS` a real measurement rather than a formality: an error body that echoes the
key back fails a critical assertion, and the accompanying fix says to rotate the key and assume it is
compromised (`src/fixes.ts:194-203`).

Snippets, headers and capture URLs are redacted where they are captured, inside the runner. Everything
else in the report is redacted at a single choke point: `redactEnvelope` (`src/report/shared.ts`) takes
the finished envelope plus the same redactor, and `commandCheck` renders all four formats from its
result (`src/cli.ts:331`). That covers every free-text field an assertion, a verdict reason, the endpoint
notes, a skip reason or the CLI smoke `configDir` can carry. It exists because the *derived* text was the
leak: snippets were masked while `actual` and `evidence` were assembled from those same captures
verbatim, so a transport error naming the host reached all four formats, and the endpoint notes and the
smoke `configDir` did the same. The endpoint's host is registered as a redaction target there as well, so
a report about `https://gateway.internal.example/v1` reads `https://[REDACTED-HOST]/v1/responses` — which
is what makes it safe to paste into an issue. A loopback host is the one exception: it identifies nobody,
and masking it would reduce every bundled sample report to `http://[REDACTED-HOST]/…`, teaching a reader
nothing. Redaction is idempotent, and `tests/redaction.test.ts` asserts the property end to end with a
canary host that is *not* loopback: one canary host, four formats, zero occurrences.

Response headers are surfaced only from an allow-list — `content-type`, `content-length`, `date`,
`server`, `retry-after`, `x-request-id`, three `x-ratelimit-*` names, `openai-processing-ms`,
`openai-version`, `cache-control` (`src/runner.ts:45-58`). Any other header the endpoint sends is not
kept.

## Request credentials at the protocol gateway

`codex-compat gateway` (`src/gateway/server.ts`) applies a stricter boundary to the credentials known to
one request — the inbound key, an upstream key from the environment and a route `keyEnv` — because that
boundary is what clients rely on when the upstream is somebody else's service. Since **0.8.1**:

- **Non-streaming.** Before anything is relayed, the response is checked as raw bytes, as JSON-decoded
  string values (including escaped non-ASCII and Unicode escapes) and as the converted output. A known
  credential is replaced with `[REDACTED]` in JSON string values, in converted fields and in error text;
  where replacement could damage the protocol (a native response or an unrepeatable structure) the
  gateway replies with a safe `502` instead. An untrusted response is never forwarded byte-unmodified
  just because only its decoded form matched. This covers the limited forms above — not arbitrary
  encryption, steganography or credentials never presented to the gateway; the gateway makes no claim
  to be a general DLP.
- **Short credentials.** Values shorter than six characters cannot be replaced without colliding with
  ordinary prose. The gateway keeps the existing admission rule (no new global minimum) and, for a
  request whose credential is that short, logs a warning and withholds any payload that contains it
  rather than silently relaying or silently redacting everywhere. `verify` diagnostics take a separate
  path: a short key echoed into diagnostic text is replaced with `[已脱敏]` there, not withheld as a
  whole response. The GUI shows the short-key warning at setup / `/setup`.
- **Streaming.** A byte scrubber can see a credential only in contiguous bytes, not one assembled from
  separate SSE deltas in a client. The gateway therefore parses the outbound SSE frames and checks
  every string literal in a frame's JSON data — property names and values, duplicates included — after
  ordinary JSON decoding, independently of which delta channels it also carries. It checks the logical
  text and tool-argument channels against the registered secret forms (plain and, where the protocol
  has a structured event, decoded deltas), and holds back only the tail of each channel that could
  still complete a known credential. Everything else is released in order without waiting for the
  stream to end. The guard has a per-frame size cap, a pending-channel cap and a maximum pending
  character budget; exceeding a cap or finding a credential terminates the stream with the protocol's
  own error frame (`[REDACTED]`-free, quoting nothing from upstream) and logs `stream=error`. A legal
  body still appears before the terminal event; normal native bytes are forwarded unchanged. The client
  cannot be assumed not to reassemble events, so a match across events is treated as a leak and never as
  "already delivered".
- **Success at the commit point.** `stream=ok` is logged only when the converter finished, the guard and
  the scrubber allowed the output, and the downstream write completed; a security hold, a failed write,
  an abort, a timeout or an unfinished converter is logged as `error`/`timeout`/`aborted`/`unconfirmed`,
  never as success. A Chat error followed by `[DONE]` is not accepted as a normal end.

## Saved keys stay bound to their target

The GUI keeps a setup key only for the address it was entered for. `sameSetupTarget`
(`src/gui/v5/setup.ts:225`) compares the scheme, the host as written, the effective port and the base
path after `normalizeBaseUrlInput` — a trailing slash is the only thing normalization drops, so
`http://h:8/v1/` and `http://h:8/v1` are the same target, while another host name (even an alias of
the same address), another scheme, another port or another base path never is. Every path that may
reuse a stored key — saving setup, the verify start, the model list and the saved-key run — goes
through `savedKeyForTarget` (`scripts/gui-run.mjs:1956`); a different target asks for the key again
instead of sending the stored one, and the setup form says so. A key typed into the form wins, and
is itself stored bound to the address it was submitted with.

## The local admin surface

The GUI server binds `127.0.0.1` only, and every request passes a uniform guard before the dispatcher
(`adminGuard`, `scripts/gui-run.mjs:1407`). Three checks, in order: the `Host` header must name a
loopback name the server answers to (`127.0.0.1`, `localhost`, `[::1]`) at the port actually bound,
including after a fallback port; an `Origin` header, when present, must be that same loopback origin
(non-browser callers may omit it, and still need checks 1 and 3); and every method other than
`GET`/`HEAD` must carry this process's random CSRF token — 32 random bytes, base64url, minted at
start and compared in constant time — as the `x-csrf-token` header or as `_csrf` in the form or JSON
body. Pages serve the token in a meta tag and a hidden field, add it to same-origin fetches, and a
missing or wrong token is answered with `403` before any route logic runs. The token is never put in
a URL or a log, and a restart invalidates old pages. `/api/setup/models` accepts only
`application/json` (otherwise `415`), and a body over the GUI's 1 MB limit is refused with `413`
before the token check. A cross-site page or a DNS-rebinding name therefore cannot reach any
state-changing route, including the init apply and verify endpoints.

## URL policy

`normalizeBaseUrl` (`src/security/url-policy.ts:60-94`) turns a base URL into the final request URL:
a URL already ending in `/responses` is used as is, one ending in `/v1` gets `/responses` appended, and
anything else gets `/v1/responses`. Query strings and fragments are dropped, "and silently forwarding a
`?key=...` would be a leak vector" (`src/security/url-policy.ts:57-58`). A bare host gets `https://`.

A base URL with embedded credentials is refused outright: "remove them and pass the key through an
environment variable instead" (`src/security/url-policy.ts:114-118`). Only `http:` and `https:` are
accepted.

The target is then classified, never discovered: `localhost-http`, `localhost-https`,
`private-network` (RFC1918, link-local, CGNAT, `.local`/`.internal`/`.lan`, unique-local and link-local
IPv6) or `public` (`src/security/url-policy.ts:21-48`, `120-128`). The module's stated purpose is to
prevent two mistakes: sending a key to a host the operator did not mean to talk to, and turning a
diagnostic into a scanner — "To do that we classify, we never discover"
(`src/security/url-policy.ts:5-10`). The only request the tool ever makes is `POST` to the single
normalised URL it was given (`src/runner.ts:109-115`); there is no port scan, no subnet sweep, no
host discovery and no request to a host that was not passed as the target. Reports carry a
non-identifying label instead of the hostname (`endpointTypeLabel`,
`src/security/url-policy.ts:162-174`).

The decision is enforced, not merely printed. `buildConfig` (`src/config.ts`) computes
`requiresConfirmation`, and `commandCheck` refuses the run with a `ConfigError` **before the first request is
sent** (`src/cli.ts`, exit code 2). A public target without `--allow-remote`, or a private-network target
without `--allow-private`, therefore stops the run rather than annotating it; the flags are the opt-in, and
the printed endpoint notes record which class the target fell into. HTTP and HTTPS to loopback and
`*.localhost` hosts need neither flag.

Enforcement is the point of the module: naming a host is not the same as meaning to send a key to it, and a
tool that only prints a warning about a production URL is a tool that will eventually be pointed at one.

The same gate stands in front of `codex-smoke`. That command used to drive a Codex CLI session — the operator's
key and all — against whatever `--base-url` named, while `check` refused exactly those targets; it now evaluates
the policy **before it looks for a `codex` binary**, so a machine without the CLI cannot hide the refusal, and
`--allow-private` / `--allow-remote` are the opt-in here too. Regression:
`tests/codex-smoke-url-policy.test.ts`.

Classification is decided from the name as written, never from a resolved address: this module does no DNS
lookup, so a hostname whose answer changes — or one that resolves into loopback or private space — is classified
by the name it was given. Every report states that in its scope list instead of leaving it implied. Resolving the
name and gating on the answer is a separate decision with its own consent model, and it is not taken here.

## Redirect policy

Redirects are followed manually, at most `maxRedirects` (default 3, hard ceiling 5), and an origin
change is treated as a hard boundary for credentials: `authorization`, `api-key`, `x-api-key`,
`cookie` and `proxy-authorization` are deleted before the request continues, and a note recording the
strip is attached to the capture (`src/runner.ts:144-200`). That note survives the final response,
which owns the allow-listed headers (`src/runner.ts:206-210`).

Every hop is classified again, with the same flags the operator gave for the base URL
(`makeRedirectGuard`, `src/security/url-policy.ts`). A `Location` header is the endpoint's choice, so
"I allowed my gateway" is not consent to `302 http://169.254.169.254/…`: a hop that needs
`--allow-private` or `--allow-remote` and did not get it ends the exchange as an error instead of being
followed, and every hop that *is* followed is named in the redirect note together with the class it was
classified as. Regression: `tests/redirect.test.ts`.

Every redirect hop re-arms the same two deadlines while it drains the body, so the socket is not left
half-read and a stalling redirect cannot hang the loop either (`src/runner.ts:196`). A redirect without
a `Location` header and a redirect loop are both reported as errors rather than followed blindly
(`src/runner.ts:144-148`, `259`).

## Size, timeout and budget ceilings

| Limit | Default | Hard ceiling | Enforced by |
| --- | --- | --- | --- |
| requests per run | 8 | 64 | shared `RequestBudget`, reserved before each send (`src/runner.ts:75-77`) |
| overall deadline per request | 30000 ms | 300000 ms | `AttemptDeadline.armOverall`, kept armed until the body has been read (`src/runner.ts:354-357`) |
| body idle timeout | 30000 ms | 300000 ms | `AttemptDeadline.armIdle`, re-armed before every chunk read (`src/runner.ts:234`, `248`) |
| response bytes | 2 MiB | 32 MiB | incremental read that cancels past the cap (`src/runner.ts:254`) |
| redirects | 3 | 5 | manual redirect loop (`src/runner.ts:104`, `142-145`) |
| raw snippet bytes | 2048 | 16 KiB | redacted, character-boundary truncation (`src/runner.ts:281-284`) |

Values above the hard ceiling are clamped with a warning, and a non-positive or non-numeric value falls
back to the default with a warning (`src/config.ts:252`). `--max-requests`, `--timeout`,
`--idle-timeout` and `--max-response-bytes` are the four flags that reach these limits.

Untrusted documents are also bounded before Zod parses them, so a syntactically valid but adversarial
response or baseline cannot multiply parsing work (`src/validators/schemas.ts`,
`src/report/baseline.ts`). `validationBudgetProblem` walks a value once per root and rejects more
than 20 000 nodes, an array or object with more than 5 000 items, nesting deeper than 200, or a
string longer than 16 MiB; one budget is shared by the envelope check and the per-item re-parses of
the same root. Validation error text is cut to 240 characters instead of echoing an unbounded issue
list. Unknown extra fields are still accepted — these limits bound work, not the shape a legitimate
response may take. A baseline file is read through an 8 MiB ceiling before JSON parsing, so an
oversized local file is refused rather than loaded.

Neither deadline is cleared when the response headers arrive. That distinction is the fix for the P0
defect found in review: clearing the timer as soon as `fetch` resolved left the body unguarded, so a
gateway that answered `200` and then stopped sending data hung the tool indefinitely — the very failure
this tool exists to report. The body phase now stays covered, every redirect hop re-arms both deadlines,
and an abort is classified as a timeout. A stall and an over-long exchange are deliberately named
differently in the evidence — `stalled for N ms without data` versus `did not finish within the N ms
overall deadline` — because they are different diagnoses for whoever has to fix the gateway.

## Retries

There is no retry loop: one attempt per request, and a transport failure is reported as evidence
(`RunnerError` of kind `transport` or `timeout`) rather than retried. That is a decision rather than a
gap — a retry spends a second request from the same budget the operator is paying for, and it can turn
an ambiguous failure into an ambiguous success (`DECISIONS.md`).

`Limits` therefore carries only the caps the runner actually enforces: `maxRequests`, `timeoutMs`,
`idleTimeoutMs`, `maxResponseBytes`, `maxRedirects` and `maxSnippetBytes`
(`src/security/limits.ts:7-30`). Earlier
drafts also declared `maxRetries` and `scenarioTimeoutMs`; both were removed rather than left in place
as fields no code path reads, because a declared cap that nothing honours reads like a promise.

## Raw bodies are not kept by default

Request and response bodies are not saved. They are captured only when `--include-raw-snippets` is
passed, and even then each snippet is redacted first and truncated to the snippet budget
(`src/runner.ts:96-98`, `182-184`). The report labels every snippet with a warning of its own: the
request snippet is "request body as sent, after redaction; it carries fixture content when the fixture
carries any", and the response snippet is "response body as received, after redaction; it may contain
model output" (`src/cli.ts:388-407`). Nothing is written to disk unless `--out <dir>` is given.

## The tool is read-only against the endpoint

It sends protocol requests and never writes. There is no endpoint, route or payload in the codebase
that creates, modifies or deletes anything on the far side: the five scenarios issue `POST` requests to
one URL and read the responses. Scenario e sends a deliberately invalid body, which is the only
intentionally malformed request in the tool. The report files are the only artefacts written, and they
are written locally by `--out`.

## Other properties worth stating

- Dependencies are `commander` and `zod` only (`package.json`). There is no analytics, telemetry,
  update-check or account system, and no network call other than the target request and, in mock mode,
  the loopback fake server.
- The mock endpoint binds `127.0.0.1` and "never talks to the internet" (`src/cli.ts:208-217`).
- The CLI refuses to embed secrets in reports: the redactor is constructed with the resolved key and
  the endpoint host before any scenario runs (`src/cli.ts:224-232`), and the test suite asserts that a
  canary key never appears in any of the four output formats.
- Bug reports are asked to carry the command, the exit code and the real output, and explicitly never
  an API key — "not a real one, not a revoked one, not a test one" (`CONTRIBUTING.md:151-156`).
