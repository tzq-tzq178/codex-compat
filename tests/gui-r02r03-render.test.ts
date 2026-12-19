/**
 * What a reader actually sees on the R02/R03 pages: the three layers, the framing label,
 * the outbound meaning on the confirm control, the failing stage, and the shared
 * fingerprint. The banned promises are asserted absent from the markup, not merely
 * absent from the model.
 */
import { describe, expect, it } from 'vitest';
import { BANNED_CLAIMS, buildR02View, buildR03View, type WorkflowState } from '../src/gui/r02r03-view.js';
import { renderR02Page, renderR03Page } from '../src/gui/r02r03/render.js';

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
    ],
    mockRun: true,
    refused: null,
    ...overrides,
  };
}

const OPTIONS = { css: 'body{font-family:sans-serif}', homeHref: '/', opsPath: '/api/r02/op', live: true };

describe('the R02 page', () => {
  it('prints the three layers and the framing label', () => {
    const html = renderR02Page(buildR02View(state()), OPTIONS);
    expect(html).toContain('加框预览（原图未打码）');
    expect(html).toContain('预览层');
    expect(html).toContain('发送副本层');
    expect(html).toContain('外发范围层');
    expect(html).toContain('无法核实');
  });

  it('never prints a redaction promise it cannot prove', () => {
    const html = renderR02Page(buildR02View(state()), OPTIONS);
    for (const claim of BANNED_CLAIMS) {
      expect(html).not.toContain(claim);
    }
    expect(html).not.toContain('已打码图片');
  });

  it('carries the outbound meaning on the confirm control', () => {
    const html = renderR02Page(buildR02View(state()), OPTIONS);
    expect(html).toContain('确认并发送到 http://127.0.0.1:4123/v1');
    expect(html).toContain('会外发：打码后的关键帧图像与步骤文本');
  });

  it('disables the confirm control while a blocker stands, and lists the blocker', () => {
    const html = renderR02Page(buildR02View(state({ stage: 'imported' })), OPTIONS);
    expect(html).toContain('disabled');
    expect(html).toContain('尚未生成预览');
  });

  it('shows the open defects and their evidence', () => {
    const html = renderR02Page(buildR02View(state()), OPTIONS);
    expect(html).toContain('状态文字不算关闭');
    expect(html).toContain('F-03');
    expect(html).toContain('数值不能作为关闭依据');
  });
});

describe('the R03 page', () => {
  it('names the stage that failed and only the workable recoveries', () => {
    const failing = state({
      stage: 'failed',
      failure: {
        stageWord: '视觉核验（第 4 帧）',
        reason: 'HTTP 429 Too Many Requests',
        recoveries: [
          { label: '重试这一帧', available: true, note: '只重发这一帧' },
          { label: '跳过并继续', available: false, note: '本构建不提供跳过' },
        ],
      },
    });
    const html = renderR03Page(buildR03View(failing), OPTIONS);
    expect(html).toContain('视觉核验（第 4 帧）');
    expect(html).toContain('HTTP 429 Too Many Requests');
    expect(html).toContain('可执行的恢复动作：重试这一帧');
    expect(html).toContain('跳过并继续');
  });

  it('prints the shared fingerprint so the two pages can be compared', () => {
    const html = renderR03Page(buildR03View(state()), OPTIONS);
    expect(html).toContain('内容指纹：frames-24-24');
    expect(html).toContain('两页引用同一任务状态');
  });

  it('says there is no failure rather than drawing an empty block', () => {
    const html = renderR03Page(buildR03View(state()), OPTIONS);
    expect(html).toContain('本任务没有失败记录');
  });
});
