import { describe, expect, it } from 'vitest';

import { EXIT_OK, main } from '../src/cli.js';

/**
 * 0.1.4 group 4 (BUGHUNT): stdout is a contract, not a scrapbook.
 *
 * A JSON run is consumed by `| jq`, by a CI step, by anything that parses the
 * stream — so when `json` is the format that was asked for, stdout has to carry
 * exactly that document and nothing else. Progress, notes and the quiet summary
 * are diagnostics and belong on stderr, where a reader can still see them without
 * stepping on the payload.
 */
async function runCapturing(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const realOut = process.stdout.write;
  const realErr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  process.exitCode = undefined;
  try {
    return { code: await main(argv), stdout, stderr };
  } finally {
    process.stdout.write = realOut;
    process.stderr.write = realErr;
  }
}

describe('stdout carries the result, stderr carries the progress', () => {
  it('leaves stdout parseable as exactly one JSON document', async () => {
    const { code, stdout, stderr } = await runCapturing(['check', '--mock', 'pass', '--quiet', '--format', 'json']);

    expect(code).toBe(EXIT_OK);
    const parsed = JSON.parse(stdout) as { tool: { name: string; version: string }; verdict: { level: string } };
    expect(parsed.tool.name).toBe('codex-compat');
    expect(parsed.verdict.level).toBe('RESPONSES-COMPATIBLE');
    // The quiet summary is a diagnostic: on stdout it would be a second document after the JSON.
    expect(stdout).not.toContain('assertions,');
    expect(stderr).toContain('assertions,');
  });

  it('keeps the scenario progress off stdout when the terminal report is requested', async () => {
    const { code, stdout, stderr } = await runCapturing(['check', '--mock', 'pass', '--format', 'terminal']);

    expect(code).toBe(EXIT_OK);
    expect(stdout).toContain('VERDICT');
    expect(stdout).not.toContain('request(s))\n  b');
    expect(stderr).toContain('pass (');
  });
});
