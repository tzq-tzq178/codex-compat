/**
 * ST matrix for the preview → execute consistency protocol of POST /init/:runId/apply.
 *
 * The defect this pins down: POST used to rebuild the plan and compare it with itself, so the
 * stale check always passed and the operator's confirmed plan (P0) was never the baseline. Now:
 *  - the preview issues a signed plan token carrying the semantic fingerprint of P0;
 *  - POST resolves P0 from that token, rebuilds P1 from current state, and compares P0 with P1;
 *  - a relevant change refuses with 409 STALE_PLAN and zero side effects;
 *  - an irrelevant change or a non-semantic change (mtime) still applies once.
 *
 * Every route-level case enters through real HTTP: GET preview → HTTP state change → POST apply.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCodexInit, planCodexInit, type CodexConfigLocation } from '../src/codex-config/init.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const BASE_TEXT = '# operator settings\napproval_policy = "on-request"\n';
const INPUT = {
  baseUrl: 'http://127.0.0.1:8790/v1',
  model: 'gpt-5-codex',
  keyEnv: 'MY_GATEWAY_KEY',
  verdictLevel: 'RESPONSES-COMPATIBLE',
};

interface Gui {
  base: string;
  proc: ChildProcess;
}

function fakeReport(): Record<string, unknown> {
  const levels = ['a', 'b', 'c', 'd'];
  return {
    schemaVersion: '1.0',
    tool: { name: 'codex-compat', version: '0.4.0' },
    generatedAt: '2026-12-23T10:00:00.000Z',
    model: 'gpt-5-codex',
    mode: 'live',
    endpoint: {
      baseUrl: 'http://127.0.0.1:8790/v1',
      responsesUrl: 'http://127.0.0.1:8790/v1/responses',
      display: 'http://127.0.0.1:8790/v1/responses',
      hostKind: 'loopback-http',
    },
    verdict: {
      level: 'RESPONSES-COMPATIBLE',
      incomplete: false,
      source: 'live',
      realCliTested: false,
      criticalFailures: [],
      warnings: 0,
    },
    scenarios: levels.map((id) => ({ id, title: id, status: 'pass', requests: 1 })),
    assertions: levels.map((scenario) => ({
      id: `X-${scenario}`,
      scenario,
      name: `scenario ${scenario}`,
      level: 'critical',
      status: 'pass',
      expected: 'pass',
      actual: 'pass',
      evidence: 'mock',
    })),
    fixes: [],
    scope: {
      endpointType: 'loopback-http',
      tested: levels,
      notTested: [],
      cliSmoke: { attempted: false, ok: false, cliVersion: null },
    },
    counters: {},
  };
}

function seedRun(root: string, runId: string, model = 'gpt-5-codex'): { recordPath: string } {
  const runDir = join(root, runId);
  mkdirSync(runDir, { recursive: true });
  const reportPath = join(runDir, 'codex-compat-report.json');
  const recordPath = join(runDir, 'run.json');
  writeFileSync(reportPath, JSON.stringify(fakeReport(), null, 2), 'utf8');
  writeFileSync(
    recordPath,
    JSON.stringify(
      {
        runId,
        state: 'completed',
        mode: 'real',
        startedAt: '2026-12-23T10:00:00.000Z',
        endedAt: '2026-12-23T10:01:00.000Z',
        notes: [],
        reportPath,
        config: { baseUrl: 'http://127.0.0.1:8790/v1', model, apiKeyEnv: 'MY_GATEWAY_KEY' },
      },
      null,
      2,
    ),
    'utf8',
  );
  return { recordPath };
}

async function startGui(env: Record<string, string>): Promise<Gui> {
  const proc = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('gui-run never printed GUI_PORT')), 90_000);
    proc.stdout?.on('data', (chunk: Buffer) => {
      const match = /GUI_PORT=(\d+)/.exec(String(chunk));
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    proc.on('exit', (code) => reject(new Error(`gui-run exited early: ${String(code)}`)));
  });
  return { base: `http://127.0.0.1:${port}`, proc };
}

interface ApplyResult {
  status: number;
  code: string | null;
  html: string;
}

describe('ST matrix: POST /init/:runId/apply binds to the confirmed preview plan', { timeout: 240_000 }, () => {
  let gui: Gui;
  let root = '';
  let codexHome = '';
  let configPath = '';

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-st-runs-'));
    codexHome = mkdtempSync(join(tmpdir(), 'cc-st-codex-'));
    configPath = join(codexHome, 'config.toml');
    gui = await startGui({ GUI_REPORT_ROOT: root, CODEX_HOME: codexHome });
  }, 120_000);

  afterAll(() => {
    gui?.proc.kill();
    rmSync(root, { recursive: true, force: true });
    rmSync(codexHome, { recursive: true, force: true });
  });

  /** Wipe every file the previous test left in CODEX_HOME, then set the target to `text`. */
  function resetConfig(text: string | null): void {
    for (const name of readdirSync(codexHome)) {
      rmSync(join(codexHome, name), { recursive: true, force: true });
    }
    if (text !== null) writeFileSync(configPath, text, 'utf8');
  }

  function backups(): string[] {
    return readdirSync(codexHome)
      .filter((name) => name.startsWith('config.toml.bak-'))
      .sort();
  }

  function tempLeftovers(): string[] {
    return readdirSync(codexHome).filter(
      (name) => name.startsWith('config.toml.codex-compat-') && name.endsWith('.tmp'),
    );
  }

  async function preview(runId: string): Promise<{ html: string; token: string }> {
    const response = await fetch(`${gui.base}/init/${runId}`);
    const html = await response.text();
    const token = /name="planToken"[^>]*value="([^"]+)"/.exec(html)?.[1] ?? '';
    return { html, token };
  }

  async function apply(runId: string, token: string | null): Promise<ApplyResult> {
    const body = await adminForm(gui.base, token === null ? {} : { planToken: token });
    const response = await fetch(`${gui.base}/init/${runId}/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    return {
      status: response.status,
      code: response.headers.get('x-codex-compat-error'),
      html: await response.text(),
    };
  }

  it('ST-01: a confirmed preview with no state change applies once and keeps a backup', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st01');
    const { token } = await preview('st01');
    expect(token).not.toBe('');
    const result = await apply('st01', token);
    expect(result.status).toBe(200);
    expect(result.code).toBeNull();
    expect(result.html).toContain('id="initApplied"');
    const written = readFileSync(configPath, 'utf8');
    expect(written).toContain('model = "gpt-5-codex"');
    expect(written).toContain('approval_policy = "on-request"');
    expect(written.match(/\[model_providers\.codex-compat\]/g)?.length).toBe(1);
    expect(backups().length).toBe(1);
    expect(readFileSync(join(codexHome, backups()[0] ?? ''), 'utf8')).toBe(BASE_TEXT);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-02: a relevant edit after preview refuses with STALE_PLAN and zero side effects', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st02');
    const { token } = await preview('st02');
    const mutated = `${BASE_TEXT}model = "gpt-5-mini"\n`;
    writeFileSync(configPath, mutated, 'utf8');
    const result = await apply('st02', token);
    expect(result.status).toBe(409);
    expect(result.code).toBe('STALE_PLAN');
    expect(result.html).toContain('id="initStale"');
    expect(result.html).not.toContain('id="applyInit"');
    expect(readFileSync(configPath, 'utf8')).toBe(mutated);
    expect(backups()).toEqual([]);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-03: a target deleted after preview refuses with STALE_PLAN and stays absent', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st03');
    const { token } = await preview('st03');
    unlinkSync(configPath);
    const result = await apply('st03', token);
    expect(result.status).toBe(409);
    expect(result.code).toBe('STALE_PLAN');
    expect(existsSync(configPath)).toBe(false);
    expect(backups()).toEqual([]);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-04: a resource added after preview that changes the execution set refuses with STALE_PLAN', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st04');
    const { token } = await preview('st04');
    const added = `${BASE_TEXT}\n[model_providers.codex-compat]\nname = "someone-else"\nbase_url = "http://127.0.0.1:1/v1"\n`;
    writeFileSync(configPath, added, 'utf8');
    const result = await apply('st04', token);
    expect(result.status).toBe(409);
    expect(result.code).toBe('STALE_PLAN');
    expect(readFileSync(configPath, 'utf8')).toBe(added);
    expect(backups()).toEqual([]);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-05: a dependency that changes the decision (run snapshot model) refuses with STALE_PLAN', async () => {
    resetConfig(BASE_TEXT);
    const seeded = seedRun(root, 'st05');
    const { token } = await preview('st05');
    const record = JSON.parse(readFileSync(seeded.recordPath, 'utf8')) as { config: { model: string } };
    record.config.model = 'gpt-5-mini';
    writeFileSync(seeded.recordPath, JSON.stringify(record, null, 2), 'utf8');
    const result = await apply('st05', token);
    expect(result.status).toBe(409);
    expect(result.code).toBe('STALE_PLAN');
    expect(readFileSync(configPath, 'utf8')).toBe(BASE_TEXT);
    expect(backups()).toEqual([]);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-06: irrelevant data changing after preview still applies', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st06');
    const { token } = await preview('st06');
    writeFileSync(join(codexHome, 'unrelated.txt'), 'hello', 'utf8');
    const otherDir = join(root, 'other-run');
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, 'note.txt'), 'x', 'utf8');
    const result = await apply('st06', token);
    expect(result.status).toBe(200);
    expect(result.code).toBeNull();
    expect(readFileSync(configPath, 'utf8')).toContain('model = "gpt-5-codex"');
    expect(backups().length).toBe(1);
  });

  it('ST-07: a non-semantic change (mtime only) still applies', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st07');
    const { token } = await preview('st07');
    const later = new Date(Date.now() + 60_000);
    utimesSync(configPath, later, later);
    const result = await apply('st07', token);
    expect(result.status).toBe(200);
    expect(result.code).toBeNull();
    expect(readFileSync(configPath, 'utf8')).toContain('model = "gpt-5-codex"');
    expect(backups().length).toBe(1);
  });

  it('ST-08: a submission without the plan token is refused and writes nothing', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st08');
    const result = await apply('st08', null);
    expect(result.status).toBe(400);
    expect(result.code).toBe('PLAN_TOKEN_MISSING');
    expect(readFileSync(configPath, 'utf8')).toBe(BASE_TEXT);
    expect(backups()).toEqual([]);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-09: a tampered plan token is refused and writes nothing', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st09');
    const { token } = await preview('st09');
    const dot = token.indexOf('.');
    const bodyPart = token.slice(0, dot);
    const signature = token.slice(dot + 1);
    const flipped = (text: string, index: number): string =>
      `${text.slice(0, index)}${text[index] === 'A' ? 'B' : 'A'}${text.slice(index + 1)}`;
    const badPayload = `${flipped(bodyPart, 0)}.${signature}`;
    const badSignature = `${bodyPart}.${flipped(signature, 0)}`;
    for (const bad of [badPayload, badSignature]) {
      const result = await apply('st09', bad);
      expect(result.status).toBe(400);
      expect(result.code).toBe('PLAN_TOKEN_INVALID');
    }
    expect(readFileSync(configPath, 'utf8')).toBe(BASE_TEXT);
    expect(backups()).toEqual([]);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-10: a token issued for one run cannot be submitted to another route', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st10a');
    seedRun(root, 'st10b');
    const { token } = await preview('st10a');
    const result = await apply('st10b', token);
    expect(result.status).toBe(400);
    expect(result.code).toBe('PLAN_ROUTE_MISMATCH');
    expect(readFileSync(configPath, 'utf8')).toBe(BASE_TEXT);
    expect(backups()).toEqual([]);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-11: N/A on this server — it listens on loopback only and has no user or tenant identity', () => {
    const source = readFileSync(join(REPO, 'scripts/gui-run.mjs'), 'utf8');
    expect(source).toMatch(/listen\([^)]*'127\.0\.0\.1'/);
  });

  it('ST-13/ST-15: two concurrent submissions of one plan — exactly one applies, the other is stale', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st13');
    const { token } = await preview('st13');
    const [a, b] = await Promise.all([apply('st13', token), apply('st13', token)]);
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([200, 409]);
    const stale = a.status === 409 ? a : b;
    expect(stale.code).toBe('STALE_PLAN');
    const written = readFileSync(configPath, 'utf8');
    expect(written.match(/\[model_providers\.codex-compat\]/g)?.length).toBe(1);
    expect(backups().length).toBe(1);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-14: submitting the same confirmed plan again after success is refused and writes nothing new', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st14');
    const { token } = await preview('st14');
    const first = await apply('st14', token);
    expect(first.status).toBe(200);
    const written = readFileSync(configPath, 'utf8');
    const second = await apply('st14', token);
    expect(second.status).toBe(409);
    expect(second.code).toBe('STALE_PLAN');
    expect(readFileSync(configPath, 'utf8')).toBe(written);
    expect(backups().length).toBe(1);
    expect(tempLeftovers()).toEqual([]);
  });

  it('ST-16: after a stale refusal, a fresh preview lets the operator confirm the new plan and write once', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st16');
    const first = await preview('st16');
    const mutated = `${BASE_TEXT}model = "gpt-5-mini"\n`;
    writeFileSync(configPath, mutated, 'utf8');
    const refused = await apply('st16', first.token);
    expect(refused.status).toBe(409);
    const second = await preview('st16');
    expect(second.token).not.toBe(first.token);
    const result = await apply('st16', second.token);
    expect(result.status).toBe(200);
    expect(readFileSync(configPath, 'utf8')).toContain('model = "gpt-5-codex"');
    expect(backups().length).toBe(1);
  });

  it('ST-17: a failed write reports APPLY_FAILED and leaves the target and no backup behind', async () => {
    resetConfig(BASE_TEXT);
    seedRun(root, 'st17');
    const { token } = await preview('st17');
    // Occupy the deterministic temp path with a read-only file so the temp write fails part-way.
    const injected = join(codexHome, `config.toml.codex-compat-${String(gui.proc.pid ?? 0)}.tmp`);
    writeFileSync(injected, 'busy', 'utf8');
    chmodSync(injected, 0o444);
    try {
      const result = await apply('st17', token);
      expect(result.status).toBe(500);
      expect(result.code).toBe('APPLY_FAILED');
      expect(result.html).toContain('id="initApplyError"');
      expect(readFileSync(configPath, 'utf8')).toBe(BASE_TEXT);
      expect(backups()).toEqual([]);
      expect(tempLeftovers()).toEqual([]);
    } finally {
      try {
        chmodSync(injected, 0o666);
      } catch {
        // The server's failure path may already have removed the temp file.
      }
      rmSync(injected, { force: true });
    }
  });
});

describe('ST-12: plan tokens expire', { timeout: 120_000 }, () => {
  let gui: Gui;
  let root = '';
  let codexHome = '';
  let configPath = '';

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-st12-runs-'));
    codexHome = mkdtempSync(join(tmpdir(), 'cc-st12-codex-'));
    configPath = join(codexHome, 'config.toml');
    gui = await startGui({
      GUI_REPORT_ROOT: root,
      CODEX_HOME: codexHome,
      GUI_INIT_PLAN_TTL_MS: '200',
    });
  }, 120_000);

  afterAll(() => {
    gui?.proc.kill();
    rmSync(root, { recursive: true, force: true });
    rmSync(codexHome, { recursive: true, force: true });
  });

  it('ST-12: an expired plan token is refused with PLAN_EXPIRED and writes nothing', async () => {
    writeFileSync(configPath, BASE_TEXT, 'utf8');
    seedRun(root, 'st12');
    const previewHtml = await (await fetch(`${gui.base}/init/st12`)).text();
    const token = /name="planToken"[^>]*value="([^"]+)"/.exec(previewHtml)?.[1] ?? '';
    expect(token).not.toBe('');
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
    const response = await fetch(`${gui.base}/init/st12/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(gui.base, { planToken: token }),
    });
    expect(response.status).toBe(409);
    expect(response.headers.get('x-codex-compat-error')).toBe('PLAN_EXPIRED');
    expect(readFileSync(configPath, 'utf8')).toBe(BASE_TEXT);
    expect(readdirSync(codexHome).filter((name) => name.startsWith('config.toml.bak-'))).toEqual([]);
  });
});

describe('applyCodexInit refuses a target that changed after the plan was built', () => {
  it('returns stale, leaves the newer file untouched, and creates no backup or temp file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-st-apply-'));
    try {
      const target: CodexConfigLocation = {
        path: join(dir, 'config.toml'),
        display: '$CODEX_HOME/config.toml',
        source: 'codex-home',
      };
      const plan = planCodexInit(INPUT, target, null);
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      writeFileSync(target.path, 'model = "other"\n', 'utf8');
      const result = applyCodexInit(plan);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.stale).toBe(true);
      expect(readFileSync(target.path, 'utf8')).toBe('model = "other"\n');
      expect(readdirSync(dir)).toEqual(['config.toml']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
