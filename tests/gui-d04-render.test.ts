/**
 * What the D04 page actually prints. The two assertions that matter most are negative:
 * no management control crept onto the page, and a row without a report never carries an
 * open link.
 */
import { describe, expect, it } from 'vitest';
import { renderD04Page } from '../src/gui/d04/render.js';
import { buildD04View, reportFactsFrom, selectedEntry, type D04ConfigSnapshot, type D04HistoryInput } from '../src/gui/d04-view.js';

const NOW = '2026-12-20T05:00:00.000Z';

function config(overrides: Partial<D04ConfigSnapshot> = {}): D04ConfigSnapshot {
  return {
    mode: 'mock',
    baseUrl: null,
    model: 'codex-golden',
    apiKeyEnv: null,
    scenarios: ['a', 'b'],
    mockScenario: 'pass',
    limits: { maxRequests: 60, timeoutMs: 30000, idleTimeoutMs: null, maxResponseBytes: null },
    minLevel: null,
    allowPrivate: false,
    allowRemote: false,
    ...overrides,
  };
}

const REPORT = {
  schemaVersion: '1.0',
  tool: { version: '0.1.6' },
  generatedAt: NOW,
  model: 'codex-golden',
  mode: 'mock',
  endpoint: { display: 'http://127.0.0.1:4123/v1/responses', class: 'loopback', notes: ['loopback target'] },
  verdict: {
    level: 'RESPONSES-COMPATIBLE',
    protocolCeiling: 'RESPONSES-COMPATIBLE',
    evidenceCeiling: 'RESPONSES-COMPATIBLE',
    scope: 'complete',
    realCliTested: false,
  },
};

function entry(overrides: Partial<D04HistoryInput> = {}): D04HistoryInput {
  return {
    runId: 'h1',
    state: 'completed',
    mode: 'mock',
    startedAt: NOW,
    endedAt: NOW,
    reportPath: 'gui-reports/h1/codex-compat-report.json',
    config: config(),
    report: reportFactsFrom(REPORT),
    reportMissing: false,
    ...overrides,
  };
}

function page(entries: D04HistoryInput[], runId: string | null = null, current: D04ConfigSnapshot | null = config()): string {
  const view = buildD04View({ entries, currentConfig: current, now: NOW });
  return renderD04Page(view, { css: '/* css */', homeHref: '/', selected: selectedEntry(view, runId), live: true });
}

describe('the D04 page keeps the frozen boundary', () => {
  it('carries no management control at all', () => {
    const html = page([entry()]);
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<select');
    expect(html).not.toContain('type="search"');
    expect(html).toContain('首版明确不做');
  });

  it('does not announce a pass as the page title', () => {
    const html = page([entry()]);
    expect(html).not.toContain('兼容性检测通过');
    expect(html).toContain('<h2>报告历史（精简版）</h2>');
  });
});

describe('the D04 page keeps the mock badge in history', () => {
  it('badges a simulated run', () => {
    const html = page([entry()]);
    expect(html).toContain('模拟（不外发）');
  });

  it('does not badge a real run', () => {
    const html = page([entry({ mode: 'real', report: reportFactsFrom({ ...REPORT, mode: 'live' }) })]);
    expect(html).toContain('真实端点（会外发）');
    expect(html).not.toContain('模拟（不外发）');
  });
});

describe('the D04 page takes the action away with the evidence', () => {
  it('shows a missing report as missing, with no open link', () => {
    const html = page([entry({ runId: 'gone', reportMissing: true, reportPath: null, report: null })]);
    expect(html).toContain('缺失');
    expect(html).toContain('无动作');
    expect(html).not.toContain('href="/report/gone"');
  });

  it('dims an expired row and offers it no way in', () => {
    const html = page([entry({ runId: 'old', startedAt: '2026-12-18T05:00:00.000Z' })]);
    expect(html).toContain('row-stale');
    expect(html).not.toContain('href="/report/old"');
    expect(html).toContain('过期');
  });

  it('keeps an open link for a fresh record', () => {
    const html = page([entry()]);
    expect(html).toContain('href="/report/h1"');
  });
});

describe('the D04 detail pane', () => {
  it('shows the snapshot, the redaction view and the ceiling note, and sends a recheck through D01', () => {
    const html = page([entry()], 'h1');
    expect(html).toContain('检测时快照');
    expect(html).toContain('脱敏配置查看');
    expect(html).toContain('不做数值相减');
    expect(html).toContain('用当前配置重新检测');
    expect(html).toContain('href="/"');
  });

  it('escapes a run id instead of letting it reach the markup', () => {
    const html = page([entry({ runId: '<b>x</b>' })]);
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
  });
});

describe('the D04 page on an empty history', () => {
  it('states there is nothing collected', () => {
    const html = page([]);
    expect(html).toContain('不显示占位记录');
    expect(html).not.toContain('href="/report/');
  });
});
