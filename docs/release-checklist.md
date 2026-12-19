# Release checklist

This page is the step between "the local build is green" and "the package is published". Every line is
either a command or a decision Bob owns; nothing here is automatic, and nothing here may be skipped by
calling it a detail.

## 1. The owner, the name and the first version (B1, B2, B7 — decided 2026-12-18)

These three were the only release-blocking unknowns, and they are settled: the GitHub repository is
`tzq-tzq178/codex-compat`, the package name is `codex-compat-cli` (the unscoped `codex-compat` is taken on
npm, and the scope this tree once carried as a placeholder belongs to an unrelated organisation), and the
first version is `0.1.0`, a preview. **That version shipped on 2026-12-18** — npm at 05:30:57Z, tag
`v0.1.0` on `f6ee160`, GitHub Release at 05:49:15Z — and the tree now carries `0.1.1` for the `npx`
entry-point fix the CHANGELOG records. Every placeholder is gone from the tree, and one command proves it —
CI keeps it green:

```bash
npm run check:placeholders
```

It prints every remaining site with a line number and exits non-zero while any is left, so "did we
remember the placeholders?" is a command rather than a memory. For the record, this is what it reported
before the decision — 28 sites on 2026-12-18, none of which exist any more:

| File | Line | Placeholder | The line |
| --- | --- | --- | --- |
| `.github/ISSUE_TEMPLATE/bug_report.yml` | 44 | npm-scope | `npm ls @bob/codex-compat` |
| `.github/ISSUE_TEMPLATE/config.yml` | 6 | github-owner | `url: https://github.com/OWNER/codex-compat/discussions` |
| `CHANGELOG.md` | 40 | github-owner | `prints every ``OWNER`` / ``@bob`` site` |
| `CHANGELOG.md` | 108 | npm-scope | `- npm publication as ``@bob/codex-compat``. The package has not been published.` |
| `DECISIONS.md` | 317 | npm-scope | `…and ``@bob/codex-compat`` in the README, the` |
| `docs/adding-a-scenario.md` | 66 | github-owner | `"$schema": "https://raw.githubusercontent.com/OWNER/codex-compat/main/docs/fixture-format.md",` |
| `docs/fixture-format.md` | 13 | github-owner | `"$schema": "https://raw.githubusercontent.com/OWNER/codex-compat/main/docs/fixture-format.md",` |
| `docs/how-it-works.md` | 3 | npm-scope | ``` ``@bob/codex-compat`` 1.0 exists to answer one question… ``` |
| `fixtures/manifest.json` | 2 | github-owner | `"$schema": "https://raw.githubusercontent.com/OWNER/codex-compat/main/docs/fixture-format.md",` |
| `fixtures/scenario-a.json` | 2 | github-owner | same `$schema` line as above |
| `fixtures/scenario-b.json` | 2 | github-owner | same `$schema` line as above |
| `fixtures/scenario-c.json` | 2 | github-owner | same `$schema` line as above |
| `fixtures/scenario-d.json` | 2 | github-owner | same `$schema` line as above |
| `fixtures/scenario-e.json` | 2 | github-owner | same `$schema` line as above |
| `package-lock.json` | 2 | npm-scope | `"name": "@bob/codex-compat",` |
| `package-lock.json` | 8 | npm-scope | `"name": "@bob/codex-compat",` |
| `package.json` | 2 | npm-scope | `"name": "@bob/codex-compat",` |
| `package.json` | 76 | github-owner | `"url": "git+https://github.com/OWNER/codex-compat.git"` |
| `package.json` | 79 | github-owner | `"url": "https://github.com/OWNER/codex-compat/issues"` |
| `package.json` | 81 | github-owner | `"homepage": "https://github.com/OWNER/codex-compat#readme"` |
| `README.md` | 3 | github-owner | `[![CI](https://github.com/OWNER/codex-compat/actions/workflows/ci.yml/badge.svg)]` |
| `README.md` | 38 | npm-scope | `npx @bob/codex-compat` |
| `README.md` | 41 | npm-scope | `CODEX_COMPAT_API_KEY=… npx @bob/codex-compat check` |
| `README.md` | 179 | npm-scope | `npx -y @bob/codex-compat check` |
| `README.zh-CN.md` | 3 | github-owner | `[![CI](https://github.com/OWNER/codex-compat/actions/workflows/ci.yml/badge.svg)]` |
| `README.zh-CN.md` | 35 | npm-scope | `npx @bob/codex-compat` |
| `README.zh-CN.md` | 38 | npm-scope | `CODEX_COMPAT_API_KEY=… npx @bob/codex-compat check` |
| `scripts/make-fixtures.mjs` | 23 | github-owner | `const SCHEMA = 'https://raw.githubusercontent.com/OWNER/codex-compat/main/docs/fixture-format.md';` |

