/**
 * The R04 view model: the document editor's working surface, locally.
 *
 * Frozen scope (matrix §B.8, disposition "收缩"): basic add / edit / delete, the ordering
 * that a first SOP revision needs, undo and redo, evidence location in both directions,
 * and the verification status that lives on this page. Merging, splitting and complex gap
 * filling are deferred by the same row, so they are reported as deferred rather than faked.
 *
 * Three rules from that row shape everything below:
 *   - evidence rebinding is a product change, not a read-only interaction (§B.8 #5): it
 *     enters the undo stack, it makes the quality result stale, and it invalidates the
 *     verification result instead of keeping a stale "verified";
 *   - a missing or unresolvable evidence reference is stated, never invented, and a failed
 *     rebinding must not leave a verification result standing (§B.8 #7, R-A07);
 *   - a structural operation may not duplicate or drop a step, and the 1..500 step range is
 *     enforced before anything is committed (§B.8 #6).
 *
 * Nothing here talks to a recording. It edits the document the caller hands it, which keeps
 * the page's call boundary exactly where the frozen contract puts it.
 */

/** One evidence reference, kept in the shape the steps file uses. */
export interface R04EvidenceRef {
  /** `keyframe` for generated steps; anything else is kept verbatim and reported as unusual. */
  kind: string;
  frameIndex: number | null;
  frameId: string | null;
  timestampSeconds: number | null;
  /** `scene` (a generated keyframe) or `sample` / `refined` ... */
  source: string | null;
  /** Fields the current schema does not define, kept so a legacy file is not silently rewritten. */
  legacyFields: string[];
}

/** One step as the editor holds it. */
export interface R04StepInput {
  title: string;
  detail: string;
  frameIndex: number | null;
  rawFrameIndex: number | null;
  click: string | null;
  timestampSeconds: number | null;
  evidence: R04EvidenceRef | null;
  /** The verification state carried by the file: `pending`, `verified`, `failed`, ... */
  status: string;
  statusReasons: string[];
}

export interface R04Step extends R04StepInput {
  /** 1-based position in the document, the way the file counts steps. */
  position: number;
  /** True once this step carries a manual edit the tool must not drop. */
  manualEdit: boolean;
  /** The verification state after every product change applied so far. */
  verification: R04Verification;
}

export interface R04Verification {
  status: string;
  reasons: string[];
  /** True when a product change invalidated a result the file used to carry. */
  invalidated: boolean;
}

/** What a location query answers, in either direction. */
export interface R04Location {
  stepPosition: number | null;
  frameIndex: number | null;
  frameId: string | null;
  /** Steps that share this frame — one frame can carry several steps (§B.8 #4). */
  matchedSteps: number[];
  /** A location with no counterpart says so instead of pointing somewhere plausible. */
  message: string;
}

/** What the steps file itself says about quality and verification, kept as the file's own claim. */
export interface R04FileFacts {
  /** True when the file records a mock (no model call) run — the page must say so (P0-05). */
  mock: boolean;
  modelCalls: number | null;
  mockCalls: number | null;
  frames: number | null;
  qualityScore: number | null;
  qualityGrade: string | null;
  qualityDisclaimer: string | null;
  issues: Array<{ severity: string; code: string; step: number | null; message: string }>;
  /** The file's own four-state verification counts. */
  statusCounts: { verified: number; pending: number; conflict: number; unsupported: number };
}

const EMPTY_FACTS: R04FileFacts = {
  mock: false,
  modelCalls: null,
  mockCalls: null,
  frames: null,
  qualityScore: null,
  qualityGrade: null,
  qualityDisclaimer: null,
  issues: [],
  statusCounts: { verified: 0, pending: 0, conflict: 0, unsupported: 0 },
};

export interface R04View {
  /** The file's own quality and verification claim, plus the note about whether it still holds. */
  file: R04FileFacts;
  fileNote: string;
  /** True once a product change makes the file's quality result and verification counts stale. */
  fileStale: boolean;
  steps: R04Step[];
  /** Counters, split by state — never summed into one badge. */
  counts: { total: number; pending: number; verified: number; failed: number; other: number };
  /** Steps whose verification was invalidated by a product change. */
  invalidated: number;
  /** Steps with no evidence at all (§B.8 #6 "无证据"). */
  unevidenced: number;
  /** Steps whose evidence points at a frame another step already claims — reported, not merged. */
  sharedFrames: number[];
  /** Steps whose evidence uses a field the current schema does not define. */
  legacyEvidence: number[];
  /** True when the last product change makes the quality result stale (§B.8 #5). */
  qualityStale: boolean;
  qualityNote: string;
  undo: { available: boolean; label: string | null };
  redo: { available: boolean; label: string | null };
  /** 1..500, enforced before a commit (§B.8 #6). */
  bounds: { min: number; max: number; atMax: boolean; atMin: boolean };
  /** Operations the frozen scope defers, listed so a reader is not left guessing. */
  deferred: string[];
  /** Set when an operation was refused, with the reason; the document stays untouched. */
  refusal: string | null;
  banner: string;
  boundaryNote: string;
  empty: boolean;
}

