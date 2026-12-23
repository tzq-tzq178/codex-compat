#!/usr/bin/env node
/*
 * GUI build — stage 2 (publishable server).
 *
 * WHY this exists: stage 1 (`build-gui.mjs`) produces the static D03 page under `gui/`,
 * which is not part of the npm tarball; the interactive server lives in `scripts/` and
 * imports `src/**` TypeScript, so neither one survives `npm publish`. A published package
 * therefore had no GUI at all — `npx codex-compat-cli gui` had nothing to run. This script
 * writes everything the server needs into `dist/`, where the tarball already keeps `dist/`:
 *
 *   dist/gui/server.js                       the server, bundled (no tsx, no node_modules)
 *   dist/gui/assets/css/*.css                the eight stylesheets, read at startup
 *   dist/gui/assets/r04/samples/*.json       the document-editor samples
 *   dist/gui/assets/r06/fixtures/*.json      the export-evidence fixture
 *   dist/gui/assets/d03/**                   the stage-1 static page, if it was built
 *
 * `dist/gui/server.js` resolves its own assets: it looks for an `assets/` directory next
 * to itself and falls back to the checkout paths, so the same file runs in both layouts.
 *
 * Usage: node scripts/build-gui-server.mjs        (npm run build:gui-server)
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(ROOT, 'dist', 'gui');
const ASSETS = join(OUT, 'assets');

const CSS_FILES = [
  'tokens.css',
  'components.css',
  'forms.css',
  'r01.css',
  'r02r03.css',
  'r04.css',
  'd04.css',
  'r06.css',
  'v5.css',
];

/** A key pasted into a page must never reach a build artefact; the same scan stage 1 runs. */
function scanForSecrets(text, where) {
  const patterns = [/\bsk-[A-Za-z0-9_-]{16,}/, /\bBearer\s+[A-Za-z0-9._-]{20,}/];
  for (const pattern of patterns) {
    if (pattern.test(text)) throw new Error(`${where} looks like it contains a credential`);
  }
}

async function bundleServer() {
  const esbuild = await import('esbuild');
  const entry = join(ROOT, 'scripts', 'gui-run.mjs');
  const outfile = join(OUT, 'server.js');
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node20'],
    // No `banner`: `scripts/gui-run.mjs` already starts with a shebang and esbuild carries
    // it to line 1 of the output. Adding a second one puts `#!` on line 2, and node only
    // accepts a shebang on the first line — the duplicate makes the bundle a syntax error.
    // (0.1.x shipped exactly that bug on dist/cli.js once; see tsup.config.ts.)
    external: [],
    logLevel: 'warning',
    metafile: false,
  });
  return outfile;
}

function copyChmod(from, to) {
  cpSync(from, to, { recursive: true });
}

function build() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(ASSETS, 'css'), { recursive: true });

  for (const name of CSS_FILES) {
    const source = join(ROOT, 'src', 'gui', 'shared', name);
    if (!existsSync(source)) throw new Error(`missing stylesheet: ${name}`);
    const body = readFileSync(source, 'utf8');
    scanForSecrets(body, `src/gui/shared/${name}`);
    writeFileSync(join(ASSETS, 'css', name), body, 'utf8');
  }

  const r04Samples = join(ROOT, 'src', 'gui', 'r04', 'samples');
  mkdirSync(join(ASSETS, 'r04'), { recursive: true });
  copyChmod(r04Samples, join(ASSETS, 'r04', 'samples'));

  const r06Fixture = join(ROOT, 'src', 'gui', 'r06', 'fixtures');
  mkdirSync(join(ASSETS, 'r06'), { recursive: true });
  copyChmod(r06Fixture, join(ASSETS, 'r06', 'fixtures'));

  // Stage 1 is optional here: a checkout that never ran `npm run build:gui` still gets a
  // working server (the /d03 route answers with the "not built yet" notice), while a
  // package built by `npm run build` carries the static page.
  const d03 = join(ROOT, 'gui', 'd03');
  const d03Built = existsSync(join(d03, 'index.html'));
  if (d03Built) copyChmod(d03, join(ASSETS, 'd03'));

  return { d03Built };
}

async function main() {
  const { d03Built } = build();
  const outfile = await bundleServer();
  const size = readFileSync(outfile).length;
  const assets = readdirSync(ASSETS);
  process.stdout.write(
    [
      `dist/gui/server.js ${size} bytes`,
      `dist/gui/assets/${assets.join(', ')}`,
      d03Built ? 'static D03 page copied from gui/d03' : 'static D03 page not built (run npm run build:gui)',
      '',
    ].join('\n'),
  );
}

await main();
