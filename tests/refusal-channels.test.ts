/**
 * The refusal, as seen by every channel (B1 全渠道).
 *
 * A rejected credential has to produce one reading, not four. The terminal, the JSON, the
 * Markdown and the HTML report all have to say "no verdict" and none of them may carry a
 * rung, a ceiling, a completeness note or a recommendation — a reader who only opens the
 * HTML file must reach the same conclusion as the person watching the terminal.
 *
 * The second case is the shape the earlier round missed: a 401 whose body never arrives
 * (the gateway answers and drops the connection). The status is still in the capture, so
 * the run must refuse and exit 2 instead of spending its budget and reporting a rung.
 */
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-refusal-'));
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

const FAST = ['--timeout', '2500', '--idle-timeout', '2500', '--max-requests', '6'];

/** The sentences a refusal exists to prevent, in any channel. */
const BANNED = [
  'NOT-READY',
  'protocolCeiling',
  'evidenceCeiling',
  'completenessNote',
  'fixId',
  'Suggested fixes',
  'F-V1-RESPONSES-ROUTE',
  'F-ENDPOINT-BASE-URL',
  'F-ERROR-SHAPE-INCONSISTENT',
];

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'cli.ts'), ...args], {
      cwd: REPO,
      env: { ...process.env, CODEX_COMPAT_REFUSAL_KEY: 'sentinel-not-a-real-key' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

let authPort = 0;
let cuttingPort = 0;
let cuttingRequests = 0;
const servers: Server[] = [];

beforeAll(async () => {
  // Answers 401 to everything, with a complete body.
  const authServer = createServer((request, response) => {
    request.resume();
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'invalid api key' } }));
  });
  // Answers 401 and cuts the connection mid-body: the status is seen, the body is not.
  const cuttingServer = createServer((request, response) => {
    cuttingRequests += 1;
    request.resume();
    response.writeHead(401, { 'content-type': 'application/json', connection: 'close' });
    response.write('{"error":{"message":"invalid api key"');
    setTimeout(() => response.socket?.destroy(), 60);
  });
  servers.push(authServer, cuttingServer);
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.listen(0, '127.0.0.1', () => resolve());
        }),
    ),
  );
  authPort = (authServer.address() as { port: number }).port;
  cuttingPort = (cuttingServer.address() as { port: number }).port;
});

afterAll(() => {
  for (const server of servers) server.close();
});

describe('a refused run reads the same in every channel', () => {
  it('prints no rung, no ceiling and no recommendation in stdout, JSON, markdown or HTML', async () => {
    const outDir = join(workDir, 'channels');
    const result = await runCli([
      'check',
      '--base-url',
      `http://127.0.0.1:${authPort}/v1`,
      '--model',
      'sentinel-model',
      '--api-key-env',
      'CODEX_COMPAT_REFUSAL_KEY',
      '--only',
      'a',
      '--format',
      'terminal,json,md,html',
      '--out',
      outDir,
      ...FAST,
    ]);

    expect(result.code).toBe(2);
    expect(result.stdout).toContain('NO VERDICT');

    const files = readdirSync(outDir).map((name) => join(outDir, name));
    const json = files.find((path) => path.endsWith('.json'));
    const markdown = files.find((path) => path.endsWith('.md'));
    const html = files.find((path) => path.endsWith('.html'));
    expect(json).toBeDefined();
    expect(markdown).toBeDefined();
    expect(html).toBeDefined();

    const channels: [string, string][] = [
      ['terminal', result.stdout],
      ['json', readFileSync(json as string, 'utf8')],
      ['markdown', readFileSync(markdown as string, 'utf8')],
      ['html', readFileSync(html as string, 'utf8')],
    ];
    for (const [name, text] of channels) {
      for (const banned of BANNED) {
        expect(text.includes(banned), `${name} carries "${banned}"`).toBe(false);
      }
    }

    const document = JSON.parse(readFileSync(json as string, 'utf8')) as {
      verdict: { finalState: string; refusal: { status: number; note: string } | null; level?: string };
    };
    expect(document.verdict.finalState).toBe('refused');
    expect(document.verdict.refusal?.status).toBe(401);
    expect(document.verdict.level).toBeUndefined();
    // The refusal itself is stated in every document, so "no rung" is not mistaken for silence:
    // the two human channels print the label, and the JSON carries the same sentence plus the state.
    expect(result.stdout.toUpperCase()).toContain('NO VERDICT');
    for (const [name, text] of channels.filter(([channel]) => channel === 'markdown' || channel === 'html')) {
      expect(text.toLowerCase(), `${name} must say what happened`).toContain('no verdict');
    }
    expect(readFileSync(json as string, 'utf8')).toContain('the credential was rejected');
  });
});

describe('a 401 whose body never arrives still refuses', () => {
  it('keeps the capture status, exits 2 and spends one request', async () => {
    cuttingRequests = 0;
    const outDir = join(workDir, 'cutting');
    const result = await runCli([
      'check',
      '--base-url',
      `http://127.0.0.1:${cuttingPort}/v1`,
      '--model',
      'sentinel-model',
      '--api-key-env',
      'CODEX_COMPAT_REFUSAL_KEY',
      '--only',
      'a',
      '--format',
      'terminal,json',
      '--out',
      outDir,
      ...FAST,
    ]);

    expect(result.code).toBe(2);
    expect(result.stdout).toContain('NO VERDICT');
    expect(result.stdout).not.toContain('NOT-READY');
    // One request was spent before the run noticed: the credential is rejected for every
    // later scenario too, so the run stops rather than repeating the same answer.
    expect(cuttingRequests).toBe(1);

    const path = readdirSync(outDir)
      .map((name) => join(outDir, name))
      .find((candidate) => candidate.endsWith('.json'));
    const document = JSON.parse(readFileSync(path as string, 'utf8')) as {
      verdict: { finalState: string; refusal: { status: number } | null };
      counters: { requests: number };
    };
    expect(document.verdict.finalState).toBe('refused');
    expect(document.verdict.refusal?.status).toBe(401);
    expect(document.counters.requests).toBeLessThanOrEqual(2);
  });
});
