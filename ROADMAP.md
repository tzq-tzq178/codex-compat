# Roadmap

This is a plan, not a promise. Every item below is a proposal: it may change,
slip, or be dropped. Nothing here is committed for a date.

## Current state (0.1.4, published 2026-12-19)

- Four-rung verdict ladder with the protocol claim and the CLI claim stated
  separately; `Basic` / `Tool` / `Session` capability groups light independently.
- Five replay scenarios (a–e), 65 registered assertion ids (33 critical,
  32 warning — a healthy run reports 64 of them), bundled mock endpoint, four report formats, redaction layer.
- Real Codex CLI smoke has been driven against a self-hosted gateway
  (CODEX-READY measured with 0.1.2, pending re-measurement with 0.1.4; see the
  tested-endpoints table in the README).
- One independent third-party (L3) negative sample recorded 2026-12-19:
  stateful continuation failed while stateless replay succeeded. No L3
  positive sample yet — that is the project's main evidence gap.

## Next (evidence before features)

- Re-measure the self-hosted CODEX-READY row with 0.1.4.
- Collect redacted endpoint reports from independent gateways, passing and
  failing, toward a first L3 positive sample.
- Keep the assertion registry and verdict semantics stable while real
  gateway evidence accumulates; fix judgment bugs as they are found.

## Later, or explicitly out of scope

- No web platform, account system, telemetry, or stored credentials.
- No automatic gateway fixing. The tool recommends; it does not reconfigure
  someone else's deployment.
- No claiming CODEX-READY without a reproducible CLI smoke record. This is
  not a schedule item; it is a constraint on every future release.
- Profiles for other CLI agents remain a proposal, not started.
