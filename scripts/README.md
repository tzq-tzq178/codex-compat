# `scripts/`

Small Node scripts, each with one job and each runnable on its own. They are plain `.mjs` on purpose: they run
under the Node the tool already requires, with no build step and no dependency of their own.

| Script | What it does | Run it as |
| --- | --- | --- |
| `make-fixtures.mjs` | Regenerates `fixtures/*.json` from source, byte-exact, including the UTF-8 sequence that is deliberately split across a chunk boundary. | `node scripts/make-fixtures.mjs` |
| `make-examples.mjs` | Regenerates `examples/verdicts/**` by running the built CLI against the bundled fake endpoint with pinned ports and normalised timestamps. | `npm run examples` (after `npm run build`) |
| `inventory.mjs` | Prints the file/line/byte totals, the assertion counts and the fix counts the documents quote. | `npm run inventory` |
| `check-placeholders.mjs` | Fails when a publishing placeholder — the owner token or the private scope — is still in a file we ship, naming the file and the line. | `npm run check:placeholders` (also in `prepublishOnly`) |
| `check-pack.mjs` | Asks npm which files the tarball would contain and asserts the shape: the CLI's `dist/` entry with its shebang, the docs pages, and nothing that should have stayed local. | `npm run check:pack` (also in CI's release-gate job) |
| `stalling-server.mjs` | A server that accepts a request and then sends nothing — the fixture the timeout tests and the acceptance job drive. | Started by `tests/timeout.test.ts` and by CI, not by hand. |
| `build-gui.mjs` | Builds the local result pages: bundles the TypeScript renderer, inlines CSS/bundle/samples, bakes the default sample's body into the HTML, copies the samples and writes their sha256 manifest. Refuses samples that match a secret pattern, and records provenance as a repository-relative path rather than an absolute one. | `npm run build:gui` (after changing `src/gui/**` or a sample) |

| `project-snapshot.mjs` | Writes the cross-project snapshot the R01 page reads: git state, the archived verdict reports, the docs page count and the export artefacts for this repo, plus the same observable facts for a sibling checkout passed with `--rec2sop`. Dimensions it cannot observe are written as missing with the reason, and no absolute path reaches the output. | `npm run snapshot:projects` (optionally `-- --rec2sop <dir>`) |
| `gui-run.mjs` | The execution side of the local page: serves the v5 surface (`/` 检测, `/my-api`, `/messages`, `/run/<runId>`, `/report/<runId>`) and the legacy pages (D01/D02/D03 workspace and history), runs the CLI exactly as the previewed argv reads — spawning `dist/cli.js` (or `src/cli.ts` through tsx), absorbing the report it wrote into the run snapshot, and honouring a stop request without ever claiming the in-flight request was cancelled. Binds `127.0.0.1` only, refuses literal keys, and prints `GUI_PORT=<n>` so a caller can find it. `POST /api/models` makes the single-shot `/models` lookup (only when the address is loopback or consented, never following a redirect, sending the key only in the request header). It writes each run's record to `gui-reports/<runId>/run.json` on every transition and serves `/runs` (the workspace list) plus a reconnect path that reads a record back from disk after a restart. | `npm run gui` (after `npm run build`) |
| `contract-probe.mjs` | The repo-side acceptance probe for the 0.2.1 repair: re-runs `tests/item-contract-repair.test.ts` (55 cases), asserts the named critical cases — `C-FUNCTION-CALL-ITEM` status missing/null, `B-OUTPUT-ITEM-DONE` done-only ghost, duplicate added, two ids on the same `output_index`, unknown type on done and type changed between added and done — are present and green, and compares the test totals quoted in `README.md`, `README.zh-CN.md` and `tests/README.md` with `vitest list --json`. Exits non-zero on any disagreement. | `npm run check:contract-probe` (after `npm install`) |
| `gui-acceptance-probe.mjs` | The browser acceptance probe for the v5 local page: serves the built `dist/gui/server.js`, drives headless Edge over CDP across 390/320/1440 widths, runs two offline mock runs (`probe-pass`, `probe-fail`), and checks the first screen, the result page (pass/fail), the folded evidence, the my-api and messages empty states, the report preview → confirm → copy arm, Escape, the long-token wrap, tap targets, control spec, frozen words and contrast floors (69 checks, prints the minimum contrast per page). | `npm run check:gui-acceptance` (after `npm run build:gui-server`) |

Rules these scripts follow:

- Every one exits non-zero on a real problem and prints the file (and line) it found, because a gate that only
  ever printed a warning would be wallpaper.
- They read the repository as it is; none of them writes to `docs/`, `src/` or `package.json` behind your back.
- `inventory.mjs` is the single source for the numbers in `README.md`, `docs/` and `DECISIONS.md`. If prose and
  the script disagree, the prose is wrong.
