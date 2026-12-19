/**
 * The R02 (import / preview / confirm) and R03 (processing / failure / recovery) view
 * models.
 *
 * Two pages, one task state — the frozen matrix makes that a hard constraint, because
 * two pages that each keep their own progress are two pages that will disagree with
 * each other. Both builders below take the *same* `WorkflowState` object and neither of
 * them mutates it: a page can only read what the other page is reading.
 *
 * The privacy rules from the same matrix §B.7 are encoded as data, not as prose:
 * - the preview layer is labelled 加框预览, never 已打码图片, because a framed original
 *   is not a redacted image;
 * - the sent-copy layer reads `无法核实` when the real outbound copy cannot be shown —
 *   no look-alike scan is ever produced to stand in for it;
 * - the confirmation carries the outbound meaning in its own words, and a change to the
 *   content invalidates it instead of leaving it as an authorisation;
 * - and nothing here ever says 已安全脱敏 or its equivalents.
 */
export type WorkflowStage =
  | 'imported'
  | 'previewed'
  | 'confirmed'
  | 'processing'
  | 'failed'
  | 'completed'
  | 'stopped';

/** The three layers a person must be able to check before anything leaves the machine. */
export interface PrivacyLayer {
  key: 'preview' | 'sentCopy' | 'outbound';
  label: string;
  /** What the page can show about this layer. */
  value: string;
  /** `unverifiable` means the page cannot show it, and says so instead of approximating. */
  state: 'shown' | 'unverifiable' | 'missing';
  basis: string;
}

export interface ConfirmationState {
  /** When the person confirmed. */
  at: string | null;
  /** The fingerprint of the content that was confirmed. */
  fingerprint: string | null;
  /** The fingerprint of the content as it is now. */
  currentFingerprint: string;
  /** A confirmation that no longer matches the content is not an authorisation. */
  valid: boolean;
  note: string;
}

/** A defect whose state text must not be used to close it (F-03 / R-01 in the matrix). */
export interface OpenDefect {
  id: string;
  title: string;
  /** Why a status word cannot close it. */
  whyStatusIsNotEnough: string;
}

export interface RecoveryOption {
  label: string;
  /** Only options this build can actually carry out appear here. */
  available: boolean;
  note: string;
}

export interface WorkflowState {
  taskId: string;
  stage: WorkflowStage;
  sourceFile: string | null;
  frames: {
    total: number | null;
    /** Frames shown in the framed preview — not redacted, and labelled as such. */
    framedPreview: number | null;
    /** Frames inside the copy that would be sent, when that copy can be shown. */
    sentCopy: number | null;
  };
  redaction: {
    /** `unverifiable` when this build cannot prove what the outbound copy contains. */
    status: 'verified' | 'unverifiable';
    note: string;
  };
  outbound: {
    endpoint: string;
    model: string;
    /** What would actually be sent, in plain words. */
    sentItems: string;
    scopeNote: string;
  };
  confirmation: ConfirmationState;
  /** Preview, editing and cancel must leave this at zero. */
  modelCalls: number;
  progress: {
    /** The stage as it is actually running, in words. */
    stageWord: string;
    done: number | null;
    total: number | null;
  };
  failure: {
    /** The stage that actually failed — never a generic "运行失败". */
    stageWord: string;
    reason: string;
    recoveries: RecoveryOption[];
  } | null;
  /** Defects still open; their status text is not evidence of their closure. */
  openDefects: OpenDefect[];
  /** True when the mock pipeline produced this state, so the page can say so. */
  mockRun: boolean;
  refused: string | null;
}

export interface R02View {
  taskId: string;
  stageWord: string;
  sourceFile: string;
  framesLine: string;
  layers: PrivacyLayer[];
  /** The label the preview layer must carry — asserted as data so it cannot drift. */
  previewLabel: string;
  bannedClaims: string[];
  confirmedBy: string;
  confirmation: ConfirmationState;
  confirmAction: string;
  canConfirm: boolean;
  confirmBlockers: string[];
  outboundScope: string;
  modelCallsLine: string;
  defectNotes: string[];
  mockNote: string;
  /** A2: states plainly that this page runs on a demonstration seed, not on rec2sop's chain. */
  boundaryNote: string;
  refused: string | null;
}

