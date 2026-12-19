/**
 * Stage 3 (frozen matrix §B.8) — the R04 editor's rules, all of them testable without a browser:
 * basic add/edit/delete and ordering, the undo stack, evidence rebinding as a product change
 * (undo entry + stale quality + invalidated verification), bidirectional location including
 * one-frame-many-steps and a step with no evidence, and the 1..500 range that must not be
 * exceeded. Merging, splitting and gap filling are deferred by the frozen row, so the page
 * reports them as deferred rather than pretending.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  R04Document,
  buildR04Document,
  evidenceResolvable,
  frameSummary,
  locateFrame,
  locateStep,
  type R04EvidenceRef,
  type R04StepInput,
} from '../src/gui/r04-view.js';

function evidence(overrides: Partial<R04EvidenceRef> = {}): R04EvidenceRef {
  return {
    kind: 'keyframe',
    frameIndex: 1,
    frameId: 'frame_0001',
    timestampSeconds: 0,
    source: 'scene',
    legacyFields: [],
    ...overrides,
  };
}

function step(overrides: Partial<R04StepInput> = {}): R04StepInput {
  return {
    title: '画面 1',
    detail: '打开设置页面。',
    frameIndex: 1,
    rawFrameIndex: 1,
    click: null,
    timestampSeconds: 0,
    evidence: evidence(),
    status: 'pending',
    statusReasons: ['bound to keyframe'],
    ...overrides,
  };
}

/** A five-step document exercising every shape the frozen acceptance names. */
function document(): R04Document {
  return buildR04Document([
    step({ title: '首帧步骤', evidence: evidence({ frameIndex: 1, frameId: 'frame_0001', source: 'scene' }) }),
    step({ title: '精修帧步骤', evidence: evidence({ frameIndex: 2, frameId: 'frame_0002', source: 'sample' }) }),
    step({ title: '无证据步骤', evidence: null, frameIndex: null, rawFrameIndex: null, status: 'pending' }),
    step({ title: '同帧第二步', evidence: evidence({ frameIndex: 1, frameId: 'frame_0001', timestampSeconds: 0.4 }), status: 'verified' }),
    step({
      title: '末帧步骤',
      evidence: evidence({ frameIndex: 5, frameId: 'frame_0005', source: 'scene', legacyFields: ['evidence_legacy_id', 'old_score'] }),
    }),
  ]);
}

describe('R04: the five frozen acceptance shapes are visible', () => {
  it('reports one frame carrying several steps instead of merging them', () => {
    const doc = document();
    const view = doc.view();
    expect(view.sharedFrames).toEqual([1]);
    const located = locateFrame(doc, 1);
    expect(located.matchedSteps).toEqual([1, 4]);
    expect(located.message).toContain('同时对应 2 步');
  });

  it('states a step with no evidence instead of pointing at a nearby frame', () => {
    const doc = document();
    const located = locateStep(doc, 3);
    expect(located.frameIndex).toBeNull();
    expect(located.message).toContain('没有证据可定位');
    expect(doc.view().unevidenced).toBe(1);
  });

  it('names the first, last, refined and generated frames', () => {
    const summary = frameSummary(document());
    expect(summary.first).toBe(1);
    expect(summary.last).toBe(5);
    expect(summary.refined).toEqual([2]);
    expect(summary.generated).toEqual([1, 4, 5]);
  });

  it('keeps legacy evidence fields and reports them', () => {
    const view = document().view();
    expect(view.legacyEvidence).toEqual([5]);
  });
});

describe('R04: structural operations never duplicate or drop a step', () => {
  it('adds a step at the requested position and renumbers the rest', () => {
    const doc = document();
    doc.addStep(step({ title: '插入的步骤' }), 2);
    const positions = doc.view().steps.map((entry) => entry.position);
    expect(positions).toEqual([1, 2, 3, 4, 5, 6]);
    expect(doc.view().steps[1]?.title).toBe('插入的步骤');
    expect(doc.view().counts.total).toBe(6);
  });

  it('moves a step without leaving a hole or a copy behind', () => {
    const doc = document();
    doc.moveStep(4, 2);
    const titles = doc.view().steps.map((entry) => entry.title);
    expect(titles).toEqual(['首帧步骤', '同帧第二步', '精修帧步骤', '无证据步骤', '末帧步骤']);
    expect(new Set(doc.view().steps.map((entry) => entry.title)).size).toBe(5);
  });

  it('deletes a step and refuses to go below one step', () => {
    const doc = document();
    doc.deleteStep(3);
    expect(doc.view().counts.total).toBe(4);
    const single = buildR04Document([step()]);
    single.deleteStep(1);
    expect(single.view().counts.total).toBe(1);
    expect(single.view().refusal).toContain('低于有效范围');
    expect(single.view().bounds.atMin).toBe(true);
  });

  it('refuses a change past 500 steps and keeps the document untouched', () => {
    const atMax = buildR04Document(Array.from({ length: 500 }, (_, index) => step({ title: `第 ${index + 1} 步` })));
    const before = atMax.view().counts.total;
    atMax.addStep(step({ title: 'the 501st' }));
    expect(atMax.view().counts.total).toBe(before);
    expect(atMax.view().refusal).toContain('上限 500');
    expect(atMax.view().bounds.atMax).toBe(true);
  });
});

