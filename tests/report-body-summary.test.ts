/**
 * §2.5 of the second segment: a report carries one redacted line of the response body by
 * default.
 *
 * The read facts (bytes, incomplete) already reached every channel, but they answer "how much
 * arrived", not "what did the gateway say" — and "what did the gateway say" is the sentence a
 * reader needs when a run fails on a 500 with an error message in the body. The line is one
 * line, it is redacted like every other free text in the report, and it never replaces the
 * opt-in `--include-raw-snippets` excerpt.
 *
 * The stub is a real socket because the summary is cut from the read the runner actually did:
 * a fabricated body would not prove the redactor ran over it.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { main } from '../src/cli.js';
import { renderHtml, renderJson, renderMarkdown, renderTerminal } from '../src/report/index.js';
import type { AssertionResult, ReportEnvelope } from '../src/types.js';

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-body-summary-'));
process.env.CC_BODY_SUMMARY_KEY = 'sentinel-not-a-real-key';

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function listenWith(status: number, body: string): Promise<{ origin: string }> {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { origin: `http://127.0.0.1:${port}` };
}

async function runAgainst(origin: string, dir: string): Promise<ReportEnvelope> {
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  let complaints = '';
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => {
    complaints += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  let code = 0;
  try {
    code = await main([
      'check',
      '--base-url',
      `${origin}/v1`,
      '--model',
      'zen',
      '--allow-private',
      '--api-key-env',
      'CC_BODY_SUMMARY_KEY',
      '--only',
      'e',
      '--format',
      'json',
      '--out',
      dir,
      '--quiet',
    ]);
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
  /*
   * The run writes `<out>/codex-compat-report.json` unless --out-base overrides the stem, so
   * the envelope is located by the one JSON file in the directory rather than by a fixed name.
   */
  const candidate = readdirSync(dir)
    .map((name) => join(dir, name))
    .find((path) => path.endsWith('.json'));
  if (candidate === undefined) {
    throw new Error(
      `no report written; exit ${code}; entries: ${readdirSync(dir).join(',')}; stderr: ${complaints.slice(0, 800)}`,
    );
  }
  return JSON.parse(readFileSync(candidate, 'utf8')) as ReportEnvelope;
}

function channels(envelope: ReportEnvelope): Record<string, string> {
  return {
    json: renderJson(envelope),
    markdown: renderMarkdown(envelope),
    html: renderHtml(envelope),
    terminal: renderTerminal(envelope, { color: false }),
  };
}

describe('§2.5 the report carries one redacted line of the body', () => {
  it('summarises the body of a failing exchange, redacted, in all four channels', async () => {
    const endpoint = await listenWith(500, '{"error":{"message":"upstream exploded"}}');
    const envelope = await runAgainst(endpoint.origin, join(workDir, 'summary'));

    const row = envelope.assertions.find(
      (assertion): assertion is AssertionResult & { responseBodySummary: string } =>
        assertion.status === 'fail' && assertion.responseBodySummary !== undefined,
    );
    expect(row).toBeDefined();
    expect(row?.responseBodySummary).toContain('upstream exploded');
    expect(row?.responseBodySummary).not.toContain('\n');
    expect(row?.responseBodySummary?.length).toBeLessThanOrEqual(200);

    for (const [name, text] of Object.entries(channels(envelope))) {
      expect(text, name).toContain('upstream exploded');
    }
  });

  it('redacts a credential that appears inside the body', async () => {
    const endpoint = await listenWith(500, '{"error":{"message":"rejected key sentinel-not-a-real-key"}}');
    const envelope = await runAgainst(endpoint.origin, join(workDir, 'redacted'));
    const row = envelope.assertions.find(
      (assertion) => assertion.status === 'fail' && assertion.responseBodySummary !== undefined,
    );
    expect(row, 'a summary line exists even when the credential inside it must be redacted').toBeDefined();
    expect(row?.responseBodySummary).toContain('rejected key');
    expect(row?.responseBodySummary).not.toContain('sentinel-not-a-real-key');
    for (const [name, text] of Object.entries(channels(envelope))) {
      expect(text, name).not.toContain('sentinel-not-a-real-key');
    }
  });

  it('adds no summary line when the body was empty', async () => {
    const endpoint = await listenWith(204, '');
    const envelope = await runAgainst(endpoint.origin, join(workDir, 'empty'));
    expect(envelope.assertions.every((assertion) => assertion.responseBodySummary === undefined)).toBe(true);
  });
});