Three files quote the placeholders on purpose and are excluded from the gate: this page, the gate itself
(`scripts/check-placeholders.mjs`, which defines the patterns) and its test
(`tests/release.test.ts`, which plants them to prove the gate fails). Every other occurrence is a site to
fix.

### B2 — the GitHub owner (done)

`OWNER` was replaced with `tzq-tzq178` in the four hand-edited files
(`.github/ISSUE_TEMPLATE/config.yml`, `package.json`, `README.md`, `README.zh-CN.md`), and then the six
fixtures and the manifest were regenerated from the single `$schema` constant:

```bash
node scripts/make-fixtures.mjs     # rewrites the six fixtures + manifest from one $schema constant
```

`docs/adding-a-scenario.md` and `docs/fixture-format.md` carry the same `$schema` string in their
examples and were edited by hand — they are documentation, and the generator does not own them.

### B1 — the npm name (done)

The tree could not be published: the scope it carried as a placeholder belongs to an unrelated
organisation, and the unscoped name `codex-compat` is taken as well (both checked against the registry on
2026-12-18 — see [DECISIONS.md](../DECISIONS.md)). Bob's decision: publish as the unscoped name
`codex-compat-cli`, and keep the `codex-compat` bin and `TOOL_NAME`, because the bin is what people type
and the tool name is what the report prints.

Applied: `package.json` `name`, `package-lock.json` (regenerated rather than hand-edited), the three `npx`
lines in `README.md`, two in `README.zh-CN.md`, one in `docs/how-it-works.md`, one in
`.github/ISSUE_TEMPLATE/bug_report.yml`, plus the two prose mentions in `CHANGELOG.md` and
`DECISIONS.md` that record the collision. `npm run check:placeholders` now exits 0, and
`tests/release.test.ts` still proves that the gate fails again the moment a site comes back.

Since 2026-12-18 the gate also runs where it matters instead of only when somebody remembers it: CI's third job
(`release-gate` in `.github/workflows/ci.yml`) runs `npm run check:placeholders`, and `npm publish` runs it a
second time through `prepublishOnly` before anything is uploaded.

## 2. Before pushing the repository

```bash
npm run verify                 # typecheck, lint, tests with coverage, build
npm run check:placeholders     # must reach 0 sites
npm run check:pack             # what npm would upload: required files, no local evidence, bin present
npm run inventory              # the numbers the docs quote
git diff --exit-code examples/ # the sample reports still match the build
```

Nothing under `reports/` is committed (it is in `.gitignore`): it holds real-endpoint evidence, which
belongs to Bob's machine, not to the repository.

## 3. Then the release itself (B5)

- **B7 — the first version (decided).** `0.1.0`, a preview, because no assertion has been calibrated
  against a real gateway yet. `package.json` carries it, the lock follows it, and `src/constants.ts`
  `VERSION` is the single source the report and the archived samples read, so the number cannot drift
  between them.
- **B7, second step (2026-12-18).** The tree carried `0.1.1`. `0.1.0` is on npm and shipped the
  entry-point defect the CHANGELOG's `[Unreleased]` section describes — `npx codex-compat-cli` exited 0
  printing nothing — so this was the fix, and it is the first version whose tarball is smoke-run through
  `npx` before anything is uploaded (§4). `0.1.1` shipped on 2026-12-18 as well: npm at `latest`, tag
  `v0.1.1` on `9ff5d94`, a Release, and then the acceptance run that was the whole point — from a clean
  directory, `npx --registry=https://registry.npmjs.org/ codex-compat-cli@0.1.1 check --mock pass` printed
  a verdict and exited 0. The same rule held: `package.json` first, the lock follows, `src/constants.ts`
  `VERSION` last, and the `npx` demonstration in both READMEs keeps naming `0.1.0` because that is the
  version it was recorded from.
- **B7, third step (2026-12-18).** The tree now carries `0.1.2`: the first real `--codex-smoke` run exposed
  a defect in this tool (the smoke handed the Codex CLI a base URL that already ended in `/responses`, which
  the CLI appends itself, so the session posted to `/v1/responses/responses` and was answered `405`), and
  that is the fix — plus the case library entry the same run produced
  (`docs/cases/l2-self-hosted-gateway.md`). `0.1.2` shipped on 2026-12-18 (npm `latest`, tag `v0.1.2`, a
  Release), and every later round kept that shape: `0.1.3` (the `npx` entry-point fix and the golden-smoke
  round), `0.1.4` (judgment correctness), and `0.1.5`.
