# `docs/`

The reference pages, plus the images the README embeds. Seventeen files — the fourteen pages below, this index and the
two case pages — each with one job; nothing here is a tutorial for its own sake.

| Page | What it answers | Read it when |
| --- | --- | --- |
| [how-it-works.md](how-it-works.md) | The pipeline end to end: what a run does, where the report comes from, what the verdict is computed from, and how a comparison against an earlier report works. | You want the model of the tool before its options. |
| [assertion-policy.md](assertion-policy.md) | How an assertion gets an id and a level (`critical` vs `warning`), the protocol baseline, and what each suggested fix means. | You are adding a check, or disagreeing with a level. |
| [adding-a-scenario.md](adding-a-scenario.md) | The walkthrough for a new scenario or trace: the fixture files, the scenario function, the registry entry, and the tests it needs. | You want to contribute a check. |
| [fixture-format.md](fixture-format.md) | The fixture JSON shape and the loader's strictness — why a stale or recorded transcript is refused. | You are editing a fixture or the generator. |
| [security.md](security.md) | The guardrails: no key on the command line, one redaction layer, URL classification, and the honest state of each — including where a guard is weaker than it sounds. | You are pointing the tool at somebody else's endpoint. |
| [limitations.md](limitations.md) | What a clean run still does not prove, in the same words every report ships. | You are about to quote a verdict to someone else. |
| [release-checklist.md](release-checklist.md) | The step from "the local build is green" to "the package is published", with the decisions only the repository owner can make. | You are cutting a release. |
| [good-first-issues.md](good-first-issues.md) | Five ready-to-file starter tasks, each checkable from the repository alone. | You want to help and do not know where to start. |
| [gui-d03-field-map.md](gui-d03-field-map.md) | The D03 result page element by element: which report field each element quotes, what it prints when the field is absent, and the three exception states. | You are reviewing the local GUI page, or changing one of its elements. |
| [gui-local.md](gui-local.md) | The local page as an application: how to start it, what it depends on, where the call boundary sits (argv, keys, ports, output directory), the page map (D01 start, D02 run, D03 result, R01 cross-project view and R01 workspace with the run records), and what it deliberately does not do. | You want to run the page, or review what it is allowed to touch. |
| [acceptance-0.5.md](acceptance-0.5.md) | The 0.5 milestone record: frozen acceptance rows P/M/T/C/S/R with their evidence, protocol detection precedence, Messages SSE timing and route matrices, Red/Green record and the real Claude Code tool-loop runs. | You are reviewing the Anthropic Messages gateway or its acceptance evidence. |
| [acceptance-0.6.md](acceptance-0.6.md) | The 0.6 milestone record: the OpenAI Chat Completions entry and its non-streaming and streaming tool loops, the chat route matrix and detection rules, and the test commands and results behind each frozen row. | You are reviewing the Chat Completions gateway or its acceptance evidence. |
| [acceptance-0.7.md](acceptance-0.7.md) | The 0.7 milestone record: the three-protocol detect screen and result rows, the four-way access conclusion (native / compatibility layer / limited / unconfirmed), the fallback-cost note, result-page polling and the typed-model config fix, with the tests behind each row. | You are reviewing the three-protocol local page or its acceptance evidence. |
| [acceptance-0.8.md](acceptance-0.8.md) | The 0.8 milestone record: the central setup wizard (`/setup`) for address, key and model, the `init` planner and verification the wizard reuses, configuration-bound results with `待验证` / `验证中` / `通过` / `失败` / `未知`, late responses, legacy records, evidence and history exports, with the tests behind each row. | You are reviewing the setup wizard or its acceptance evidence. |
| [cases/](cases/l2-self-hosted-gateway.md) | Redacted end-to-end captures of real runs: what was pointed at what, the verdict, the warnings it raised, the defect the run exposed and what it still does not prove. Two pages: [l2](cases/l2-self-hosted-gateway.md) (a gateway that reaches `CODEX-READY`) and [l3](cases/l3-streamed-continuation.md) (a gateway that refuses the streamed continuation, with the local reproducer). | You want evidence instead of a claim, or you are writing your own case. |

`assets/` holds the images the README embeds — `demo.gif` (the zero-config run, three frames), `terminal-report.png`
and `html-report.png`. They are screenshots of real output, not mock-ups, and they are regenerated from a real run
rather than drawn.

Two conventions that keep this directory honest:

- Numbers (file counts, line counts, assertion counts, fix counts) come from `npm run inventory`; the prose here
  is not allowed to carry a count nobody can regenerate.
- Citations of the form `src/<file>.ts:<line>` point at real lines. A change that inserts or removes lines in
  `src/` has to move those citations in the same commit.