export interface R03View {
  taskId: string;
  stageWord: string;
  progressLine: string;
  hasProgress: boolean;
  failure: {
    stageWord: string;
    reason: string;
    recoveries: RecoveryOption[];
    available: RecoveryOption[];
  } | null;
  /** The same fingerprint R02 reads: the two pages share one task state. */
  contentFingerprint: string;
  confirmationValid: boolean;
  modelCallsLine: string;
  defectNotes: string[];
  mockNote: string;
  /** A2: states plainly that this page runs on a demonstration seed, not on rec2sop's chain. */
  boundaryNote: string;
  refused: string | null;
}

export const STAGE_WORDS: Record<WorkflowStage, string> = {
  imported: '已导入，尚未预览',
  previewed: '预览完成，等待确认',
  confirmed: '已确认，等待开始处理',
  processing: '处理中',
  failed: '处理失败',
  completed: '处理完成',
  stopped: '已停止',
};

/** A framing preview is a framing preview. It is never presented as a redacted image. */
export const PREVIEW_LABEL = '加框预览（原图未打码）';

/** Claims this surface must never make, because it cannot prove them. */
export const BANNED_CLAIMS = ['已安全脱敏', '已脱敏', '安全脱敏', '等价于脱敏'];

export const UNVERIFIABLE_COPY = '无法核实';

function missing(value: string | null | undefined): string {
  return value === null || value === undefined || value === '' ? '未提供' : value;
}

function countOrMissing(value: number | null): string {
  return value === null ? '未提供' : String(value);
}

/**
 * The confirmation label spells out what confirming does. A button that says only
 * "下一步" does not express that the content leaves the machine.
 */
/**
 * A2: R02/R03 run on a demonstration seed, not on rec2sop's real import/preview/confirm/jobs
 * chain. The page has to say that in words — a demo that reads like a wired-up feature is
 * exactly what this round corrects. The real chain needs the rec2sop API and an approved scope.
 */
export const BOUNDARY_NOTE =
  '静态边界：本页数据来自演示种子（demo/recording.mp4），未接 rec2sop 的真实导入 / 预览 / 确认 / 处理接口；' +
  '页面上的操作只改变本进程内的演示状态，不落盘、不外发、不调用模型。真实接口缺口已登记，待范围批准后再接。';

export function confirmActionLabel(state: WorkflowState): string {
  return `确认并发送到 ${state.outbound.endpoint}（会外发：${state.outbound.sentItems}）`;
}

export function buildR02View(state: WorkflowState): R02View {
  const blockers: string[] = [];
  if (state.sourceFile === null) blockers.push('尚未选择来源文件');
  if (state.stage === 'imported') blockers.push('尚未生成预览');
  if (state.stage === 'processing' || state.stage === 'confirmed') blockers.push('任务已启动，确认不再可用');
  if (state.redaction.status === 'unverifiable' && state.openDefects.length > 0) {
    blockers.push('隐私缺陷未关闭且无法确认真实发送副本：正式外发路径不得作为已通过隐私验收的功能交付');
  }
  if (state.refused !== null) blockers.push(state.refused);
  const confirmable = blockers.length === 0 && state.stage === 'previewed';
  const confirmationWord = state.confirmation.valid ? '有效' : '已失效';
  return {
    taskId: state.taskId,
    stageWord: STAGE_WORDS[state.stage],
    sourceFile: missing(state.sourceFile),
    framesLine: `共 ${countOrMissing(state.frames.total)} 帧 · 预览中加框 ${countOrMissing(state.frames.framedPreview)} 帧 · 发送副本 ${countOrMissing(state.frames.sentCopy)} 帧`,
    previewLabel: PREVIEW_LABEL,
    bannedClaims: BANNED_CLAIMS,
    layers: [
      {
        key: 'preview',
        label: '预览层',
        value: `${PREVIEW_LABEL}：加框 ${countOrMissing(state.frames.framedPreview)} 帧`,
        state: state.frames.framedPreview === null ? 'missing' : 'shown',
        basis: '本地帧与框选数据；不经过任何模型',
      },
      {
        key: 'sentCopy',
        label: '发送副本层',
        value: state.redaction.status === 'verified' ? state.redaction.note : UNVERIFIABLE_COPY,
        state: state.redaction.status === 'verified' ? 'shown' : 'unverifiable',
        basis: state.redaction.status === 'verified' ? state.redaction.note : '本构建无法展示真实发送副本，因此不展示任何近似副本',
      },
      {
        key: 'outbound',
        label: '外发范围层',
        value: state.outbound.scopeNote,
        state: 'shown',
        basis: `端点 ${state.outbound.endpoint} · 模型 ${state.outbound.model}`,
      },
    ],
    confirmedBy: state.confirmation.at === null ? '未提供' : state.confirmation.at,
    confirmation: { ...state.confirmation, note: `${confirmationWord}：${state.confirmation.note}` },
    confirmAction: confirmActionLabel(state),
    canConfirm: confirmable,
    confirmBlockers: blockers,
    outboundScope: state.outbound.scopeNote,
    modelCallsLine: `预览/编辑/取消路径的模型调用：${state.modelCalls} 次（必须始终为 0）`,
    defectNotes: state.openDefects.map((defect) => `${defect.id}「${defect.title}」：${defect.whyStatusIsNotEnough}`),
    mockNote: state.mockRun ? '本状态由本地 mock 流程产生（模拟数据，不外发）。' : '本状态由真实流程产生。',
    boundaryNote: BOUNDARY_NOTE,
    refused: state.refused,
  };
}