- **B7, step for `0.1.5` (2026-12-19).** `0.1.5` shipped: npm `codex-compat-cli@0.1.5` at `latest`
  (`dist.shasum 8e0e2522fc8ccb80709e48e0d6e05236de980604`, 32 files, 538.6 kB), tag `v0.1.5` on the release
  commit, a GitHub prerelease, CI green on that commit, and the acceptance run from a clean directory —
  `npx --registry=https://registry.npmjs.org/ codex-compat-cli@0.1.5 check --mock pass` printed
  `codex-compat 0.1.5` · `VERDICT RESPONSES-COMPATIBLE` and exited 0. The publish credential was supplied
  out of band, used from a temporary userconfig outside the repository, and deleted immediately afterwards.
- **B7, latest step (2026-12-20).** `0.1.6` shipped: npm `codex-compat-cli@0.1.6` at `latest`
  (`dist.shasum 4b227d54ca740e7ee0bee20797738940157802b5`, 32 files, 561.6 kB), tag `v0.1.6` on the release
  commit, a GitHub prerelease, CI green on that commit, and the acceptance run from a clean directory —
  `npx --registry=https://registry.npmjs.org/ codex-compat-cli@0.1.6 check --mock pass` printed
  `codex-compat 0.1.6` · `VERDICT RESPONSES-COMPATIBLE` and exited 0. A local `npm pack` on the released tree
  reproduced the published shasum, so the reviewed tarball is the shipped one.
- `npm publish --dry-run` first and read the file list: `dist`, `fixtures`, `docs`, both READMEs,
  `LICENSE`, `CHANGELOG.md`, `DECISIONS.md`, `ROADMAP.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`.
  `tests/`, `scripts/`, `examples/` and `reports/` are not published.
- Push the repository, wait for CI to go green **on GitHub** (the first push on 2026-12-18 ran verify on
  Node 20 and Node 22, the frozen acceptance paths and the release gate — all green; see §4), then tag and
  publish.
- GitHub Release notes come from this CHANGELOG's `[Unreleased]` section, with the `Pending` paragraph
  kept intact.

### What the tarball contains (shape measured 2026-12-18, `npm pack --dry-run`)

31 entries, filename `codex-compat-cli-0.1.2.tgz`, roughly **477 kB packed / 1.76 MB unpacked** (`npm run
check:pack` printed `31 entries, 477400 bytes packed, 1758018 bytes unpacked; 10 docs/*.md pages` on
2026-12-18, after that day's last documentation edit; an independent review of the pre-edit tree measured
`477341 / 1757847` — same entry count, tens of bytes apart, because every shipped page moves the total). The
name and the version come from `package.json`, so this shape is the state B1 and B7 produce.

