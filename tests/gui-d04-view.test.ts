/**
 * D04, the degraded history page. The frozen matrix keeps four things in view: the
 * snapshot/current split, the mock badge surviving into history, the missing-file and
 * expiry rules that take an action away, and the explicit absence of the management
 * features the first version must not grow.
 */
import { describe, expect, it } from 'vitest';
import {
  D04_STALE_AFTER_MS,
  MISSING,
  buildD04View,
  configSnapshotFrom,
  reportFactsFrom,
  selectedEntry,
  type D04ConfigSnapshot,
  type D04HistoryInput,
} from '../src/gui/d04-view.js';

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
  endpoint: {
    display: 'http://127.0.0.1:4123/v1/responses',
    class: 'loopback',
    notes: ['loopback target: nothing leaves this machine'],
  },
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

function build(overrides: Partial<D04HistoryInput> = {}, current: D04ConfigSnapshot | null = config()) {
  return buildD04View({ entries: [entry(overrides)], currentConfig: current, now: NOW });
}

describe('the boundary D04 was frozen to', () => {
  it('names the three delivered capabilities and the ones it refuses to grow', () => {
    const view = build();
    expect(view.boundaryNote).toContain('报告列表');
    expect(view.boundaryNote).toContain('打开报告');
    expect(view.boundaryNote).toContain('脱敏配置查看');
    expect(view.boundaryNote).toContain('首版明确不做');
    expect(view.boundaryNote).toContain('复杂筛选');
  });

  it('declares where the list actually comes from', () => {
    const view = build();
    expect(view.sourceNote).toContain('gui-reports');
    expect(view.sourceNote).toContain('含账号或云同步');
  });
});

describe('the snapshot stays apart from the current inputs', () => {
  it('shows the recorded configuration as its own rows', () => {
    const view = build({}, config({ mockScenario: 'fail-no-tools' }));
    const labels = view.entries[0]!.configRows.map((row) => row.label);
    expect(labels).toContain('模式');
    expect(labels).toContain('端点');
    expect(labels).toContain('Mock 场景');
    expect(labels).toContain('判定下限');
    expect(view.entries[0]!.configRows.find((row) => row.label === 'Mock 场景')?.value).toBe('pass');
    expect(view.currentRows.find((row) => row.label === 'Mock 场景')?.value).toBe('fail-no-tools');
  });

  it('does not write back into the current inputs while building', () => {
    const current = config();
    const before = JSON.stringify(current);
    const view = buildD04View({ entries: [entry()], currentConfig: current, now: NOW });
    expect(JSON.stringify(current)).toBe(before);
    expect(view.currentNote).toContain('不会改写当前输入');
    expect(view.currentNote).toContain('隐式请求');
  });

  it('leaves the current block honestly empty when no input was supplied', () => {
    const view = build({}, null);
    expect(view.currentRows).toHaveLength(0);
    expect(view.currentNote).toContain('当前输入未提供');
  });
});

describe('history keeps the mock badge and the report levels', () => {
  it('keeps a simulated run marked as simulated', () => {
    const view = build();
    expect(view.entries[0]!.mock).toBe(true);
    expect(view.entries[0]!.modeWord).toContain('模拟（不外发）');
  });

  it('marks a real run as outbound instead of hiding it', () => {
    const view = build({ mode: 'real', report: reportFactsFrom({ ...REPORT, mode: 'live' }) });
    expect(view.entries[0]!.mock).toBe(false);
    expect(view.entries[0]!.modeWord).toContain('会外发');
  });

  it('quotes both ceilings as levels and refuses to convert them', () => {
    const view = build();
    const rows = view.entries[0]!.redactionRows;
    expect(rows.find((row) => row.label.includes('protocolCeiling'))?.value).toBe('RESPONSES-COMPATIBLE');
    expect(rows.find((row) => row.label.includes('evidenceCeiling'))?.value).toBe('RESPONSES-COMPATIBLE');
    expect(view.entries[0]!.ceilingNote).toContain('不做数值相减');
    expect(view.entries[0]!.ceilingNote).toContain('不自创百分比');
  });
});

