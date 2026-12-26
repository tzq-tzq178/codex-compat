/**
 * 0.4: init (write Codex config), minimal-call verification, and local run history.
 *
 * Three promises are pinned here:
 *  - init never clobbers foreign keys, is idempotent, keeps a backup, and never writes a key;
 *  - the minimal live call sends nothing without consent, and turns every failure into words a
 *    person can act on;
 *  - history is just a view of the records on disk, compares with the CLI's own rules, and the
 *    rerun button only exists for mock records.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCodexInit, planCodexInit, resolveCodexConfigPath, type CodexConfigLocation } from '../src/codex-config/init.js';
import { verifyCodexConfig } from '../src/codex-config/verify.js';
import {
  buildHistoryComparison,
  buildHistoryEntries,
  canRerunDirectly,
  previousEntry,
  statusLabel,
  type HistoryEntry,
} from '../src/gui/v5/history.js';
import { renderV5InitPage } from '../src/gui/v5/render-init.js';
import { renderV5HistoryPage } from '../src/gui/v5/render-history.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const INPUT = {
  baseUrl: 'http://127.0.0.1:8790/v1',
  model: 'gpt-5-codex',
  keyEnv: 'MY_GATEWAY_KEY',
  verdictLevel: 'RESPONSES-COMPATIBLE',
};

function targetIn(dir: string): CodexConfigLocation {
  return { path: join(dir, 'config.toml'), display: '$CODEX_HOME/config.toml', source: 'codex-home' };
}

describe('§0.4 init: plan, apply, backup, idempotency', () => {
  it('plans a new file with the managed keys and a comment saying no key is stored', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-init-'));
    try {
      const plan = planCodexInit(INPUT, targetIn(dir), null);
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.changed).toBe(true);
      expect(plan.newContent).toContain('model = "gpt-5-codex"');
      expect(plan.newContent).toContain('model_provider = "codex-compat"');
      expect(plan.newContent).toContain('[model_providers.codex-compat]');
      expect(plan.newContent).toContain('env_key = "MY_GATEWAY_KEY"');
      expect(plan.newContent).toContain('no key is stored here');
      expect(plan.newContent).not.toContain('sk-');
      expect(existsSync(join(dir, 'config.toml'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps every unrelated key and table verbatim', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-init-'));
    try {
      const existing = '# my own settings\napproval_policy = "never"\n\n[profiles.work]\nmodel = "other-model"\nsandbox_mode = "read-only"\n';
      const plan = planCodexInit(INPUT, targetIn(dir), existing);
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.newContent).toContain('approval_policy = "never"');
      expect(plan.newContent).toContain('[profiles.work]\nmodel = "other-model"\nsandbox_mode = "read-only"');
      expect(plan.newContent).toContain('# my own settings');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is idempotent: planning against the applied bytes reports nothing to change', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-init-'));
    try {
      const target = targetIn(dir);
      const first = planCodexInit(INPUT, target, null);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const second = planCodexInit(INPUT, target, first.newContent);
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.changed).toBe(false);
      expect(second.adds).toBe(0);
      expect(second.removes).toBe(0);
      expect(second.newContent).toBe(first.newContent);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a URL that carries credentials or a key literal in the env name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-init-'));
    try {
      const withCreds = planCodexInit({ ...INPUT, baseUrl: 'https://user:secret@gateway.example/v1' }, targetIn(dir), null);
      expect(withCreds.ok).toBe(false);
      if (!withCreds.ok) expect(withCreds.error).toContain('凭据');

      const withKey = planCodexInit({ ...INPUT, keyEnv: 'sk-live-abcdef123456' }, targetIn(dir), null);
      expect(withKey.ok).toBe(false);
      if (!withKey.ok) expect(withKey.error).toContain('变量名');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('backs up the original before writing, returns the backup name, and is a no-op the second time', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-init-'));
    try {
      const target = targetIn(dir);
      const original = 'approval_policy = "never"\n';
      writeFileSync(target.path, original, 'utf8');
      const plan = planCodexInit(INPUT, target, original);
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;

      const applied = applyCodexInit(plan, new Date(2026, 11, 23, 12, 0, 0));
      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      expect(applied.wrote).toBe(true);
      expect(applied.backupName).not.toBeNull();
      expect(applied.backupName).toMatch(/\.bak-\d{8}-\d{6}$/);
      expect(readFileSync(target.path, 'utf8')).toBe(plan.newContent);
      expect(readFileSync(join(dir, applied.backupName ?? ''), 'utf8')).toBe(original);

      const again = planCodexInit(INPUT, target, readFileSync(target.path, 'utf8'));
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      const second = applyCodexInit(again);
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.wrote).toBe(false);
      expect(second.backupPath).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to write when the file changed after the preview', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-init-'));
    try {
      const target = targetIn(dir);
      writeFileSync(target.path, 'approval_policy = "never"\n', 'utf8');
      const plan = planCodexInit(INPUT, target, 'approval_policy = "never"\n');
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      writeFileSync(target.path, 'approval_policy = "on-request"\n', 'utf8');
      const applied = applyCodexInit(plan);
      expect(applied.ok).toBe(false);
      if (!applied.ok) expect(applied.stale).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves CODEX_HOME first and shows a symbolic path instead of the home directory', () => {
    const withHome = resolveCodexConfigPath({ CODEX_HOME: join('C:', 'tmp', 'codex-home') }, join('C:', 'Users', 'someone'));
    expect(withHome.display).toBe('$CODEX_HOME/config.toml');
    expect(withHome.source).toBe('codex-home');
    const fallback = resolveCodexConfigPath({}, join('C:', 'Users', 'someone'));
    expect(fallback.display).toBe('~/.codex/config.toml');
    expect(fallback.path).not.toContain('~{}');
  });
});

describe('§0.4 verify: consent, minimal call, human failure text', () => {
  function writtenConfig(dir: string): string {
    const target = targetIn(dir);
    const plan = planCodexInit(INPUT, target, null);
    if (!plan.ok) throw new Error(plan.error);
    const applied = applyCodexInit(plan);
    if (!applied.ok) throw new Error(applied.error);
    return target.path;
  }

  it('sends nothing without consent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-verify-'));
    try {
      const configPath = writtenConfig(dir);
      let calls = 0;
      const result = await verifyCodexConfig({
        configPath,
        apiKey: 'sk-test-secret-value',
        env: {},
        consent: false,
        fetchImpl: (async () => {
          calls += 1;
          return new Response('{}');
        }) as typeof fetch,
      });
      expect(calls).toBe(0);
      expect(result.ok).toBe(false);
      expect(result.kind).toBe('no-consent');
      expect(result.requestSent).toBe(false);
      expect(result.fixes.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends one minimal request built from the written file and reports the reply', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-verify-'));
    try {
      const configPath = writtenConfig(dir);
      let seenUrl = '';
      let seenInit: RequestInit | undefined;
      const result = await verifyCodexConfig({
        configPath,
        apiKey: 'sk-test-secret-value',
        env: {},
        consent: true,
        fetchImpl: (async (url: string, init?: RequestInit) => {
          seenUrl = String(url);
          seenInit = init;
          return new Response(JSON.stringify({ output_text: 'pong' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }) as typeof fetch,
      });
      expect(result.ok).toBe(true);
      expect(result.kind).toBe('ok');
      expect(result.reply).toBe('pong');
      expect(seenUrl).toBe('http://127.0.0.1:8790/v1/responses');
      expect(seenInit?.redirect).toBe('manual');
      const headers = seenInit?.headers as Record<string, string>;
      expect(headers.authorization).toBe('Bearer sk-test-secret-value');
      const body = JSON.parse(String(seenInit?.body)) as Record<string, unknown>;
      expect(body.model).toBe('gpt-5-codex');
      expect(body.max_output_tokens).toBe(16);
      expect(body.store).toBe(false);
      expect(body.stream).toBe(false);
      expect(String(body.input)).toContain('pong');
      expect(JSON.stringify(result)).not.toContain('sk-test-secret-value');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads the key from the environment variable when the form leaves it empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-verify-'));
    try {
      const configPath = writtenConfig(dir);
      let auth = '';
      const result = await verifyCodexConfig({
        configPath,
        apiKey: '',
        env: { MY_GATEWAY_KEY: 'sk-from-env' },
        consent: true,
        fetchImpl: (async (_url: string, init?: RequestInit) => {
          auth = String((init?.headers as Record<string, string>).authorization);
          return new Response(JSON.stringify({ output_text: 'pong' }));
        }) as typeof fetch,
      });
      expect(result.ok).toBe(true);
      expect(auth).toBe('Bearer sk-from-env');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('turns a 401 into an auth failure with next steps, and redacts the key from the detail', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-verify-'));
    try {
      const configPath = writtenConfig(dir);
      const result = await verifyCodexConfig({
        configPath,
        apiKey: 'sk-test-secret-value',
        env: {},
        consent: true,
        fetchImpl: (async () => new Response('incorrect key sk-test-secret-value', { status: 401 })) as typeof fetch,
      });
      expect(result.ok).toBe(false);
      expect(result.kind).toBe('auth');
      expect(result.requestSent).toBe(true);
      expect(result.fixes.length).toBeGreaterThan(0);
      expect(JSON.stringify(result)).not.toContain('sk-test-secret-value');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not follow a redirect and says why', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-verify-'));
    try {
      const configPath = writtenConfig(dir);
      const result = await verifyCodexConfig({
        configPath,
        apiKey: 'sk-test-secret-value',
        env: {},
        consent: true,
        fetchImpl: (async () => new Response('', { status: 302, headers: { location: 'https://elsewhere.example/' } })) as typeof fetch,
      });
      expect(result.ok).toBe(false);
      expect(result.kind).toBe('redirect');
      expect(result.fixes.join(' ')).toContain('base_url');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says there is no config instead of throwing when the file is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-verify-'));
    try {
      const result = await verifyCodexConfig({
        configPath: join(dir, 'nope.toml'),
        env: {},
        consent: true,
        fetchImpl: (async () => new Response('{}')) as typeof fetch,
      });
      expect(result.ok).toBe(false);
      expect(result.kind).toBe('config-missing');
      expect(result.requestSent).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function fakeReport(level: string, failed: string[]): Record<string, unknown> {
  return {
    schemaVersion: '1.0',
    tool: { name: 'codex-compat', version: '0.4.0' },
    generatedAt: '2026-12-23T10:00:00.000Z',
    model: 'gpt-5-codex',
    mode: 'mock',
    endpoint: { baseUrl: 'http://127.0.0.1:8790/v1', responsesUrl: 'http://127.0.0.1:8790/v1/responses', display: 'http://127.0.0.1:8790/v1/responses', hostKind: 'loopback-http' },
    verdict: { level, incomplete: false, source: 'mock', realCliTested: false, criticalFailures: failed, warnings: 0 },
    scenarios: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id, status: 'pass', requests: 1 })),
    assertions: ['a', 'b', 'c', 'd'].map((scenario) => ({
      id: `X-${scenario}`,
      scenario,
      name: `scenario ${scenario}`,
      level: 'critical',
      status: failed.includes(`X-${scenario}`) ? 'fail' : 'pass',
      expected: 'pass',
      actual: failed.includes(`X-${scenario}`) ? 'failed' : 'pass',
      evidence: 'mock',
    })),
    fixes: [],
    scope: { endpointType: 'loopback-http', tested: ['a', 'b', 'c', 'd'], notTested: [], cliSmoke: { attempted: false, ok: false, cliVersion: null } },
    counters: {},
  };
}

function fakeRecord(runId: string, startedAt: string, scenario: string): Record<string, unknown> {
  return {
    runId,
    state: 'completed',
    mode: 'mock',
    startedAt,
    endedAt: startedAt,
    config: { baseUrl: 'http://127.0.0.1:8790/v1', model: 'gpt-5-codex', apiKeyEnv: 'MY_GATEWAY_KEY', mockScenario: scenario },
  };
}

describe('§0.4 history: entries, comparison, rerun eligibility, rendering', () => {
  it('lists newest first, groups by mode+address+model, and finds the previous run of the same group', () => {
    const entries = buildHistoryEntries([
      { record: fakeRecord('old', '2026-12-22T10:00:00.000Z', 'pass'), report: fakeReport('RESPONSES-COMPATIBLE', []) },
      { record: fakeRecord('new', '2026-12-23T10:00:00.000Z', 'fail-no-tools'), report: fakeReport('NOT-READY', ['A-HTTP-STATUS']) },
    ]);
    expect(entries.map((entry) => entry.runId)).toEqual(['new', 'old']);
    const previous = previousEntry(entries, 0);
    expect(previous?.runId).toBe('old');
    expect(previousEntry(entries, 1)).toBeNull();
    expect(canRerunDirectly(entries[0] as HistoryEntry)).toBe(true);
    expect(statusLabel('pass')).toBe('通过');
    expect(statusLabel('absent')).toBe('上次没有');
  });

  it('compares with the CLI rules: a dropped critical turns the verdict into a regression', () => {
    const entries = buildHistoryEntries([
      { record: fakeRecord('old', '2026-12-22T10:00:00.000Z', 'pass'), report: fakeReport('RESPONSES-COMPATIBLE', []) },
      { record: fakeRecord('new', '2026-12-23T10:00:00.000Z', 'fail-no-tools'), report: fakeReport('NOT-READY', ['X-a']) },
    ]);
    const comparison = buildHistoryComparison(entries[0] as HistoryEntry, entries[1] as HistoryEntry);
    expect(comparison).not.toBeNull();
    expect(comparison?.comparable).toBe(true);
    expect(comparison?.direction).toBe('regressed');
    expect(comparison?.directionLabel).toBe('比上次差');
    expect(comparison?.regressions).toBeGreaterThan(0);
  });

  it('returns no comparison when a report is missing or malformed instead of inventing one', () => {
    const entries = buildHistoryEntries([
      { record: fakeRecord('old', '2026-12-22T10:00:00.000Z', 'pass'), report: null },
      { record: fakeRecord('new', '2026-12-23T10:00:00.000Z', 'fail-no-tools'), report: fakeReport('NOT-READY', ['A-HTTP-STATUS']) },
    ]);
    expect(buildHistoryComparison(entries[0] as HistoryEntry, entries[1] as HistoryEntry)).toBeNull();
    expect(entries[1]?.headline).toBe('报告文件缺失或无法读取');
  });

  it('renders the empty state, then rows with a rerun form for mock and a plain link for real', () => {
    expect(renderV5HistoryPage([], { css: '' })).toContain('id="historyEmpty"');
    const entries = buildHistoryEntries([
      { record: fakeRecord('m1', '2026-12-23T10:00:00.000Z', 'pass'), report: fakeReport('RESPONSES-COMPATIBLE', []) },
    ]);
    const rows = entries.map((entry, index) => ({ entry, previous: previousEntry(entries, index), comparison: null }));
    const html = renderV5HistoryPage(rows, { css: '' });
    expect(html).toContain('data-run="m1"');
    expect(html).toContain('data-verdict="protocol-pass"');
    expect(html).toContain('action="/history/rerun"');
    const real = buildHistoryEntries([
      { record: { ...fakeRecord('r1', '2026-12-23T10:00:00.000Z', 'pass'), mode: 'real' }, report: fakeReport('RESPONSES-COMPATIBLE', []) },
    ]);
    const realHtml = renderV5HistoryPage(real.map((entry) => ({ entry, previous: null, comparison: null })), { css: '' });
    expect(realHtml).toContain('data-rerun-real');
    expect(realHtml).not.toContain('action="/history/rerun"');
    expect(realHtml).toContain('href="/?mode=real');
  });
});

describe('§0.4 init page rendering', () => {
  it('shows the diff and apply button before applying, the verify panel after, and blocks apply on stale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-init-page-'));
    try {
      const target = targetIn(dir);
      const plan = planCodexInit(INPUT, target, null);
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      const before = renderV5InitPage({ css: '', runId: 'r1', targetDisplay: target.display, plan, applied: null, stale: false, verify: null, error: null });
      expect(before).toContain('id="configDiff"');
      expect(before).toContain('id="applyInit"');
      expect(before).toContain('+ model = &quot;gpt-5-codex&quot;');
      expect(before).not.toContain('id="verifyPanel"');
      expect(before).toContain('no key is stored here');

      const applied = renderV5InitPage({
        css: '',
        runId: 'r1',
        targetDisplay: target.display,
        plan,
        applied: { wrote: true, backupName: 'config.toml.bak-20261223-120000', adds: plan.adds, removes: plan.removes },
        stale: false,
        verify: null,
        error: null,
      });
      expect(applied).toContain('id="initApplied"');
      expect(applied).toContain('config.toml.bak-20261223-120000');
      expect(applied).toContain('id="verifyPanel"');
      expect(applied).not.toContain('id="applyInit"');

      const stale = renderV5InitPage({ css: '', runId: 'r1', targetDisplay: target.display, plan, applied: null, stale: true, verify: null, error: null });
      expect(stale).toContain('id="initStale"');
      expect(stale).not.toContain('id="applyInit"');

      const failed = renderV5InitPage({
        css: '',
        runId: 'r1',
        targetDisplay: target.display,
        plan: { ok: false, error: '配置文件还不存在' },
        applied: null,
        stale: false,
        verify: null,
        error: null,
      });
      expect(failed).toContain('id="initError"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('§0.4 routes: history and init as a browser sees them', { timeout: 120_000 }, () => {
  let gui: ChildProcess | null = null;
  let base = '';
  let root = '';
  let codexHome = '';

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-v04-runs-'));
    codexHome = mkdtempSync(join(tmpdir(), 'cc-v04-codex-'));
    const runDir = join(root, 'runA');
    mkdirSync(runDir, { recursive: true });
    const report = fakeReport('RESPONSES-COMPATIBLE', []);
    report.mode = 'live';
    (report.verdict as Record<string, unknown>).source = 'live';
    writeFileSync(join(runDir, 'codex-compat-report.json'), JSON.stringify(report, null, 2), 'utf8');
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify(
        {
          runId: 'runA',
          state: 'completed',
          mode: 'real',
          startedAt: '2026-12-23T10:00:00.000Z',
          endedAt: '2026-12-23T10:01:00.000Z',
          notes: [],
          reportPath: join(runDir, 'codex-compat-report.json'),
          config: { baseUrl: 'http://127.0.0.1:8790/v1', model: 'gpt-5-codex', apiKeyEnv: 'MY_GATEWAY_KEY' },
        },
        null,
        2,
      ),
      'utf8',
    );
    gui = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
      cwd: REPO,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GUI_REPORT_ROOT: root, CODEX_HOME: codexHome },
    });
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('gui-run never printed GUI_PORT')), 90_000);
      gui?.stdout?.on('data', (chunk: Buffer) => {
        const match = /GUI_PORT=(\d+)/.exec(String(chunk));
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      gui?.on('exit', (code) => reject(new Error(`gui-run exited early: ${String(code)}`)));
    });
    base = `http://127.0.0.1:${port}`;
  }, 120_000);

  afterAll(() => {
    gui?.kill();
    rmSync(root, { recursive: true, force: true });
    rmSync(codexHome, { recursive: true, force: true });
  });

  it('GET /history lists a persisted run and links to its report', async () => {
    const html = await (await fetch(`${base}/history`)).text();
    expect(html).toContain('data-run="runA"');
    expect(html).toContain('href="/report/runA"');
    expect(html).toContain('data-rerun-real');
  });

  it('GET /report/runA offers the init link, and GET /init/runA previews a diff', async () => {
    const report = await (await fetch(`${base}/report/runA`)).text();
    expect(report).toContain('id="initConfigLink"');
    expect(report).toContain('href="/init/runA"');
    const page = await (await fetch(`${base}/init/runA`)).text();
    expect(page).toContain('id="initPlan"');
    expect(page).toContain('+ model = &quot;gpt-5-codex&quot;');
    expect(page).toContain('id="applyInit"');
    expect(page).toContain('$CODEX_HOME/config.toml');
    expect(existsSync(join(codexHome, 'config.toml'))).toBe(false);
  });

  it('POST /init/runA/apply writes the config, keeps no key, and reveals the verify panel', async () => {
    const preview = await (await fetch(`${base}/init/runA`)).text();
    const token = /name="planToken"[^>]*value="([^"]+)"/.exec(preview)?.[1] ?? '';
    expect(token).not.toBe('');
    const page = await (
      await fetch(`${base}/init/runA/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: await adminForm(base, { planToken: token }),
      })
    ).text();
    expect(page).toContain('id="initApplied"');
    expect(page).toContain('id="verifyPanel"');
    const config = readFileSync(join(codexHome, 'config.toml'), 'utf8');
    expect(config).toContain('model = "gpt-5-codex"');
    expect(config).toContain('env_key = "MY_GATEWAY_KEY"');
    expect(config).not.toContain('sk-');
  });

  it('POST /init/runA/verify without consent reports that nothing was sent', async () => {
    const page = await (
      await fetch(`${base}/init/runA/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: await adminForm(base, { apiKey: 'sk-test-secret-value' }),
      })
    ).text();
    expect(page).toContain('id="verifyResult"');
    expect(page).toContain('data-kind="no-consent"');
    expect(page).toContain('这次没有发送请求');
    expect(page).not.toContain('sk-test-secret-value');
  });

  it('POST /history/rerun rejects a real record and unknown runs are 404', async () => {
    const rerun = await fetch(`${base}/history/rerun`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: await adminForm(base, { runId: 'runA' }),
    });
    expect(rerun.status).toBe(400);
    expect(await rerun.text()).toContain('只有模拟记录可以一键重新验证');
    expect((await fetch(`${base}/init/does-not-exist`)).status).toBe(404);
  });
});
