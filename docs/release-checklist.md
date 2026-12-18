# Release checklist

This page is the step between "the local build is green" and "the package is published". Every line is
either a command or a decision Bob owns; nothing here is automatic, and nothing here may be skipped by
calling it a detail.

## 1. The placeholders (B1 and B2)

Two strings in this tree are deliberately wrong until Bob decides what they should say: `OWNER` (the
GitHub account) and the `@bob` npm scope. Everything below is checked by one command:

```bash
npm run check:placeholders
```

It prints every remaining site with a line number and exits non-zero while any is left, so "did we
remember the placeholders?" is a command rather than a memory. The 28 sites it reported on 2026-12-18 —
regenerate this table after any edit above it, because line numbers move:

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

### B2 — the GitHub owner

Replace `OWNER` with the real account in the four files that are edited by hand
(`.github/ISSUE_TEMPLATE/config.yml`, `package.json`, `README.md`, `README.zh-CN.md`), then:

```bash
node scripts/make-fixtures.mjs     # rewrites the six fixtures + manifest from one $schema constant
```

`docs/adding-a-scenario.md` and `docs/fixture-format.md` carry the same `$schema` string in their
examples and are edited by hand — they are documentation, and the generator does not own them.

### B1 — the npm scope

`@bob/codex-compat` cannot be published: the `@bob` scope belongs to an unrelated organisation, and the
unscoped name `codex-compat` is taken as well (both checked against the registry on 2026-12-18 — see
[DECISIONS.md](../DECISIONS.md)). Bob supplies either a scope he owns or a unique package name.

Then: `package.json` `name`, `package-lock.json` (regenerate rather than hand-edit), the three `npx`
lines in `README.md`, two in `README.zh-CN.md`, one in `docs/how-it-works.md`, one in
`.github/ISSUE_TEMPLATE/bug_report.yml`, plus the two prose mentions in `CHANGELOG.md` and
`DECISIONS.md` that record the collision.

Finish with `npm run check:placeholders` exiting 0. Until it does, the package is not publishable, and
`tests/release.test.ts` keeps proving that the gate still fails when it should.

## 2. Before pushing the repository

```bash
npm run verify                 # typecheck, lint, tests with coverage, build
npm run check:placeholders     # must reach 0 sites
npm run inventory              # the numbers the docs quote
git diff --exit-code examples/ # the sample reports still match the build
```

Nothing under `reports/` is committed (it is in `.gitignore`): it holds real-endpoint evidence, which
belongs to Bob's machine, not to the repository.

## 3. Then the release itself (B5)

- **B7 — the first version.** Recommended: `0.1.0`, a preview, because no assertion has been calibrated
  against a real gateway yet. Set `version` in `package.json` (and refresh the lock), and make the
  READMEs' preview block match. Deciding this late is cheap; deciding it twice is not.
- `npm publish --dry-run` first and read the file list: `dist`, `fixtures`, `docs`, both READMEs,
  `LICENSE`, `CHANGELOG.md`, `DECISIONS.md`, `ROADMAP.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`.
  `tests/`, `scripts/`, `examples/` and `reports/` are not published.
- Push the repository, wait for CI to go green **on GitHub** (the workflow has never run there — see
  §4), then tag and publish.
- GitHub Release notes come from this CHANGELOG's `[Unreleased]` section, with the `Pending` paragraph
  kept intact.

### What the tarball contains (measured 2026-08-18, `npm pack --dry-run`)

29 entries, **455,552 bytes packed / 1,700,298 bytes unpacked**, filename `bob-codex-compat-1.0.0.tgz`.
The name and the version come from `package.json`, so this table changes meaning at B1 and B7.

| Group | Entries | Notes |
| --- | --- | --- |
| `dist/` | 5 | `cli.js` 242 kB, `index.js` 219 kB, `index.d.ts` 60 kB, plus two source maps (486 + 434 kB) |
| `fixtures/` | 6 | the five scenario fixtures + `manifest.json` + `README.txt` |
| `docs/*.md` | 8 | every page under `docs/`; the glob is what ships, so a non-`.md` page would not |
| root documents | 9 | README (en + zh), CHANGELOG, DECISIONS, ROADMAP, CONTRIBUTING, CODE_OF_CONDUCT, LICENSE, package.json |

Not shipped, deliberately: `tests/`, `scripts/`, `examples/`, `.github/`, `reports/`, `node_modules/`.
Consequences worth knowing: the archived sample reports are repository-only, so a `--baseline` example in
the README names a path that only exists in a checkout; and the source maps ARE published, because the
findings of a diagnostic tool should be auditable. Re-read this table after `npm publish --dry-run` rather
than trusting it — `files` in `package.json` is the authority.

## 4. What must stay honest

These are the sentences that make the project credible, and every one of them is a claim a real run
would replace. None may be softened into a success:

- The real endpoint run has **not** happened: no assertion has met a real gateway, and the
  tested-endpoints table in both READMEs is empty on purpose.
- The real Codex CLI smoke run has **not** happened: `codex-smoke` is exercised against stub executables
  in tests only.
- CI has **not** run on GitHub: the workflow is committed and validated locally, and its badge is not
  evidence of anything yet.
- `CHANGELOG.md` keeps its `Pending` paragraph until a released version carries evidence.
- The verdict ceiling (`CODEX-READY` is never printed by a wire-only run) is a design promise, not a
  limitation to relax for a nicer-looking result.
- The placeholder gate is deliberately red today. `npm run verify` is green and this is not, and that is
  the correct state of an unpublished package with two open decisions.

## 5. Collecting real reports

`.github/ISSUE_TEMPLATE/endpoint-report.yml` is ready: it asks for the command, the anonymized JSON
report, the endpoint *class* (never the host), the gateway name and version, and four confirmation
checkboxes (no keys, no hostnames, permission to test, public evidence). A report that still contains a
key is closed rather than repaired.

The first real report is what turns the tested-endpoints table from an empty promise into a track
record, and it is also the only way the 58 assertion levels get calibrated against reality rather than
against the fixtures.
