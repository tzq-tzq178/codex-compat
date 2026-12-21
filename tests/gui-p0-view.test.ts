/**
 * The first flow's view model, after independent acceptance found that the page let a real
 * request out without a mode being chosen (P0-1), that the advanced panel changed nothing the
 * command would run (P0-2), that a model list which failed to load was silently dropped (P0-4),
 * and that a cancelled run still showed a scenario as completed (P0-5).
 *
 * These cases run the view model directly, so they pin the wording and the argument list the
 * page and the child process both derive from — the page cannot disagree with the command that
 * gets executed, because it renders this model and the server builds the argv from it.
 */
import { describe, expect, it } from 'vitest';

import { buildD01View, type D01ConfigInput } from '../src/gui/d01-view.js';
import { buildD02View, type D02RunSnapshot } from '../src/gui/d02-view.js';

const REAL_ENDPOINT = 'https://api.example.com/v1';

const view = (input: D01ConfigInput = {}) => buildD01View(input);

function snapshot(overrides: Partial<D02RunSnapshot> = {}): D02RunSnapshot {
  return {
    runId: 'p0run01',
    state: 'running',
    mode: 'mock',
    startedAt: '2026-12-20T04:00:00.000Z',
    endedAt: null,
    selection: ['a', 'b'],
    scenarioStatus: {},
    counts: { requests: null, maxRequests: 8, timeouts: null, skipped: null },
    notes: [],
    reportPath: null,
    stopRequestedAt: null,
    resumedFrom: null,
    cliExitCode: null,
    lastError: null,
    ...overrides,
  };
}

describe('P0-1: a mode is chosen, never assumed', () => {
  it('offers no start button before a mode is chosen, and says so', () => {
    const v = view({});

    expect(v.mode).toBe('unset');
    expect(v.ready).toBe(false);
    expect(v.startLabel).toContain('先选择检测方式');
    expect(v.startLabel).toContain('禁用');
    // The command preview stays empty while the form would not run: nothing to preview.
    expect(v.args).toHaveLength(0);
  });

  it('requires an explicit confirmation for a real run, on every address class', () => {
    // A loopback endpoint needs no confirmation flag at all — so the only gate left standing
    // here is the consent box, which is exactly what P0-1 is about.
    const base: D01ConfigInput = { mode: 'real', baseUrl: 'http://127.0.0.1:9/v1', apiKeyEnv: 'MY_KEY' };

    const unconfirmed = view({ ...base, consent: false });
    expect(unconfirmed.ready).toBe(false);
    expect(unconfirmed.blockers.join(' ')).toContain('真实检测需要显式确认');
    expect(unconfirmed.args).toHaveLength(0);

    const confirmed = view({ ...base, consent: true });
    expect(confirmed.ready).toBe(true);
    expect(confirmed.startLabel).toContain('真实检测');
    expect(confirmed.args.join(' ')).toContain('--base-url');
  });

  it('keeps the loopback exception where it belongs: the mock run needs no confirmation', () => {
    const mock = view({ mode: 'mock' });

    expect(mock.ready).toBe(true);
    expect(mock.isDemo).toBe(true);
    expect(mock.startLabel).toContain('模拟');
    expect(mock.blockers.join(' ')).not.toContain('显式确认');
  });
});