describe('a record that lost its file or its window loses the action', () => {
  it('keeps the row but drops the open link when the report file is gone', () => {
    const view = build({ reportMissing: true, reportPath: null, report: null });
    expect(view.entries[0]!.reportPresent).toBe(false);
    expect(view.entries[0]!.actionable).toBe(false);
    expect(view.entries[0]!.openHref).toBeNull();
    expect(view.entries[0]!.actionsNote).toContain('报告文件缺失');
    expect(view.missingFileNote).toContain('不给「打开报告」入口');
  });

  it('treats a record past the window as expired and not actionable', () => {
    const old = '2026-12-18T05:00:00.000Z';
    const view = build({ startedAt: old });
    expect(view.entries[0]!.stale).toBe(true);
    expect(view.entries[0]!.actionable).toBe(false);
    expect(view.entries[0]!.openHref).toBeNull();
    expect(view.entries[0]!.actionsNote).toContain('过期');
  });

  it('uses the frozen window rather than a made-up one', () => {
    expect(D04_STALE_AFTER_MS).toBe(24 * 60 * 60 * 1000);
    const justInside = new Date(Date.parse(NOW) - D04_STALE_AFTER_MS + 60_000).toISOString();
    expect(build({ startedAt: justInside }).entries[0]!.stale).toBe(false);
  });

  it('explains a report that outlived its record instead of hiding it', () => {
    const view = build({ recordMissing: true, config: null, state: '' });
    expect(view.entries[0]!.configMissing).toBe(true);
    expect(view.entries[0]!.actionsNote).toContain('没有运行记录');
    expect(view.entries[0]!.reportPresent).toBe(true);
    expect(view.entries[0]!.openHref).toBe('/report/h1');
  });
});

describe('an empty history and an unreadable one', () => {
  it('shows nothing collected rather than placeholder records', () => {
    const view = buildD04View({ entries: [], currentConfig: config(), now: NOW });
    expect(view.empty).toBe(true);
    expect(view.emptyNote).toContain('不显示占位记录');
    expect(view.emptyNote).toContain('不推测');
  });

  it('counts unreadable records instead of skipping them silently', () => {
    const view = buildD04View({ entries: [entry()], currentConfig: config(), unreadableCount: 2, now: NOW });
    expect(view.unreadableNote).toContain('2 个记录文件无法解析');
  });

  it('fills a missing field with 未提供 instead of a guessed value', () => {
    const view = build({ report: reportFactsFrom({ schemaVersion: '1.0' }) });
    const rows = view.entries[0]!.redactionRows;
    expect(rows[0]!.value).toContain(MISSING);
    expect(view.entries[0]!.verdictLevel).toBe(MISSING);
  });
});

describe('reading a record and a report defensively', () => {
  it('returns nothing for a report that is not an object', () => {
    expect(reportFactsFrom(null)).toBeNull();
    expect(reportFactsFrom('nope')).toBeNull();
  });

  it('returns nothing for a record without a written config', () => {
    expect(configSnapshotFrom({ runId: 'x' })).toBeNull();
    expect(configSnapshotFrom(null)).toBeNull();
  });

  it('reads the written config back into rows', () => {
    const snapshot = configSnapshotFrom({ runId: 'x', config: { mode: 'real', baseUrl: 'https://example.invalid/v1', scenarios: ['a'], allowRemote: true } });
    expect(snapshot?.mode).toBe('real');
    expect(snapshot?.allowRemote).toBe(true);
    expect(snapshot?.model).toBeNull();
  });

  it('selects an entry by run id, and nothing when the id is unknown or absent', () => {
    const view = build();
    expect(selectedEntry(view, 'h1')?.runId).toBe('h1');
    expect(selectedEntry(view, 'nope')).toBeNull();
    expect(selectedEntry(view, null)).toBeNull();
  });
});
