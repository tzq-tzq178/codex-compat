/**
 * The zero-config path.
 *
 * `codex-compat` with no arguments replays the suite against the bundled mock,
 * which is the first command in the README — so what that command prints is the
 * product's first impression, and the one thing it must never do is let a reader
 * mistake a fixture verdict for a statement about their own gateway.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { EXIT_BELOW_FLOOR, EXIT_OK, main } from '../src/cli.js';
import { MOCK_BANNER_HEADLINE } from '../src/report/shared.js';

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-demo-'));

interface CliRun {
  readonly code: number;
  readonly stdout: string;
}

/** Run the CLI in-process, capturing what a user would have seen on stdout. */
async function runCli(argv: string[]): Promise<CliRun> {
  const chunks: string[] = [];
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  process.stdout.write = ((chunk: unknown): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((): boolean => true) as typeof process.stderr.write;
  try {
    return { code: await main(argv), stdout: chunks.join('') };
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
  }
}

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('zero-config first run', () => {
  it('replays the mock suite when it is given no arguments at all', async () => {
    const { code, stdout } = await runCli([]);
    expect(code).toBe(EXIT_OK);
    expect(stdout).toContain('RESPONSES-COMPATIBLE');
    expect(stdout).toContain('bundled fake endpoint');
  });

  it('leads the report with the offline-demo banner, before the tool header', async () => {
    const { stdout } = await runCli([]);
    const lines = stdout.split('\n');
    const banner = lines.findIndex((line) => line.includes(MOCK_BANNER_HEADLINE));
    const header = lines.findIndex((line) => /^codex-compat\s+\d/.test(line.trim()));
    // The CLI prints its own "note:" lines before the report; the banner is the
    // first thing the report itself says, and it comes before the version header.
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(header).toBeGreaterThan(banner);
    expect(lines[banner]).toContain('not a real gateway');
  });

  it('carries the banner into markdown and html, and the mode into json', async () => {
    const dir = join(workDir, 'formats');
    const { code } = await runCli([
      'check',
      '--mock',
      'pass',
      '--format',
      'md,html,json',
      '--out',
      dir,
      '--out-base',
      'demo',
      '--quiet',
    ]);
    expect(code).toBe(EXIT_OK);
    expect(readFileSync(join(dir, 'demo.md'), 'utf8')).toContain(MOCK_BANNER_HEADLINE);
    expect(readFileSync(join(dir, 'demo.html'), 'utf8')).toContain('mock-banner');
    const json = JSON.parse(readFileSync(join(dir, 'demo.json'), 'utf8')) as { mode?: string };
    expect(json.mode).toBe('mock');
  });

  it('says nothing about demos when it was pointed at a real URL', async () => {
    const dir = join(workDir, 'live');
    // Scope-1: a live run needs a usable credential before it reads anything else. This case is
    // about demo wording, so it names a set variable instead of exercising credential handling.
    process.env.CODEX_COMPAT_LIVE_KEY = 'sentinel-not-a-real-key';
    const { code, stdout } = await runCli([
      'check',
      '--base-url',
      'http://127.0.0.1:1',
      '--api-key-env',
      'CODEX_COMPAT_LIVE_KEY',
      '--timeout',
      '500',
      '--format',
      'md',
      '--out',
      dir,
      '--out-base',
      'live',
    ]);
    expect(code).toBe(EXIT_BELOW_FLOOR);
    expect(stdout).not.toContain(MOCK_BANNER_HEADLINE);
    expect(readFileSync(join(dir, 'live.md'), 'utf8')).not.toContain(MOCK_BANNER_HEADLINE);
    expect(existsSync(join(dir, 'live.md'))).toBe(true);
  });
});