describe('P0-2: the advanced panel changes what runs', () => {
  it('carries every advanced option into the command it previews', () => {
    const v = view({
      mode: 'mock',
      maxRequests: 3,
      timeoutMs: 2500,
      idleTimeoutMs: 5000,
      maxResponseBytes: 4096,
      scenarios: ['a'],
    });
    const command = v.args.join(' ');

    expect(v.ready).toBe(true);
    expect(command).toContain('--max-requests 3');
    expect(command).toContain('--timeout 2500');
    expect(command).toContain('--idle-timeout 5000');
    expect(command).toContain('--max-response-bytes 4096');
    expect(command).toContain('--only a');
  });

  it('marks the advanced options as changed, and names them', () => {
    const untouched = view({ mode: 'mock' });
    expect(untouched.advancedNote).toContain('全部是默认值');

    const touched = view({ mode: 'mock', maxRequests: 3, scenarios: ['a'] });
    expect(touched.advancedNote).toContain('已改动');
    expect(touched.advancedNote).toContain('请求预算');
    expect(touched.advancedNote).toContain('场景选择');
  });

  it('says what a limited run actually runs, and that it is a limited run', () => {
    const single = view({ mode: 'mock', scenarios: ['a'] });
    expect(single.selectionNote).toContain('受限运行');
    expect(single.selectionNote).toContain('--only');

    // The CLI takes one scenario at a time, so a wider selection runs all five rather than
    // pretending to have filtered anything.
    const wider = view({ mode: 'mock', scenarios: ['a', 'b', 'c'] });
    expect(wider.args.join(' ')).not.toContain('--only');
    expect(wider.selectionNote).toContain('全部五个');
  });
});

describe('P0-4: a model list that did not load is stated, not dropped', () => {
  const real: D01ConfigInput = {
    mode: 'real',
    baseUrl: REAL_ENDPOINT,
    apiKeyEnv: 'MY_KEY',
    // The endpoint is remote, so the CLI's own confirmation flag is in play as well as the box.
    allowRemote: true,
    consent: true,
  };

  it('explains the failure and the class behind it', () => {
    const v = view({ ...real, modelLookup: { state: 'failed', reasonClass: 'reachability', reasonText: '连接失败' } });

    expect(v.modelLookupState).toBe('failed');
    expect(v.modelLookupNote).toContain('未能自动获取模型列表');
    expect(v.modelLookupNote).toContain('连接失败');
    expect(v.modelLookupNote).toContain('照常进行');
    expect(v.modelOptions).toHaveLength(0);
  });

  it('still runs: the model may be typed by hand', () => {
    const v = view({ ...real, modelLookup: { state: 'failed', reasonText: '连接失败' }, modelManual: 'gpt-5-codex' });

    expect(v.ready).toBe(true);
    expect(v.modelValue).toBe('gpt-5-codex');
    expect(v.args.join(' ')).toContain('--model gpt-5-codex');
  });

  it('says where the list came from when it worked', () => {
    const v = view({ ...real, modelLookup: { state: 'ok', models: ['gpt-5-codex', 'glm-4.6'] } });

    expect(v.modelLookupState).toBe('ok');
    expect(v.modelOptions).toEqual(['gpt-5-codex', 'glm-4.6']);
    expect(v.modelLookupNote).toContain('获取 2 个模型');
  });

  it('says no lookup ran yet, rather than staying silent about it', () => {
    const v = view(real);
    expect(v.modelLookupState).toBe('not-run');
    expect(v.modelLookupNote).toContain('尚未查询模型列表');
  });
});

describe('P0-5: a cancelled run does not leave a passed scenario behind', () => {
  it('reads an unmeasured scenario as unfinished, not complete', () => {
    const v = buildD02View(snapshot({ state: 'stopped', scenarioStatus: { a: 'unfinished', b: 'done' } }));
    const rows = v.scenarioRows;
    const a = rows.find((row) => row.id === 'a');
    const b = rows.find((row) => row.id === 'b');

    expect(a?.status).toBe('unfinished');
    expect(a?.statusLabel).toBe('未跑完');
    expect(a?.note).toContain('提前结束');
    expect(a?.note).toContain('不算通过');
    // The scenario that really finished keeps its own word — the fix may not flatten both.
    expect(b?.statusLabel).toBe('已完成');
  });

  it('keeps a failed scenario failing rather than unfinished', () => {
    const v = buildD02View(snapshot({ state: 'completed', scenarioStatus: { a: 'failed' } }));
    expect(v.scenarioRows.find((row) => row.id === 'a')?.status).toBe('failed');
  });
});