describe('R04: evidence rebinding is a product change', () => {
  it('puts a rebinding on the undo stack and restores the previous binding', () => {
    const doc = document();
    doc.rebindEvidence(1, evidence({ frameIndex: 3, frameId: 'frame_0003' }));
    expect(doc.view().steps[0]?.evidence?.frameIndex).toBe(3);
    expect(doc.view().undo.available).toBe(true);
    doc.undo();
    expect(doc.view().steps[0]?.evidence?.frameIndex).toBe(1);
    doc.redo();
    expect(doc.view().steps[0]?.evidence?.frameIndex).toBe(3);
  });

  it('invalidates the verification result the step used to carry', () => {
    const doc = document();
    doc.rebindEvidence(4, evidence({ frameIndex: 2, frameId: 'frame_0002', source: 'sample' }));
    const moved = doc.view().steps[3];
    expect(moved?.verification.invalidated).toBe(true);
    expect(moved?.verification.status).toBe('pending');
    expect(moved?.verification.reasons.join(' ')).toContain('原核验结果失效');
    expect(doc.view().invalidated).toBe(1);
  });

  it('marks the quality result stale after any product change', () => {
    const doc = document();
    expect(doc.view().qualityStale).toBe(false);
    doc.updateStep(2, { detail: '人工改写后的步骤说明。' });
    expect(doc.view().qualityStale).toBe(true);
    expect(doc.view().qualityNote).toContain('需要重算');
  });

  it('never invents evidence when the rebinding target cannot be located', () => {
    const doc = document();
    doc.rebindEvidence(2, evidence({ frameIndex: 0, frameId: '' }));
    const failed = doc.view().steps[1];
    expect(failed?.evidence).toBeNull();
    expect(failed?.verification.invalidated).toBe(true);
    expect(failed?.statusReasons.join(' ')).toContain('未伪造证据');
    expect(doc.view().unevidenced).toBe(2);
    expect(evidenceResolvable(evidence({ frameIndex: 0, frameId: '' }))).toBe(false);
  });

  it('treats an explicit unbinding the same way: no evidence, no surviving result', () => {
    const doc = document();
    doc.rebindEvidence(1, null);
    expect(doc.view().steps[0]?.evidence).toBeNull();
    expect(doc.view().steps[0]?.verification.invalidated).toBe(true);
    expect(doc.view().steps[0]?.statusReasons.join(' ')).toContain('未伪造替代证据');
  });
});

describe('R04: the file-level quality claim is quoted, then marked stale', () => {
  const sample = JSON.parse(readFileSync(new URL('../src/gui/r04/samples/sop-mock-real.json', import.meta.url), 'utf8')) as unknown;

  it('reads the real mock sample without inventing anything', () => {
    const doc = R04Document.fromStepsFile(sample);
    const view = doc.view();
    expect(view.counts.total).toBe(10);
    expect(view.file.mock).toBe(true);
    expect(view.file.modelCalls).toBe(0);
    expect(view.file.qualityScore).toBe(95);
    expect(view.file.qualityGrade).toBe('A');
    expect(view.file.statusCounts.pending).toBe(10);
    expect(view.file.statusCounts.verified).toBe(0);
    expect(view.file.issues).toHaveLength(1);
    expect(view.fileStale).toBe(false);
    expect(view.steps.every((entry) => entry.evidence !== null)).toBe(true);
  });

  it('stops quoting the file claim as current once the document changes', () => {
    const doc = R04Document.fromStepsFile(sample);
    doc.updateStep(1, { detail: '人工改写。' });
    const view = doc.view();
    expect(view.fileStale).toBe(true);
    expect(view.fileNote).toContain('不得把它们当作当前结论');
    expect(view.file.qualityScore).toBe(95);
  });
});

describe('R04: undo and redo cover the editor own operations', () => {
  it('offers no undo before anything happened and no redo after a new operation', () => {
    const doc = document();
    expect(doc.view().undo.available).toBe(false);
    expect(doc.view().redo.available).toBe(false);
    doc.deleteStep(5);
    expect(doc.view().undo.available).toBe(true);
    doc.undo();
    expect(doc.view().redo.available).toBe(true);
    doc.redo();
    expect(doc.view().redo.available).toBe(false);
  });

  it('undoes a manual edit back to the file’s text', () => {
    const doc = document();
    doc.updateStep(1, { title: '手改标题' });
    expect(doc.view().steps[0]?.title).toBe('手改标题');
    doc.undo();
    expect(doc.view().steps[0]?.title).toBe('首帧步骤');
  });

  it('labels the deferred operations rather than hiding them', () => {
    const view = document().view();
    expect(view.deferred.join(' ')).toContain('合并');
    expect(view.deferred.join(' ')).toContain('拆分');
    expect(view.deferred.join(' ')).toContain('复杂补漏');
  });
});
