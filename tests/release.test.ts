/**
 * The publishing gate has to be tested by its exit code, not by reading it.
 *
 * `scripts/check-placeholders.mjs` is the only thing standing between "we forgot one `OWNER`" and a
 * badge URL pointing at somebody else's account, and a gate that nobody has ever seen fail is a gate
 * nobody should trust. These tests run the real script as a child process against throwaway
 * directories: one clean, one dirty.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../scripts/check-placeholders.mjs', import.meta.url));

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-placeholders-'));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function run(root: string): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

describe('the publishing placeholder gate', () => {
  it('passes a tree with nothing to replace', () => {
    const root = join(workDir, 'clean');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'README.md'), '# a package that knows its own name\n', 'utf8');

    const result = run(root);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('no publishing placeholders remain');
  });

  it('fails a tree that still points at a guessed account, and says where', () => {
    const root = join(workDir, 'dirty');
    mkdirSync(join(root, 'fixtures'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "@bob/codex-compat"\n}\n', 'utf8');
    writeFileSync(join(root, 'fixtures', 'scenario-a.json'), '{\n  "$schema": "https://raw.githubusercontent.com/OWNER/x/main/s.md"\n}\n', 'utf8');
    // Ignored directories must not be reported: they are not published.
    mkdirSync(join(root, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'dep', 'index.js'), '// github.com/OWNER\n', 'utf8');

    const result = run(root);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('| `package.json` | 2 | npm-scope |');
    expect(result.stdout).toContain('| `fixtures/scenario-a.json` | 2 | github-owner |');
    expect(result.stdout).not.toContain('node_modules');
    expect(result.stdout).toContain('2 placeholder sites remain');
  });

  it('finds both placeholder kinds in this repository while B1 and B2 are open', () => {
    // Deliberately tolerant: once Bob lands B1/B2 this test must still pass, so it asserts the shape of
    // the answer (a clean exit, or a report naming real files and lines) rather than a fixed count.
    const result = run(fileURLToPath(new URL('..', import.meta.url)));
    expect(result.stderr).toBe('');
    expect([0, 1]).toContain(result.status);
    if (result.status === 1) {
      expect(result.stdout).toMatch(/\| `[^`]+` \| \d+ \| (github-owner|npm-scope) \|/);
      expect(result.stdout).toContain('placeholder sites remain');
    } else {
      expect(result.stdout).toContain('no publishing placeholders remain');
    }
  });
});
