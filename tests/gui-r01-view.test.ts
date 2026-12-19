/**
 * R01 must not summarise. These cases hold the two rules a reviewer checks first: the
 * five dimensions stay separate and a missing one prints 未提供 rather than a pass, and
 * a snapshot past its window cannot keep offering actions.
 */
import { describe, expect, it } from 'vitest';
import { buildR01View, dimensionOrder, type R01Dimension, type R01Project, type R01ProjectInput, type R01View } from '../src/gui/r01-view.js';

const NOW = '2026-12-20T04:00:00.000Z';

function project(overrides: Partial<R01ProjectInput> = {}): R01ProjectInput {
  return {
    id: 'codex-compat',
    name: 'codex-compat（本仓）',
    source: 'repo:codex-compat',
    snapshotAt: NOW,
    dimensions: [
      { key: 'processing', value: '本地可跑：HEAD bbd8ad0', basis: 'git status' },
      { key: 'privacy', value: '确认绑定实际发送', basis: '人工核实' },
      { key: 'verification', value: '随仓报告 2 份', basis: 'examples/*/report.json' },
      { key: 'documentation', value: 'docs/*.md 13 页', basis: '目录计数' },
      { key: 'export', value: 'json/md/html', basis: 'examples 导出产物' },
    ],
    ...overrides,
  };
}

function first(view: R01View): R01Project {
  const [project] = view.projects;
  if (project === undefined) {
    throw new Error('expected the view to hold at least one project');
  }
  return project;
}

function dimension(project: R01Project, key: string): R01Dimension | undefined {
  return project.dimensions.find((entry) => entry.key === key);
}

describe('the R01 view separates five dimensions', () => {
  it('keeps the fixed order and the five labels apart', () => {
    const view = buildR01View({ projects: [project()], now: NOW });
    const shown = first(view);
    expect(shown.dimensions.map((entry) => entry.key)).toEqual(dimensionOrder());
    expect(shown.dimensions.map((entry) => entry.label)).toEqual(['处理', '隐私', '核验', '文档', '导出']);
  });

  it('prints a missing dimension as 未提供 and never as a pass', () => {
    const view = buildR01View({
      projects: [
        project({
          dimensions: [
            { key: 'privacy', value: null, basis: '未采集：需要人工核实' },
            { key: 'export', value: 'json', basis: 'examples' },
          ],
        }),
      ],
      now: NOW,
    });
    const shown = first(view);
    const privacy = dimension(shown, 'privacy');
    expect(privacy?.display).toBe('未提供');
    expect(privacy?.missing).toBe(true);
    expect(privacy?.state).toBe('unknown');
    expect(shown.missingDimensions).toBe(1);
    expect(shown.notes.join(' ')).toContain('未采集的维度：隐私');
  });

  it('says it does not fuse the dimensions into one badge', () => {
    const view = buildR01View({ projects: [project()], now: NOW });
    expect(view.separationNote).toContain('不合并成一个徽章');
    expect(view.separationNote).toContain('也不新增五套状态机');
    expect(view.banner).toContain('只读');
  });

  it('labels an unknown dimension key instead of crashing on it', () => {
    const view = buildR01View({
      projects: [project({ dimensions: [{ key: 'custom' as never, value: '有值', basis: '来自新采集器' }] })],
      now: NOW,
    });
    expect(dimension(first(view), 'custom')?.label).toBe('custom');
  });
});

describe('the R01 view refuses actions on an expired snapshot', () => {
  it('marks a snapshot older than the window as not actionable', () => {
    const view = buildR01View({ projects: [project({ snapshotAt: '2026-12-19T03:00:00.000Z' })], now: NOW });
    const shown = first(view);
    expect(shown.stale).toBe(true);
    expect(shown.actionable).toBe(false);
    expect(shown.actionNote).toContain('不可继续操作');
    expect(shown.actionNote).toContain('需要重新采集');
  });

  it('keeps a fresh snapshot ok, and still does not call it a verdict', () => {
    const view = buildR01View({ projects: [project()], now: NOW });
    const shown = first(view);
    expect(shown.stale).toBe(false);
    expect(shown.actionable).toBe(true);
    expect(shown.actionNote).toContain('可以查看');
    expect(shown.actionNote).toContain('不是对结果的判定');
  });

  it('treats an explicitly evicted project as expired even with no timestamp', () => {
    const view = buildR01View({
      projects: [project({ snapshotAt: null, stale: true, staleReason: '已被驱逐' })],
      now: NOW,
    });
    const shown = first(view);
    expect(shown.stale).toBe(true);
    expect(shown.actionable).toBe(false);
    expect(shown.actionNote).toContain('已被驱逐');
  });

  it('does not invent staleness when no clock was supplied', () => {
    const view = buildR01View({ projects: [project({ snapshotAt: '2026-01-01T00:00:00.000Z' })] });
    expect(first(view).stale).toBe(false);
  });
});

describe('the R01 view on an empty snapshot', () => {
  it('states there is nothing collected instead of showing placeholder projects', () => {
    const view = buildR01View({ projects: [], now: NOW });
    expect(view.empty).toBe(true);
    expect(view.projects).toHaveLength(0);
    expect(view.emptyNote).toContain('不显示占位项目');
    expect(view.emptyNote).toContain('也不推测状态');
  });

  it('repeats the snapshot time when one was supplied', () => {
    const view = buildR01View({ generatedAt: NOW, projects: [project()], now: NOW });
    expect(view.snapshotNote).toContain(NOW);
    expect(view.snapshotNote).toContain('过期项不可继续操作');
  });
});
