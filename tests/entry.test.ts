/**
 * `npx codex-compat-cli` has to do something.
 *
 * The published 0.1.0 shipped a bin whose entry-point guard compared the argv path
 * against Node's resolved module path. npm installs the bin as a **symlink** and
 * Node resolves the module's own URL through it, so on Linux the two never matched,
 * `main` never ran, and the CLI exited 0 printing nothing at all — the quietest
 * possible failure. `node dist/cli.js` worked, which is exactly why the rest of this
 * suite was green while the package npm actually served was dead. A test has to
 * start the entry point the way npx does, through a link, or it cannot see this.
 */
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-entry-'));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

/**
 * Reach the source file through a linked directory, the way `node_modules/.bin`
 * reaches `dist/cli.js`: a symlink on POSIX, a junction on Windows (which needs no
 * privilege, unlike a file symlink there). Created once — the three tests share it.
 */
let cachedLink: string | undefined;

function linkedPath(): string {
  if (cachedLink === undefined) {
    const linkRoot = join(workDir, 'linked-root');
    symlinkSync(projectRoot, linkRoot, process.platform === 'win32' ? 'junction' : 'dir');
    cachedLink = join(linkRoot, 'src', 'cli.ts');
  }
  return cachedLink;
}

/**
 * Run the entry point as a child process. `--import tsx` compiles the TypeScript on
 * the spot — the loader is resolved from the working directory, so the child runs
 * from the repository root while the *script* path stays the linked one.
 */
function run(script: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', script, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const TIMEOUT = 30_000;

describe('the entry point behind a link', () => {
  it(
    'prints a verdict and exits 0 when started through a symlink',
    () => {
      const result = run(linkedPath(), ['check', '--mock', 'pass', '--format', 'terminal']);

      // The failing shape was empty output with exit 0, so a non-empty report on stdout is the point.
      // Progress and notes belong on stderr now (0.1.4 group 4): stdout is the result stream, and
      // both halves are asserted so a regression that swaps them fails here.
      expect(result.status).toBe(0);
      expect(result.stdout.trim().length).toBeGreaterThan(0);
      expect(result.stdout).toContain('RESPONSES-COMPATIBLE');
      expect(result.stdout).not.toContain('note:');
      expect(result.stderr).toContain('note:');
    },
    TIMEOUT,
  );

  it(
    'keeps the exit-code contract through the link too',
    () => {
      const result = run(linkedPath(), ['check', '--mock', 'fail-no-tools', '--format', 'terminal']);

      expect(result.status).toBe(1);
      expect(result.stdout).toContain('NOT-READY');
    },
    TIMEOUT,
  );

  it(
    'still runs the zero-config demo through the link',
    () => {
      const result = run(linkedPath(), []);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('RESPONSES-COMPATIBLE');
    },
    TIMEOUT,
  );
});
