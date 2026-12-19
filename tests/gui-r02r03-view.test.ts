/**
 * R02/R03 hold the frozen matrix §B.7 rules as behaviour: one task state behind both
 * pages, a layered privacy display, and a confirmation that stops being an authorisation
 * the moment the content it refers to changes.
 */
import { describe, expect, it } from 'vitest';
import {
  BANNED_CLAIMS,
  PREVIEW_LABEL,
  buildR02View,
  buildR03View,
  cancelWorkflow,
  editPreviewWorkflow,
  previewWorkflow,
  type WorkflowState,
} from '../src/gui/r02r03-view.js';

function state(overrides: Partial<WorkflowState> = {}): WorkflowState {
  return {
    taskId: 'wf-demo-01',
    stage: 'previewed',
    sourceFile: 'demo/recording.mp4',
    frames: { total: 24, framedPreview: 24, sentCopy: null },
    redaction: { status: 'unverifiable', note: '无法展示真实发送副本' },
    outbound: {
      endpoint: 'http://127.0.0.1:4123/v1',
      model: 'qwen3-vl-plus',
      sentItems: '打码后的关键帧图像与步骤文本',
      scopeNote: '只有打码后的图像与步骤文本外发',
    },
    confirmation: {
      at: '2026-12-20T04:40:12.000Z',
      fingerprint: 'frames-24-24',
      currentFingerprint: 'frames-24-24',
      valid: true,
      note: '确认对应的就是当前内容',
    },
    modelCalls: 0,
    progress: { stageWord: '尚未开始', done: null, total: null },
    failure: null,
    openDefects: [
      { id: 'F-03', title: '打码元数据不一致', whyStatusIsNotEnough: '数值不能作为关闭依据' },
      { id: 'R-01', title: '导出未继承打码', whyStatusIsNotEnough: '导出成功不等于隐私链路通过' },
    ],
    mockRun: true,
    refused: null,
    ...overrides,
  };
}

describe('the R02 privacy layers stay three, and labelled', () => {
  it('shows preview / sent copy / outbound separately', () => {
    const view = buildR02View(state());
    expect(view.layers.map((layer) => layer.key)).toEqual(['preview', 'sentCopy', 'outbound']);
    expect(view.layers[0]?.label).toBe('预览层');
    expect(view.layers.map((layer) => layer.basis).join(' ')).toContain('不经过任何模型');
  });
});

describe('nothing here claims redaction it cannot prove', () => {
  it('calls a framing preview a framing preview', () => {
    const view = buildR02View(state());
    expect(view.previewLabel).toBe(PREVIEW_LABEL);
    expect(view.previewLabel).toContain('原图未打码');
    expect(view.previewLabel).not.toContain('已打码');
  });

  it('writes 无法核实 when the sent copy cannot be shown', () => {
    const view = buildR02View(state());
    const sentCopy = view.layers.find((layer) => layer.key === 'sentCopy');
    expect(sentCopy?.state).toBe('unverifiable');
    expect(sentCopy?.value).toBe('无法核实');
  });

  it('keeps the banned promises on the record', () => {
    const view = buildR02View(state());
    expect(view.bannedClaims).toEqual(BANNED_CLAIMS);
    expect(view.bannedClaims).toContain('已安全脱敏');
  });

  it('names the outbound meaning in the confirmation action itself', () => {
    const view = buildR02View(state());
    expect(view.confirmAction).toContain('确认并发送到 http://127.0.0.1:4123/v1');
    expect(view.confirmAction).toContain('会外发：打码后的关键帧图像与步骤文本');
    expect(view.confirmAction).not.toContain('下一步');
  });
});

describe('the confirmation is an authorisation for one specific content', () => {
  it('refuses to confirm before a preview exists', () => {
    const view = buildR02View(state({ stage: 'imported' }));
    expect(view.canConfirm).toBe(false);
    expect(view.confirmBlockers.join(' ')).toContain('尚未生成预览');
  });

  it('refuses to confirm once the task has started', () => {
    const view = buildR02View(state({ stage: 'processing' }));
    expect(view.canConfirm).toBe(false);
    expect(view.confirmBlockers.join(' ')).toContain('确认不再可用');
  });

  it('invalidates an old confirmation when the preview is regenerated', () => {
    const regenerated = previewWorkflow(state());
    expect(regenerated.confirmation.valid).toBe(false);
    expect(regenerated.confirmation.note).toContain('不再对应当前内容');
  });

  it('invalidates an old confirmation when the preview is edited', () => {
    const edited = editPreviewWorkflow(state(), 18, '手动调整了加框帧数');
    expect(edited.frames.framedPreview).toBe(18);
    expect(edited.confirmation.valid).toBe(false);
    expect(edited.confirmation.note).toContain('手动调整了加框帧数');
  });
});

describe('the preview, edit and cancel paths never call a model', () => {
  it('keeps model calls at zero through preview, edit and cancel', () => {
    const previewed = previewWorkflow(state({ stage: 'imported', modelCalls: 0 }));
    const edited = editPreviewWorkflow(previewed, 20, 'edit');
    const cancelled = cancelWorkflow(edited, '操作员取消');
    expect([previewed.modelCalls, edited.modelCalls, cancelled.modelCalls]).toEqual([0, 0, 0]);
    expect(buildR02View(cancelled).modelCallsLine).toContain('0 次');
  });
});

describe('the R03 page reads the same task state as R02', () => {
  it('reports the same task id and content fingerprint', () => {
    const current = state();
    const r02 = buildR02View(current);
    const r03 = buildR03View(current);
    expect(r03.taskId).toBe(r02.taskId);
    expect(r03.contentFingerprint).toBe(r02.confirmation.currentFingerprint);
  });

  it('shows the stage that actually failed, with only workable recoveries', () => {
    const failing = state({
      stage: 'failed',
      progress: { stageWord: '抽取关键帧', done: 3, total: 24 },
      failure: {
        stageWord: '视觉核验（第 4 帧）',
        reason: 'HTTP 429 Too Many Requests',
        recoveries: [
          { label: '重试这一帧', available: true, note: '只重发这一帧' },
          { label: '跳过并继续', available: false, note: '本构建不提供跳过' },
        ],
      },
    });
    const view = buildR03View(failing);
    expect(view.failure?.stageWord).toBe('视觉核验（第 4 帧）');
    expect(view.failure?.available.map((option) => option.label)).toEqual(['重试这一帧']);
    expect(view.progressLine).toContain('3 / 24');
  });

  it('leaves an unmeasured counter as 未提供 instead of a zero', () => {
    const view = buildR02View(state({ frames: { total: null, framedPreview: null, sentCopy: null } }));
    expect(view.framesLine).toContain('未提供');
  });

  it('prints the open defects with the reason a status word cannot close them', () => {
    const view = buildR03View(state());
    expect(view.defectNotes.join(' ')).toContain('F-03');
    expect(view.defectNotes.join(' ')).toContain('导出成功不等于隐私链路通过');
  });
});