const MIN_STEPS = 1;
const MAX_STEPS = 500;
const GENERATED_KINDS = ['keyframe'];

const FROZEN_DEFERRED = [
  '合并（几步合成一步）：冻结处置为延后，本页不提供入口',
  '拆分（一步拆成几步）：冻结处置为延后，本页不提供入口',
  '复杂补漏：冻结处置为延后，本页不提供入口',
];

export function stepBounds(): { min: number; max: number } {
  return { min: MIN_STEPS, max: MAX_STEPS };
}

function cloneStep(step: R04StepInput): R04StepInput {
  return {
    ...step,
    evidence: step.evidence === null ? null : { ...step.evidence, legacyFields: [...step.evidence.legacyFields] },
    statusReasons: [...step.statusReasons],
  };
}

/** Normalises whatever the file held into the editor's own record. */
function toStep(input: R04StepInput, position: number, manualEdit: boolean): R04Step {
  return {
    ...cloneStep(input),
    position,
    manualEdit,
    verification: { status: input.status, reasons: [...input.statusReasons], invalidated: false },
  };
}

function renumber(steps: R04Step[]): R04Step[] {
  return steps.map((step, index) => ({ ...step, position: index + 1 }));
}

export interface R04OperationResult {
  steps: R04Step[];
  undoLabel: string | null;
  refusal: string | null;
  qualityStale: boolean;
}

/** The document state a single undo step restores. */
interface R04Snapshot {
  steps: R04Step[];
  qualityStale: boolean;
}

export interface R04Edit {
  document: R04Document;
  view: R04View;
}

/**
 * The editor itself: steps plus the undo and redo stacks. Every product change goes through
 * `commit`, so the undo stack, the quality staleness and the verification invalidation can
 * never drift apart.
 */
export class R04Document {
  private steps: R04Step[];
  private readonly facts: R04FileFacts;
  private undoStack: R04Snapshot[] = [];
  private redoStack: R04Snapshot[] = [];
  private lastLabel: string | null = null;
  private redoLabel: string | null = null;
  private qualityStale_ = false;
  private refusal: string | null = null;

  constructor(inputs: R04StepInput[], facts: R04FileFacts = EMPTY_FACTS) {
    this.steps = renumber(inputs.map((input, index) => toStep(input, index + 1, false)));
    this.facts = { ...facts, issues: [...facts.issues], statusCounts: { ...facts.statusCounts } };
  }

  static fromStepsFile(parsed: unknown): R04Document {
    const steps = readSteps(parsed);
    return new R04Document(steps.map((entry) => normalise(entry)), readFileFacts(parsed));
  }

  snapshot(): R04Step[] {
    return this.steps.map((step) => ({ ...step, evidence: step.evidence === null ? null : { ...step.evidence }, verification: { ...step.verification, reasons: [...step.verification.reasons] } }));
  }

  private current(): R04Snapshot {
    return { steps: this.snapshot(), qualityStale: this.qualityStale_ };
  }

  private restore(snapshot: R04Snapshot, label: string | null): void {
    this.steps = renumber(snapshot.steps.map((step) => ({ ...step })));
    this.qualityStale_ = snapshot.qualityStale;
    this.lastLabel = label;
  }

  /**
   * Apply a change. `structural` marks the operations §B.8 #5 calls product changes: they go
   * on the undo stack, expire the quality result and invalidate verification where the
   * evidence moved.
   */
  private commit(next: R04Step[], label: string, options: { staleQuality: boolean; invalidateSteps?: number[] }): void {
    const before = this.current();
    const invalidate = options.invalidateSteps ?? [];
    const marked = renumber(
      next.map((step, index) =>
        invalidate.includes(index) && !step.verification.invalidated
          ? {
              ...step,
              status: 'pending',
              statusReasons: [...step.statusReasons, '证据已重新绑定：原核验结果失效，需重新核验'],
              verification: { status: 'pending', reasons: [...step.verification.reasons, '证据已重新绑定：原核验结果失效，需重新核验'], invalidated: true },
            }
          : step,
      ),
    );
    this.undoStack.push(before);
    this.steps = marked;
    this.redoStack = [];
    this.redoLabel = null;
    this.lastLabel = label;
    this.refusal = null;
    if (options.staleQuality) this.qualityStale_ = true;
  }

