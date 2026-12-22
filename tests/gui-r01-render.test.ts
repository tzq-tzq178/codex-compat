/**
 * The R01 renderer is string → HTML, so it has to hold three things: the five rows are
 * printed separately, a missing dimension reaches the page as `未提供`, and an expired
 * snapshot says so instead of looking actionable. Values come from a snapshot file, so
 * escaping is part of the contract.
 */
import { describe, expect, it } from 'vitest';
import { buildR01View } from '../src/gui/r01-view.js';
import { renderR01Page } from '../src/gui/r01/render.js';

const NOW = '2026-12-20T04:00:00.000Z';
const OPTIONS = { css: '/* css */', homeHref: '/', live: true };

function page(overrides: Partial<Parameters<typeof buildR01View>[0]> = {}): string {
  const view = buildR01View({
    projects: [
      {
        id: 'codex-compat',
        name: 'codex-compat（本仓）',
        source: 'repo:codex-compat',
        snapshotAt: NOW,
        dimensions: [
          { key: 'processing', value: 'HEAD bbd8ad0', basis: 'git status' },
          { key: 'privacy', value: null, basis: '未采集：需要人工核实' },
          { key: 'verification', value: '2 份报告', basis: 'examples/*/report.json' },
          { key: 'documentation', value: '13 页', basis: 'docs 计数' },
          { key: 'export', value: 'json/md/html', basis: 'examples' },
        ],
      },
    ],
    now: NOW,
    ...overrides,
  });
  return renderR01Page(view, OPTIONS);
}

describe('the R01 page', () => {
  it('prints the five dimensions as five rows, with 未提供 where nothing was collected', () => {
    const html = page();
    expect(html).toContain('<h2>项目视图</h2>');
    for (const label of ['处理', '隐私', '核验', '文档', '导出']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('未提供');
    expect(html).toContain('未采集：需要人工核实');
  });

  it('marks an expired snapshot and offers no action for it', () => {
    const html = renderR01Page(
      buildR01View({
        projects: [
          {
            id: 'rec2sop',
            name: 'rec2sop',
            source: 'repo:rec2sop',
            snapshotAt: '2026-12-18T00:00:00.000Z',
            dimensions: [{ key: 'processing', value: 'x', basis: 'git' }],
          },
        ],
        now: NOW,
      }),
      OPTIONS,
    );
    expect(html).toContain('快照已过期');
    expect(html).toContain('本页不给该项目提供任何后续操作');
  });

  it('states an empty snapshot plainly and draws no table', () => {
    const html = renderR01Page(buildR01View({ projects: [], now: NOW }), OPTIONS);
    expect(html).toContain('不显示占位项目');
    expect(html).toContain('也不推测状态');
    expect(html).not.toContain('<table');
  });

  it('says on the page that the dimensions are not fused into a badge', () => {
    const html = page();
    expect(html).toContain('不合并成一个徽章');
    expect(html).toContain('也不新增五套状态机');
  });

  it('escapes a snapshot value instead of letting it into the markup', () => {
    const html = renderR01Page(
      buildR01View({
        projects: [
          {
            id: 'x',
            name: '<img src=x onerror=alert(1)>',
            source: 'repo:x',
            snapshotAt: NOW,
            dimensions: [{ key: 'processing', value: '<script>alert(1)</script>', basis: 'probe' }],
          },
        ],
        now: NOW,
      }),
      OPTIONS,
    );
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;script&gt;');
  });
});