export function buildR03View(state: WorkflowState): R03View {
  const hasProgress = state.stage === 'processing' || state.stage === 'completed' || state.stage === 'failed';
  return {
    taskId: state.taskId,
    stageWord: STAGE_WORDS[state.stage],
    progressLine: hasProgress
      ? `${state.progress.stageWord}（${countOrMissing(state.progress.done)} / ${countOrMissing(state.progress.total)}）`
      : '尚未开始处理',
    hasProgress,
    failure:
      state.failure === null
        ? null
        : {
            stageWord: state.failure.stageWord,
            reason: state.failure.reason,
            recoveries: state.failure.recoveries,
            available: state.failure.recoveries.filter((option) => option.available),
          },
    contentFingerprint: state.confirmation.currentFingerprint,
    confirmationValid: state.confirmation.valid,
    modelCallsLine: `预览/编辑/取消路径的模型调用：${state.modelCalls} 次（必须始终为 0）`,
    defectNotes: state.openDefects.map((defect) => `${defect.id}「${defect.title}」：${defect.whyStatusIsNotEnough}`),
    mockNote: state.mockRun ? '本状态由本地 mock 流程产生（模拟数据，不外发）。' : '本状态由真实流程产生。',
    boundaryNote: BOUNDARY_NOTE,
    refused: state.refused,
  };
}

/**
 * The only mutations this stage owns: preview, an edit to the preview, and cancel.
 * All three are local, and all three leave `modelCalls` at zero — an implicit retry
 * behind a preview button would be a model call, which is exactly what R-A01 forbids.
 */
export function previewWorkflow(state: WorkflowState): WorkflowState {
  return {
    ...state,
    stage: 'previewed',
    frames: { ...state.frames, framedPreview: state.frames.total },
    modelCalls: 0,
    confirmation: { ...state.confirmation, valid: false, note: '预览已重新生成：此前的确认不再对应当前内容' },
  };
}

export function editPreviewWorkflow(state: WorkflowState, framedFrames: number, note: string): WorkflowState {
  const next: WorkflowState = {
    ...state,
    stage: 'previewed',
    frames: { ...state.frames, framedPreview: framedFrames },
    modelCalls: 0,
    confirmation: { ...state.confirmation, valid: false, note: `预览编辑后确认已失效：${note}` },
  };
  return next;
}

export function cancelWorkflow(state: WorkflowState, reason: string): WorkflowState {
  return {
    ...state,
    stage: 'stopped',
    modelCalls: 0,
    confirmation: { ...state.confirmation, valid: false, note: `任务已取消：${reason}` },
  };
}
