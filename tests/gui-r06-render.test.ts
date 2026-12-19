/**
 * What the R06 panel actually prints. The rules it repeats are the frozen ones, so a
 * regression here is a contract regression: the unchecked label, the file-not-the-page
 * sentence, and the not-delivered list all have to survive into the markup.
 */
import { describe, expect, it } from 'vitest';
import { buildR06View } from '../src/gui/r06-view.js';
import { renderR06Page } from '../src/gui/r06/render.js';

function view(overrides: Record<string, unknown> = {}) {
  return buildR06View({
    source: 'unit-test',
    formats: [
      { key: 'md', label: 'Markdown', measured: false, basis: '本版未重复执行导出' },
      { key: 'pdf', label: 'PDF', measured: false, basis: '分页修复由作者审计测试覆盖，本版未重复导出' },
    ],
    exports: [
      { format: 'HTML (sop.html)', sizeBytes: 595642, sha256: 'D7C6D4B288E75EEF', when: '2026-12-19 21:45', phase: 'baseline', note: '修复前产物' },
    ],
    recovery: [{ key: 'f02', label: '失败重跑回滚', established: true, basis: '作者审计测试 8/8' }],
    privacy: [{ key: 'readonly', label: '实际发送与声明一致', established: null, basis: '本版未覆盖真实端点' }],
    notDelivered: ['R05 重新生成与合并：条件未满足，不交付'],
    ...overrides,
  });
}

describe('the R06 page states what it knows and what it does not', () => {
  const html = renderR06Page(view(), { css: '.page{color:#000}', homeHref: '/' });

  it('prints each format with its basis and the unchecked label', () => {
    expect(html).toContain('Markdown');
    expect(html).toContain('PDF');
    expect(html).toContain('未在本版复核');
    expect(html).toContain('本版未重复执行导出');
  });

  it('repeats the file-not-the-page rule and the no-merge rule', () => {
    expect(html).toContain('最终导出文件');
    expect(html).toContain('不能替代这一步');
    expect(html).toContain('不得合并为一个状态');
  });

  it('keeps baseline artifacts labelled as pre-fix', () => {
    expect(html).toContain('前置基线（修复前）');
    expect(html).toContain('D7C6D4B288E75EEF');
    expect(html).toContain('595,642 B');
  });

  it('renders an unestablished fact as 未提供, not as a pass', () => {
    expect(html).toContain('未提供');
    expect(html).toContain('本版未覆盖真实端点');
  });

  it('lists what this version does not deliver', () => {
    expect(html).toContain('本版不交付的部分');
    expect(html).toContain('R05 重新生成与合并');
  });

  it('stays a read-only panel: no input controls and no search', () => {
    expect(html).not.toContain('<input');
    expect(html).not.toContain('搜索');
  });

  it('escapes a basis that tries to reach the markup', () => {
    const hostile = renderR06Page(
      view({ formats: [{ key: 'md', label: 'Markdown', measured: false, basis: '<script>alert(1)</script>' }] }),
      { css: '.page{color:#000}', homeHref: '/' },
    );
    expect(hostile).not.toContain('<script>alert(1)</script>');
    expect(hostile).toContain('&lt;script&gt;');
  });
});