The `0.1.6` tree measures `32 entries, 561556 bytes packed, 2077326 bytes unpacked; 11 docs/*.md pages` with
the same command (2026-12-20, after that day's 0.1.6 documentation edits), so its tarball is
`codex-compat-cli-0.1.6.tgz` with `dist.shasum 4b227d54ca740e7ee0bee20797738940157802b5`. Same entry count as
`0.1.5`: the release-gate round added documentation pages, not shipped entries. A tarball packed before the
release commit measures `561101 / 2075789` — same entry count, a few hundred bytes apart, because the release
pages are themselves shipped: pack after the release commit when the documented shasum has to match the
published one.

The `0.1.5` tree measures `32 entries, 538489 bytes packed, 1991939 bytes unpacked; 11 docs/*.md pages` with
the same command (2026-12-19, after that day's 0.1.5 documentation edits), so its tarball is
`codex-compat-cli-0.1.5.tgz`. One entry more than `0.1.4`: the streamed-continuation case page moved the
docs pages from 10 to 11, which is what added the entry. It shipped as `codex-compat-cli@0.1.5` at `latest`
on 2026-12-19, tagged `v0.1.5`.

The `0.1.4` tree measures `31 entries, 530291 bytes packed, 1961975 bytes unpacked; 10 docs/*.md pages` with
the same command (2026-12-19, after that day's 0.1.4 documentation edits), so its tarball is
`codex-compat-cli-0.1.4.tgz`. Same entry count as `0.1.3`, tens of kilobytes more content; nothing is
published under it yet.

The `0.1.3` tree measures `31 entries, 500240 bytes packed, 1846912 bytes unpacked; 10 docs/*.md pages` with
the same command (2026-12-18, after that day's 0.1.3 documentation edits), so its tarball is
`codex-compat-cli-0.1.3.tgz`. Same entry count as `0.1.2`, tens of kilobytes more content; it was published
as `codex-compat-cli@0.1.3` on 2026-12-18 and tagged `v0.1.3`.
The exact byte counts are deliberately not quoted in the pages a user reads: every shipped page moves them,
so `npm run check:pack` prints the current figures and the table below stays readable. `docs/cases` was added
to `files` so the case links in both READMEs resolve for a reader on npm, which is what moved the entry count
from 30 to 31 and the docs pages from 9 to 10 — it ships no `assets/`, so the images stay a repository
affair.

| Group | Entries | Notes (sizes as of 2026-12-18, approximate — `check:pack` prints the live figures) |
| --- | --- | --- |
| `dist/` | 5 | `cli.js` 242 kB, `index.js` 219 kB, `index.d.ts` 60 kB, plus two source maps (486 + 434 kB) |
| `fixtures/` | 6 | the five scenario fixtures + `manifest.json` |
| `docs/*.md` | 9 | every page under `docs/`; the glob is what ships, so a non-`.md` page would not |
| root documents | 9 | README (en + zh), CHANGELOG, DECISIONS, ROADMAP, CONTRIBUTING, CODE_OF_CONDUCT, LICENSE, package.json |

Not shipped, deliberately: `tests/`, `scripts/`, `examples/`, `.github/`, `reports/`, `node_modules/`.
Consequences worth knowing: the archived sample reports are repository-only, so a `--baseline` example in
the README names a path that only exists in a checkout; and the source maps ARE published, because the
findings of a diagnostic tool should be auditable. Re-read this table after `npm publish --dry-run` rather
than trusting it — `files` in `package.json` is the authority.

## 4. What must stay honest

These are the sentences that make the project credible, and every one of them is a claim a real run
would replace. None may be softened into a success:

- The real-endpoint runs have **happened three times** (2026-12-18): a public streaming-only gateway
  answered the non-streaming scenario with HTTP 400 `stream_required` → `NOT-READY`; a loopback proxy in
  front of a hosted model → `RESPONSES-COMPATIBLE` with one warning; and a self-hosted gateway →
  `CODEX-READY` with a real CLI session and six warning-level checks, including a `D-STATEFUL-CONTINUE`
  failure that a plain `curl` cannot show you. All three rows are in the tested-endpoints table of both
  READMEs; the redacted JSON stays local (`reports/` is git-ignored). No **public** gateway has passed, and
  none may be described as having passed.
- The real Codex CLI smoke run has **happened once**: on 2026-12-18 a pinned `codex-cli 0.179.0` completed
  a text session and a shell-command round trip against the self-hosted gateway through `--codex-smoke`,
  which is what turned `realCliTested` on and lifted that run to `CODEX-READY`
  (`docs/cases/l2-self-hosted-gateway.md`). It also found the `0.1.2` defect. One run is a start, not a
  track record: a second CLI version and a CLI without the expected subcommand shape are still untested,
  and `tests/codex-smoke.test.ts` pins the URL handling with a stub CLI rather than a real one.
- CI has **run on GitHub**: two pushes on 2026-12-18 turned verify (Node 20), verify (Node 22), frozen
  acceptance paths and release-gate green — the second run, id `50283724285`, is the annotation commit
  `595277c`. The badge is evidence for the commit it sits on, not for anything older.
- The third job and the tarball gate are new: the `release-gate` job (`check:placeholders` → `build` →
  `check:pack`) ran on GitHub's runners for those pushes and passed; `npm run check:pack` was also exercised
  in reverse locally (a deliberately broken copy exits 1). The gate itself is honest about what it cannot
  know: it fails with exit `2` when npm returns no file list, instead of passing as if it had checked.
- That job now ends with the step `0.1.0` had no equivalent of: it packs the tarball, runs
  `npx --package <tarball> codex-compat check --mock pass` from a throwaway directory and refuses an empty
  answer — a silent exit 0 is exactly how 0.1.0 behaved on Linux. Its first execution on GitHub's runners is
  the `0.1.1` push; `tests/entry.test.ts` freezes the same shape in the unit suite.
- `CHANGELOG.md` keeps its `Pending` paragraph until a released version carries evidence.
- The verdict ceiling (`CODEX-READY` is never printed by a wire-only run) is a design promise, not a
  limitation to relax for a nicer-looking result.
- The placeholder gate is green since the rename and was red for as long as the package was unpublished
  with two open decisions. A green gate means the tree points at a real account and a real name; it says
  nothing about whether the tool works.

## 5. Collecting real reports

`.github/ISSUE_TEMPLATE/endpoint-report.yml` is ready: it asks for the command, the anonymized JSON
report, the endpoint *class* (never the host), the gateway name and version, and four confirmation
checkboxes (no keys, no hostnames, permission to test, public evidence). A report that still contains a
key is closed rather than repaired.

The first real report is what turns the tested-endpoints table from an empty promise into a track
record, and it is also the only way the 60 assertion levels get calibrated against reality rather than
against the fixtures.
