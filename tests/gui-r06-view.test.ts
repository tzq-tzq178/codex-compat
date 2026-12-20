/**
 * R06 claims availability only with the measurement behind it. These cases hold that
 * line: an unchecked format reads 未在本版复核, a baseline artifact is never dressed up
 * as this round's evidence, and a fact that was not established reads 未提供.
 */
import { describe, expect, it } from 'vitest';
import { buildR06View, type R06FormatInput } from '../src/gui/r06-view.js';

function format(overrides: Partial<R06FormatInput> = {}): R06FormatInput {
  return { key: 'md', label: 'Markdown', measured: true, available: true, basis: '本轮实跑导出成功', ...overrides };
}

describe('the R06 view never claims an unchecked format', () => {
  it('reads 未在本版复核 when nothing was measured', () => {
    const view = buildR06View({
      source: 'unit',
      formats: [format({ measured: false, basis: '生成逻辑在树内；本版未重复执行导出' })],
    });
    expect(view.formats[0]!.availability).toBe('unmeasured');
    expect(view.formats[0]!.display).toBe('未在本版复核');
    expect(view.formats[0]!.basis).toContain('未重复执行导出');
  });

  it('maps a measured format to 可用 or 不可用, and an unfinished check to 条件可用', () => {
    const view = buildR06View({
      source: 'unit',
      formats: [
        format({ key: 'md' }),
        format({ key: 'zip', available: false, basis: '打包失败用例未通过' }),
        format({ key: 'html', available: undefined, basis: '只确认了生成逻辑，未跑失败用例' }),
      ],
    });
    expect(view.formats.map((entry) => entry.display)).toEqual(['可用', '不可用', '条件可用']);
  });

  it('keeps a baseline artifact visibly apart from this round', () => {
    const view = buildR06View({
      source: 'unit',
      formats: [format({ measured: false })],
      exports: [
        { format: 'HTML (sop.html)', sizeBytes: 595642, sha256: 'D7C6D4B288E75EEF', when: '2026-12-19 21:45', phase: 'baseline', note: '修复前产物' },
        { format: 'HTML (rerun)', sizeBytes: 595600, sha256: 'abcdef0123456789', when: null, phase: 'verified', note: '本轮重跑' },
      ],
    });
    expect(view.exports.map((entry) => entry.phaseLabel)).toEqual(['前置基线（修复前）', '本版已复核']);
  });

  it('leaves an absent size or hash as 未提供 instead of a zero', () => {
    const view = buildR06View({
      source: 'unit',
      formats: [format()],
      exports: [{ format: 'PDF', sizeBytes: null, sha256: null, when: null, phase: 'baseline', note: '未留档' }],
    });
    expect(view.exports[0]!.sizeDisplay).toBe('未提供');
    expect(view.exports[0]!.sha256).toBeNull();
  });

  it('marks a fact that was not established as 未提供 rather than as met', () => {
    const view = buildR06View({
      source: 'unit',
      formats: [format()],
      recovery: [{ key: 'ra08', label: '目标不可写', established: null, basis: '本版没有实跑' }],
      privacy: [{ key: 'binding', label: '确认绑定发送', established: true, basis: '阶段3 实机证据' }],
    });
    expect(view.recovery[0]!.state).toBe('unknown');
    expect(view.recovery[0]!.display).toBe('未提供');
    expect(view.privacy[0]!.display).toBe('已确立');
  });

  it('states the two separation rules it cannot bend', () => {
    const view = buildR06View({ source: 'unit', formats: [format()] });
    expect(view.separationNote).toContain('不得合并为一个状态');
    expect(view.finalFileRule).toContain('最终导出文件');
    expect(view.finalFileRule).toContain('不能替代');
  });

  it('carries the not-delivered list through so the page cannot stay silent about it', () => {
    const view = buildR06View({
      source: 'unit',
      formats: [format()],
      notDelivered: ['R05 重新生成与合并：条件未满足，不交付', 'D05 延后'],
    });
    expect(view.notDelivered).toHaveLength(2);
    expect(view.notDelivered[0]!).toContain('条件未满足');
  });

  it('shows an empty state instead of placeholder formats', () => {
    const view = buildR06View({ source: 'unit', formats: [], exports: [] });
    expect(view.empty).toBe(true);
    expect(view.emptyNote).toContain('不显示占位格式');
  });

  it('carries the three confirmation lines as data, all of them (A4)', () => {
    const view = buildR06View({ source: 'unit', formats: [format()] });
    expect(view.confirmation.target).not.toBe('');
    expect(view.confirmation.formatScope).not.toBe('');
    expect(view.confirmation.afterExport).not.toBe('');
    expect(view.confirmation.formatScope).toContain('只产出一种格式');
    expect(view.confirmation.afterExport).toContain('保持不变');
  });

  it('offers no export button when no execution side is configured (A4)', () => {
    const view = buildR06View({ source: 'unit', formats: [format()] });
    expect(view.exportRunner.configured).toBe(false);
    expect(view.exportRunner.display).toContain('不提供导出按钮');
    expect(view.exportRunner.note).toContain('REC2SOP_PYTHON');
  });

  it('keeps one privacy fact from being read as the other (A4)', () => {
    const view = buildR06View({ source: 'unit', formats: [format()] });
    expect(view.privacyDependencyNote).toContain('无法确立');
    expect(view.privacyDependencyNote).toContain('两项都确立之前');
  });
});


describe('the R06 failure paths are recorded instead of being summarised away', () => {
  const failure = {
    key: 'ra08-unwritable',
    label: '目标不可写（R-A08）',
    scope: 'Markdown（页面入口）',
    expected: '导出失败且不报成功',
    actual: 'HTTP 500 + EPERM: operation not permitted, mkdir',
    evidence: 'gui-acceptance/05-R06/evidence/a4-failures/ra08-md-denied.html',
  };

  it('carries the failure rows through to the view', () => {
    const view = buildR06View({ source: 'rec2sop 30387ed', formats: [], failures: [failure] });
    expect(view.failures).toHaveLength(1);
    expect(view.failures[0]!.actual).toContain('EPERM');
    expect(view.failures[0]!.evidence).toContain('ra08-md-denied.html');
  });

  it('keeps the unwritable-target fact established once it was really run', () => {
    const view = buildR06View({
      source: 'rec2sop 30387ed',
      formats: [],
      recovery: [{ key: 'ra08-unwritable', label: '目标文件不可写（R-A08）', established: true, basis: '2026-12-20 08:03 页面入口实跑' }],
    });
    expect(view.recovery[0]!.display).toBe('已确立');
    expect(view.recovery[0]!.state).toBe('ok');
  });

  it('reports no failure table at all when nothing was run', () => {
    const view = buildR06View({ source: 'rec2sop 30387ed', formats: [] });
    expect(view.failures).toHaveLength(0);
  });
});