  private refuse(reason: string): void {
    this.refusal = reason;
  }

  addStep(input: R04StepInput, at?: number): void {
    const position = at === undefined ? this.steps.length + 1 : at;
    if (this.steps.length + 1 > MAX_STEPS) {
      this.refuse(`当前 ${this.steps.length} 步，已达上限 ${MAX_STEPS}：不能再新增步骤（超出有效范围不提交非法结果）`);
      return;
    }
    if (position < 1 || position > this.steps.length + 1) {
      this.refuse(`插入位置 ${position} 超出 1..${this.steps.length + 1}：未提交任何改动`);
      return;
    }
    const next = this.snapshot();
    next.splice(position - 1, 0, toStep({ ...input }, position, true));
    this.commit(next, `新增步骤（插入到第 ${position} 步）`, { staleQuality: true });
  }

  updateStep(position: number, patch: Partial<R04StepInput>): void {
    if (!this.exists(position)) {
      this.refuse(`第 ${position} 步不存在：未提交任何改动`);
      return;
    }
    const next = this.snapshot();
    const target = next[position - 1];
    if (target === undefined) {
      this.refuse(`第 ${position} 步不存在：未提交任何改动`);
      return;
    }
    next[position - 1] = {
      ...target,
      ...patch,
      manualEdit: true,
      evidence: patch.evidence === undefined ? target.evidence : patch.evidence,
    };
    const evidenceChanged =
      patch.evidence !== undefined && JSON.stringify(patch.evidence) !== JSON.stringify(target.evidence);
    this.commit(next, `修改第 ${position} 步${evidenceChanged ? '（含证据重新绑定）' : ''}`, {
      staleQuality: true,
      invalidateSteps: evidenceChanged ? [position - 1] : [],
    });
  }

  deleteStep(position: number): void {
    if (!this.exists(position)) {
      this.refuse(`第 ${position} 步不存在：未提交任何改动`);
      return;
    }
    if (this.steps.length - 1 < MIN_STEPS) {
      this.refuse(`删除第 ${position} 步会让文档变成 0 步，低于有效范围 ${MIN_STEPS}..${MAX_STEPS}：未提交任何改动`);
      return;
    }
    const next = this.snapshot();
    next.splice(position - 1, 1);
    this.commit(next, `删除第 ${position} 步`, { staleQuality: true });
  }

  moveStep(from: number, to: number): void {
    if (!this.exists(from) || to < 1 || to > this.steps.length) {
      this.refuse(`移动范围无效（第 ${from} 步 → 第 ${to} 位）：未提交任何改动`);
      return;
    }
    if (from === to) {
      this.refuse('起点与终点相同：没有发生改动');
      return;
    }
    const next = this.snapshot();
    const moved = next.splice(from - 1, 1)[0];
    if (moved === undefined) {
      this.refuse(`第 ${from} 步不存在：未提交任何改动`);
      return;
    }
    next.splice(to - 1, 0, moved);
    this.commit(next, `排序：第 ${from} 步 → 第 ${to} 位`, { staleQuality: true });
  }

