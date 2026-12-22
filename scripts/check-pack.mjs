#!/usr/bin/env node
/**
 * The tarball npm would upload is the package this repository validated.
 *
 * `files` in `package.json` is the authority for what ships, and it is easy to get
 * wrong in a way `npm run verify` cannot see: a directory that should stay local
 * gets added, a `dist/` entry is forgotten so the published package has no CLI,
 * or the `bin` loses its executable bit. None of those break a test — they break
 * `npx codex-compat-cli` for somebody else, after the upload.
 *
 * So this script packs the tree the way npm would (`npm pack --dry-run --json`),
 * reads the file list out of the result, and checks the invariants the release
 * checklist documents. It never writes a tarball and never touches the registry.
 *
 * Usage: node scripts/check-pack.mjs [--root <dir>]
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Files every release must contain, and why each one matters. */
const REQUIRED = [
  ['dist/cli.js', 'the bin the package advertises'],
  ['dist/index.js', 'the library entry `exports` promises'],
  ['dist/index.d.ts', 'the types `exports` promises'],
  ['dist/gui/server.js', 'the GUI server `codex-compat gui` starts'],
  ['dist/gui/assets/css/tokens.css', 'the stylesheet the server inlines at startup'],
  ['dist/gui/assets/css/components.css', 'the component stylesheet'],
  ['dist/gui/assets/css/forms.css', 'the form stylesheet'],
  ['dist/gui/assets/d03/index.html', 'the static result page served at /d03'],
  ['dist/gui/assets/r06/fixtures/export-evidence.json', 'the export page fixture'],
  ['fixtures/manifest.json', 'the fixture manifest the scenarios load'],
  ['package.json', 'the metadata npm publishes'],
  ['README.md', 'the English page npx users land on'],
  ['README.zh-CN.md', 'the Chinese page'],
  ['CHANGELOG.md', 'what changed, shipped with the version'],
  ['DECISIONS.md', 'why the tool behaves the way it does'],
  ['LICENSE', 'MIT, as package.json declares'],
];

/** Path prefixes that must never ship: local evidence, sources, or build inputs. */
const FORBIDDEN = [
  'src/',
  'tests/',
  'scripts/',
  'examples/',
  'reports/',
  'coverage/',
  '.github/',
  'node_modules/',
];

/**
 * The GUI ships as a bundled server plus assets, and a bundle is exactly where a machine
 * path or a test key hides: it inlines whatever the build read. Both are checked on the
 * bytes that would be uploaded, not on the sources they came from.
 */
