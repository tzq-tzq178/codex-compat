/**
 * What a reader of the R04 page actually sees: a step with no evidence says so, a frame shared
 * by two steps is flagged instead of resolved, a refused operation explains itself without
 * changing the document, legacy evidence fields are kept, and nothing on the page claims a
 * verification result the model invalidated.
 */
import { describe, expect, it } from 'vitest';
import { renderR04Page } from '../src/gui/r04/render.js';
import { buildR04Document, type R04EvidenceRef, type R04StepInput } from '../src/gui/r04-view.js';

const CSS = ':root{}';
const OPTIONS = { css: CSS, homeHref: '/', live: false } as const;

function evidence(overrides: Partial<R04EvidenceRef> = {}): R04EvidenceRef {
  return { kind: 'keyframe', frameIndex: 1, frameId: 'frame_0001', timestampSeconds: 0, source: 'scene', legacyFields: [], ...overrides };
}

function step(overrides: Partial<R04StepInput> = {}): R04StepInput {
  return { title: '画面 1', detail: '打开设置页面。', frameIndex: 1, rawFrameIndex: 1, click: null, timestampSeconds: 0, evidence: evidence(), status: 'pending', statusReasons: ['bound to keyframe'], ...overrides };
}

function page(doc = buildR04Document([step(), step({ title: '同帧第二步', evidence: evidence({ timestampSeconds: 0.4 }) }), step({ title: '无证据步骤', evidence: null, frameIndex: null, rawFrameIndex: null })])): string {
  return renderR04Page(doc.view(), OPTIONS);
}

describe('the R04 page states what it knows', () => {
  it('prints the missing-evidence sentence for a step with no evidence', () => {
    const html = page();
    expect(html).toContain('该步没有证据');
    expect(html).toContain('不代替性地指向相近画面');
    expect(html).toContain('无证据</span>');
  });

  it('flags a frame shared by several steps and refuses to pick one', () => {
    const html = page();
    expect(html).toContain('以下画面被多步引用');
    expect(html).toContain('本页不做自动归属');
  });

  it('lists the deferred operations with their frozen disposition', () => {
    const html = page();
    expect(html).toContain('冻结处置为延后的操作');
    expect(html).toContain('合并（几步合成一步）：冻结处置为延后');
    expect(html).toContain('拆分（一步拆成几步）：冻结处置为延后');
  });

  it('keeps legacy evidence fields visible instead of rewriting them', () => {
    const doc = buildR04Document([step({ evidence: evidence({ legacyFields: ['evidence_legacy_id'] }) })]);
    const html = renderR04Page(doc.view(), OPTIONS);
    expect(html).toContain('当前 schema 未定义的证据字段');
    expect(html).toContain('evidence_legacy_id');
  });

  it('shows the boundary and never claims a verdict', () => {
    const html = page();
    expect(html).toContain('调用边界');
    expect(html).not.toContain('判定通过');
    expect(html).toContain('不连接录像、不重跑检测');
  });

  it('explains a refused operation without changing the page content', () => {
    const doc = buildR04Document([step()]);
    doc.deleteStep(1);
    const html = renderR04Page(doc.view(), OPTIONS);
    expect(html).toContain('上次操作被拒绝');
    expect(html).toContain('文档内容未改变');
    expect(html).toContain('当前只有 1 步');
  });

  it('marks an invalidated verification result on the step', () => {
    const doc = buildR04Document([step({ evidence: evidence({ frameIndex: 2, frameId: 'frame_0002' }), status: 'verified' })]);
    doc.rebindEvidence(1, evidence({ frameIndex: 3, frameId: 'frame_0003' }));
    const html = renderR04Page(doc.view(), OPTIONS);
    expect(html).toContain('原核验结果已失效');
    expect(html).toContain('证据已重新绑定：原核验结果失效，需重新核验');
  });
});