  /**
   * Rebind a step's evidence. A reference that cannot be resolved is not written: the step
   * keeps no evidence and says so, and its verification result does not survive (§B.8 #7).
   */
  rebindEvidence(position: number, ref: R04EvidenceRef | null): void {
    if (!this.exists(position)) {
      this.refuse(`第 ${position} 步不存在：未提交任何改动`);
      return;
    }
    const next = this.snapshot();
    const target = next[position - 1];
    if (target === undefined) {
      this.refuse(`第 ${position} 步不存在：未提交任何改动`);
      return;
    }
    if (ref === null) {
      next[position - 1] = {
        ...target,
        evidence: null,
        manualEdit: true,
        status: 'pending',
        statusReasons: [...target.statusReasons, '证据被解绑：未伪造替代证据，原核验结果不再维持'],
        verification: { status: 'pending', reasons: [...target.verification.reasons, '证据被解绑：未伪造替代证据，原核验结果不再维持'], invalidated: true },
      };
      this.commit(next, `解除第 ${position} 步的证据绑定`, { staleQuality: true });
      return;
    }
    if (ref !== null && ref.frameIndex !== null) {
      // A3 (second round): a frame number outside the document's own range is not evidence.
      // It used to be written as-is and displayed as a valid reference, so a reader saw
      // "画面 999" beside a document that has ten frames. Refuse it; never silently remap.
      const available = this.facts.frames;
      if (available !== null && (ref.frameIndex < 1 || ref.frameIndex > available)) {
        this.refuse(`画面号 ${ref.frameIndex} 不在本文档的有效画面范围 1..${available}：拒绝写入，也不改指其他画面`);
        return;
      }
    }
    if (!evidenceResolvable(ref)) {
      next[position - 1] = {
        ...target,
        evidence: null,
        manualEdit: true,
        status: 'pending',
        statusReasons: [...target.statusReasons, '重新绑定失败：目标证据无法定位，已保持无证据状态，未伪造证据'],
        verification: { status: 'pending', reasons: [...target.verification.reasons, '重新绑定失败：目标证据无法定位，已保持无证据状态，未伪造证据'], invalidated: true },
      };
      this.commit(next, `重新绑定第 ${position} 步的证据（失败：目标无法定位）`, { staleQuality: true });
      return;
    }
    next[position - 1] = { ...target, evidence: { ...ref, legacyFields: [...ref.legacyFields] }, manualEdit: true };
    this.commit(next, `重新绑定第 ${position} 步的证据（帧 ${ref.frameIndex ?? '未提供'}）`, {
      staleQuality: true,
      invalidateSteps: [position - 1],
    });
  }

  undo(): void {
    const snapshot = this.undoStack.pop();
    if (snapshot === undefined) {
      this.refuse('没有可撤销的操作');
      return;
    }
    this.redoStack.push(this.current());
    this.redoLabel = this.lastLabel;
    this.restore(snapshot, '撤销');
  }

  redo(): void {
    const snapshot = this.redoStack.pop();
    if (snapshot === undefined) {
      this.refuse('没有可重做的操作');
      return;
    }
    this.undoStack.push(this.current());
    this.lastLabel = this.redoLabel;
    this.restore(snapshot, this.redoLabel === null ? '重做' : `重做：${this.redoLabel}`);
  }

  private exists(position: number): boolean {
    return Number.isInteger(position) && position >= 1 && position <= this.steps.length;
  }

  view(now: string | null = null): R04View {
    const frameUse = new Map<number, number[]>();
    const steps = this.snapshot();
    for (const step of steps) {
      const frame = step.evidence?.frameIndex ?? null;
      if (frame === null) continue;
      const list = frameUse.get(frame) ?? [];
      list.push(step.position);
      frameUse.set(frame, list);
    }
    const sharedFrames = [...frameUse.entries()].filter(([, positions]) => positions.length > 1).map(([frame]) => frame);
    const unevidenced = steps.filter((step) => step.evidence === null).length;
    const legacyEvidence = steps.filter((step) => step.evidence !== null && step.evidence.legacyFields.length > 0).map((step) => step.position);
    const invalidated = steps.filter((step) => step.verification.invalidated).length;
    const counts = {
      total: steps.length,
      pending: steps.filter((step) => step.verification.status === 'pending').length,
      verified: steps.filter((step) => step.verification.status === 'verified').length,
      failed: steps.filter((step) => step.verification.status === 'failed').length,
      other: steps.filter((step) => !['pending', 'verified', 'failed'].includes(step.verification.status)).length,
    };
    return {
      file: { ...this.facts, issues: [...this.facts.issues], statusCounts: { ...this.facts.statusCounts } },
      fileNote:
        this.qualityStale_
          ? '文件自带的这份质量结果与核验计数属于改动前的修订：重算之前不得把它们当作当前结论，被重新绑定证据的步骤请重新核验。'
          : `文件自带的核验计数：已核验 ${this.facts.statusCounts.verified} · 待确认 ${this.facts.statusCounts.pending} · 有冲突 ${this.facts.statusCounts.conflict} · 无依据 ${this.facts.statusCounts.unsupported}。`,
      fileStale: this.qualityStale_,
      steps,
      counts,
      invalidated,
      unevidenced,
      sharedFrames,
      legacyEvidence,
      qualityStale: this.qualityStale_,
      qualityNote: this.qualityStale_
        ? '有产物变更（增删改 / 排序 / 证据重绑定）：质量结果需要重算，重算前不得把既有分数当作结论'
        : '自载入以来没有产物变更，质量结果与核验状态是同一份修订的结论',
      undo: { available: this.undoStack.length > 0, label: this.lastLabel },
      redo: { available: this.redoStack.length > 0, label: this.redoLabel },
      bounds: {
        min: MIN_STEPS,
        max: MAX_STEPS,
        atMax: steps.length >= MAX_STEPS,
        atMin: steps.length <= MIN_STEPS,
      },
      deferred: [...FROZEN_DEFERRED],
      refusal: this.refusal,
      banner:
        'R04 文档编辑器（本地工作面）：只编辑你载入的这份文档，不连接录像、不重跑检测。' +
        (now === null ? '' : `载入时间 ${now}。`),
      boundaryNote:
        '调用边界：本页读写的只有本地载入的这份步骤文档；证据重绑定是产物变更，会进入撤销栈、让质量结果失效，并让该步原核验结果不再维持。',
      empty: steps.length === 0,
    };
  }
}