const FORBIDDEN_IN_GUI = [
  [/[A-Za-z]:\\Users\\/, 'a Windows user path'],
  [/\/Users\/[A-Za-z0-9._-]+\//, 'a macOS user path'],
  [/\bhome\/[A-Za-z0-9._-]+\/(?!\.)/, 'a Linux home path'],
  [/\bsk-[A-Za-z0-9_-]{16,}/, 'something shaped like an API key'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, 'something shaped like a GitHub token'],
  [/BEGIN [A-Z ]*PRIVATE KEY/, 'a private key'],
];

/** How many `docs/*.md` pages the release checklist promises. */
const MIN_DOCS = 5;

const invokedDirectly = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (invokedDirectly) {
  const at = process.argv.indexOf('--root');
  const root = at === -1 ? fileURLToPath(new URL('..', import.meta.url)) : process.argv[at + 1];

  const source = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

  let packed;
  try {
    // Windows cannot spawn `npm` without a shell: it is `npm.cmd` there, and Node refuses
    // to spawn a `.cmd` directly. The arguments are fixed strings, so a shell is safe here.
    const result = spawnSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: root,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`npm pack exited ${result.status}: ${(result.stderr ?? '').trim()}`);
    const parsed = JSON.parse(result.stdout);
    packed = Array.isArray(parsed) ? parsed[0] : parsed;
  } catch (error) {
    console.error(`cannot inspect the tarball: ${error.message}`);
    console.error(`run \`npm pack --dry-run --json\` in ${root} to see why`);
    process.exit(2);
  }

  const files = packed?.files;
  if (!Array.isArray(files) || files.length === 0) {
    // Guessing here would turn a broken measurement into a green gate.
    console.error(`npm returned no file list for ${packed?.filename ?? 'the tarball'}; nothing was checked`);
    process.exit(2);
  }

  const paths = files.map((entry) => String(entry.path).split('\\').join('/'));
  const problems = [];

  for (const [path, why] of REQUIRED) {
    if (!paths.includes(path)) problems.push(`missing ${path} — ${why}`);
  }

  for (const path of paths) {
    const hit = FORBIDDEN.find((prefix) => path.startsWith(prefix));
    if (hit) problems.push(`ships ${path} — ${hit} must stay out of the tarball`);
  }

  const docs = paths.filter((path) => path.startsWith('docs/') && path.endsWith('.md'));
  if (docs.length < MIN_DOCS) {
    problems.push(`ships ${docs.length} docs/*.md page(s), expected at least ${MIN_DOCS}`);
  }

  // The GUI runtime has to be usable from the tarball alone: the server bundle must not
  // import a devDependency, and it must not carry a path or a key from this machine.
  const guiFiles = paths.filter((path) => path.startsWith('dist/gui/'));
  if (guiFiles.length === 0) {
    problems.push('ships no dist/gui/ file — `codex-compat gui` would have nothing to start');
  }
  for (const path of guiFiles) {
    if (!/\.(js|css|json|html)$/.test(path)) continue;
    let text = '';
    try {
      text = readFileSync(join(root, path), 'utf8');
    } catch (error) {
      problems.push(`cannot read ${path} to scan it: ${error.message}`);
      continue;
    }
    for (const [pattern, what] of FORBIDDEN_IN_GUI) {
      if (pattern.test(text)) problems.push(`${path} contains ${what}`);
    }
    if (/(?:from|require\s*\()\s*["']tsx["']/.test(text) && path.endsWith('server.js')) {
      // The dev loader may only appear in the CLI's checkout fallback, never as an import
      // in the bundle the package runs: `tsx` is a devDependency and `npx` installs none.
      problems.push(`${path} imports tsx — the packaged server must not need the dev loader`);
    }
  }

  const binPath = source.bin ? Object.values(source.bin)[0]?.replace(/^\.\//, '') : undefined;
  const binEntry = binPath ? files.find((entry) => String(entry.path).split('\\').join('/') === binPath) : undefined;
  if (!binEntry) {
    problems.push(`the bin target ${binPath ?? '(unset)'} is not in the tarball`);
  } else {
    // The recorded mode is not the deciding factor: npm links bin targets and makes them
    // executable at install time, and Windows cannot even report a POSIX mode here (it
    // reads back as 0). The shebang is the part this script can measure, and it is the
    // part that decides whether `npx` can run the file at all.
    let firstLine = '';
    try {
      firstLine = readFileSync(join(root, binPath), 'utf8').split(/\r?\n/, 1)[0];
    } catch (error) {
      problems.push(`cannot read ${binPath} to check its shebang: ${error.message}`);
    }
    if (firstLine && !firstLine.startsWith('#!')) {
      problems.push(`${binPath} does not start with a shebang — npx cannot execute it`);
    }
    console.log(`  ${binPath}: mode recorded as ${Number(binEntry.mode).toString(8)}, shebang ${firstLine.startsWith('#!') ? 'present' : 'MISSING'}`);
  }

  if (packed.name !== source.name || packed.version !== source.version) {
    problems.push(`the tarball is ${packed.name}@${packed.version}, package.json says ${source.name}@${source.version}`);
  }

  if (problems.length > 0) {
    for (const problem of problems) console.log(`- ${problem}`);
    console.log(`\n${problems.length} packaging problem(s); the release checklist documents what each entry should be.`);
    process.exit(1);
  }

  console.log(
    `${packed.filename}: ${files.length} entries, ${packed.size} bytes packed, ${packed.unpackedSize} bytes unpacked; ` +
      `${docs.length} docs/*.md pages, bin ${binPath} present with its shebang, no local evidence shipped.`,
  );
}