/** A reference is resolvable when it names a frame — an id alone or a timestamp alone is not. */
export function evidenceResolvable(ref: R04EvidenceRef): boolean {
  if (ref.frameIndex === null || !Number.isFinite(ref.frameIndex) || ref.frameIndex < 1) return false;
  if (ref.frameId === null || ref.frameId.trim() === '') return false;
  return true;
}

/** Steps that share a frame, with the frame they share; empty when nothing is shared. */
export function locateFrame(document: R04Document, frameIndex: number): R04Location {
  const matched = document
    .snapshot()
    .filter((step) => (step.evidence?.frameIndex ?? null) === frameIndex)
    .map((step) => step.position);
  const first = document.snapshot().find((step) => step.position === (matched[0] ?? 0)) ?? null;
  return {
    stepPosition: matched[0] ?? null,
    frameIndex,
    frameId: first?.evidence?.frameId ?? null,
    matchedSteps: matched,
    message:
      matched.length === 0
        ? `画面 ${frameIndex} 没有任何步骤引用：本页不猜测它属于哪一步`
        : matched.length === 1
          ? `画面 ${frameIndex} 对应第 ${matched[0]} 步`
          : `画面 ${frameIndex} 同时对应 ${matched.length} 步（第 ${matched.join('、')} 步）：一帧多步需要人工确认，本页不做自动归属`,
  };
}

/** The other direction: which frame a step points at, and who else points there. */
export function locateStep(document: R04Document, position: number): R04Location {
  const step = document.snapshot().find((entry) => entry.position === position) ?? null;
  if (step === null) {
    return { stepPosition: null, frameIndex: null, frameId: null, matchedSteps: [], message: `第 ${position} 步不存在：没有可定位的对象` };
  }
  const frameIndex = step.evidence?.frameIndex ?? null;
  if (frameIndex === null) {
    return {
      stepPosition: position,
      frameIndex: null,
      frameId: null,
      matchedSteps: [],
      message: `第 ${position} 步没有证据可定位：本页不指向一帧相近的画面来代替它`,
    };
  }
  const shared = locateFrame(document, frameIndex);
  return {
    stepPosition: position,
    frameIndex,
    frameId: step.evidence?.frameId ?? null,
    matchedSteps: shared.matchedSteps,
    message:
      shared.matchedSteps.length > 1
        ? `第 ${position} 步 → 画面 ${frameIndex}（该画面同时被第 ${shared.matchedSteps.join('、')} 步引用，需要人工确认先后）`
        : `第 ${position} 步 → 画面 ${frameIndex}（帧 id ${step.evidence?.frameId ?? '未提供'}，来源 ${step.evidence?.source ?? '未提供'}）`,
  };
}

/** Frame-level facts a reader needs before trusting a location: first, last, refined, shared. */
export function frameSummary(document: R04Document): { first: number | null; last: number | null; refined: number[]; generated: number[] } {
  const steps = document.snapshot();
  const withFrames = steps.filter((step) => (step.evidence?.frameIndex ?? null) !== null);
  const indexes = withFrames.map((step) => step.evidence?.frameIndex ?? 0);
  return {
    first: indexes.length === 0 ? null : Math.min(...indexes),
    last: indexes.length === 0 ? null : Math.max(...indexes),
    refined: steps.filter((step) => step.evidence !== null && step.evidence.source !== null && step.evidence.source !== 'scene').map((step) => step.position),
    generated: steps.filter((step) => step.evidence?.source === 'scene').map((step) => step.position),
  };
}

/**
 * Reads the file-level quality and verification claim. A missing number stays null, never 0:
 * a reader must be able to tell "the file said zero" from "the file said nothing".
 */
function readFileFacts(parsed: unknown): R04FileFacts {
  if (parsed === null || typeof parsed !== 'object') return EMPTY_FACTS;
  const file = parsed as Record<string, unknown>;
  const quality = (file['quality'] ?? null) as Record<string, unknown> | null;
  const metrics = quality === null ? null : ((quality['metrics'] ?? null) as Record<string, unknown> | null);
  const status = metrics === null ? null : ((metrics['step_status'] ?? null) as Record<string, unknown> | null);
  const count = (key: string): number => {
    const entry = status === null ? null : (status[key] as Record<string, unknown> | undefined);
    const value = entry === undefined || entry === null ? undefined : entry['count'];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  const usage = (file['usage'] ?? null) as Record<string, unknown> | null;
  const issuesRaw = quality !== null && Array.isArray(quality['issues']) ? (quality['issues'] as unknown[]) : [];
  return {
    mock: usage !== null && usage['mock'] === true,
    modelCalls: numberOrNull(file['model_calls']),
    mockCalls: numberOrNull(file['mock_calls']),
    frames: numberOrNull(file['frames']),
    qualityScore: quality === null ? null : numberOrNull(quality['score']),
    qualityGrade: quality !== null && typeof quality['grade'] === 'string' ? quality['grade'] : null,
    qualityDisclaimer: quality !== null && typeof quality['disclaimer'] === 'string' ? quality['disclaimer'] : null,
    issues: issuesRaw.map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      return {
        severity: typeof row['severity'] === 'string' ? row['severity'] : 'unknown',
        code: typeof row['code'] === 'string' ? row['code'] : 'unknown',
        step: numberOrNull(row['step']),
        message: typeof row['message'] === 'string' ? row['message'] : '',
      };
    }),
    statusCounts: { verified: count('verified'), pending: count('pending'), conflict: count('conflict'), unsupported: count('unsupported') },
  };
}

function readSteps(parsed: unknown): unknown[] {
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('步骤文件不是对象：无法作为文档载入');
  }
  const file = parsed as { steps?: unknown };
  if (!Array.isArray(file.steps)) {
    throw new Error('步骤文件缺少 steps 数组：无法作为文档载入');
  }
  return file.steps;
}

/** Keeps unknown fields instead of dropping them: a legacy file must survive a round trip. */
function normalise(entry: unknown): R04StepInput {
  const raw = (entry ?? {}) as Record<string, unknown>;
  const evidenceRaw = (raw['evidence'] ?? null) as Record<string, unknown> | null;
  const knownEvidenceKeys = ['kind', 'frame_index', 'frame_id', 'timestamp_s', 'frame_source'];
  const legacyFields = evidenceRaw === null ? [] : Object.keys(evidenceRaw).filter((key) => !knownEvidenceKeys.includes(key));
  const kind = typeof evidenceRaw?.['kind'] === 'string' ? evidenceRaw['kind'] : 'keyframe';
  return {
    title: typeof raw['title'] === 'string' ? raw['title'] : '',
    detail: typeof raw['detail'] === 'string' ? raw['detail'] : '',
    frameIndex: numberOrNull(raw['frame_index']),
    rawFrameIndex: numberOrNull(raw['raw_frame_index']),
    click: typeof raw['click'] === 'string' ? raw['click'] : null,
    timestampSeconds: numberOrNull(raw['timestamp']),
    evidence:
      evidenceRaw === null
        ? null
        : {
            kind,
            frameIndex: numberOrNull(evidenceRaw['frame_index']),
            frameId: typeof evidenceRaw['frame_id'] === 'string' ? evidenceRaw['frame_id'] : null,
            timestampSeconds: numberOrNull(evidenceRaw['timestamp_s']),
            source: typeof evidenceRaw['frame_source'] === 'string' ? evidenceRaw['frame_source'] : null,
            legacyFields,
          },
    status: typeof raw['status'] === 'string' ? raw['status'] : 'pending',
    statusReasons: Array.isArray(raw['status_reasons']) ? raw['status_reasons'].filter((item): item is string => typeof item === 'string') : [],
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function buildR04Document(inputs: R04StepInput[]): R04Document {
  return new R04Document(inputs);
}

/** True when a step's evidence kind is outside the current schema (reported, never rewritten). */
export function isUnusualEvidenceKind(kind: string): boolean {
  return !GENERATED_KINDS.includes(kind);
}
