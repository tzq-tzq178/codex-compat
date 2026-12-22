/**
 * D02 (running check) as a view model.
 *
 * The six states and their wording come from the frozen matrix, and the page's
 * honesty rules live here rather than in the renderer: a missing counter is
 * `未提供` and never a zero, an unselected scenario is never a failure, and
 * "completed" is stated as "the run ended", not as "the endpoint passed".
 */
import { SCENARIOS, type ScenarioId } from '../constants.js';
import { MISSING_TEXT, SCENARIO_DESCRIPTIONS } from './shared/view-helpers.js';

export type D02State = 'pending' | 'running' | 'stopping' | 'stopped' | 'completed' | 'failed';

export type D02ScenarioStatus = 'not-selected' | 'pending' | 'running' | 'done' | 'unfinished' | 'failed';

export interface D02Note {
  at: string;
  text: string;
}

export interface D02Counts {
  requests: number | null;
  maxRequests: number | null;
  timeouts: number | null;
  skipped: number | null;
}

export interface D02RunSnapshot {
  runId: string;
  state: D02State;
  mode: 'mock' | 'real';
  startedAt: string | null;
  endedAt: string | null;
  /** Scenarios this run actually selected: the progress denominator. */
  selection: string[];
  scenarioStatus: Record<string, D02ScenarioStatus>;
  counts: D02Counts;
  notes: D02Note[];
  reportPath: string | null;
  stopRequestedAt: string | null;
  /** Set when the page is showing an earlier run rather than a live one. */
  resumedFrom: string | null;
  cliExitCode: number | null;
  lastError: string | null;
}

export interface D02ScenarioRow {
  id: ScenarioId;
  status: D02ScenarioStatus;
  /** The Chinese wording the page prints; the raw status stays for tests and logs. */
  statusLabel: string;
  label: string;
  note: string;
}

export interface D02View {
  runId: string;
  state: D02State;
  stateLabel: string;
  stateNote: string;
  modeLabel: string;
  modeNote: string;
  startedAt: string;
  endedAt: string;
  scenarioRows: D02ScenarioRow[];
  denominatorNote: string;
  counts: Array<{ key: string; label: string; value: string; missing: boolean }>;
  countsSemantics: string[];
  stopRequestedAt: string;
  stopEffective: boolean;
  stopNote: string;
  /** What a cancelled run is worth: no verdict at all, or a result covering only what ran. */
  cancelNote: string;
  resumeNote: string;
  recoveryOptions: Array<{ key: string; label: string; available: boolean; note: string }>;
  notes: D02Note[];
  reportPath: string;
  reportAvailable: boolean;
  exitCodeNote: string;
  /** A7: what the run failed with, read from the report when stderr carried only a note. */
  failureSummary: string | null;
  canStop: boolean;
  disconnected: boolean;
}

const STATE_WORD: Record<D02State, { label: string; note: string }> = {
  pending: { label: '待执行', note: '尚未开始；此时还没有任何请求发出。' },
  running: { label: '执行中', note: '正在按本次选择的场景发出请求，进度来自执行侧真实状态。' },
  stopping: {
    label: '正在停止',
    note: '已发出停止请求。不承诺在途请求已经取消——这一条不因按钮变灰而改变。',
  },
  stopped: {
    label: '已取消',
    note: '已取消：停止已生效。已取得的结果保留下来，尚未完成的项不计入通过——取消本身不是结论。',
  },
  completed: {
    label: '已完成',
    note: '表示执行已经结束，不代表检测通过；通过与否要看结果页的判定与证据。',
  },
  failed: {
    label: '执行异常',
    note: '执行侧报告了失败阶段；已取得的结果与可用的恢复操作一并列出。',
  },
};

const SCENARIO_WORD: Record<D02ScenarioStatus, string> = {
  'not-selected': '未选择',
  pending: '未开始',
  running: '进行中',
  done: '已完成',
  unfinished: '未跑完',
  failed: '失败',
};

function scenarioNote(status: D02ScenarioStatus): string {
  switch (status) {
    case 'not-selected':
      return '本次没有选择该场景：它不计入分母，也不会被显示成失败。';
    case 'pending':
      return '尚未开始。';
    case 'running':
      return '进行中。';
    case 'done':
      return '执行侧已结束该场景；结论见结果页。';
    case 'unfinished':
      // P0-5: a cancelled or interrupted run leaves scenarios with nothing recorded. Saying
      // "已完成" here is what made a stopped run look like a finished one.
      return '这次运行提前结束（被取消或中断），该场景没有留下任何断言记录：它既不算通过，也不算失败。';
    case 'failed':
      return '执行侧报告该场景失败；原因见本页的失败摘要（来自运行报告，不靠 stderr 的最后一行）。';
  }
}

function counter(value: number | null, label: string, unit = ''): { key: string; label: string; value: string; missing: boolean } {
  return {
    key: label,
    label,
    value: value === null ? MISSING_TEXT : `${value}${unit}`,
    missing: value === null,
  };
}

export function buildD02View(snapshot: D02RunSnapshot, options: { connected?: boolean } = {}): D02View {
  const connected = options.connected !== false;
  const state = STATE_WORD[snapshot.state];
  const selection = snapshot.selection.filter((id): id is ScenarioId => (SCENARIOS as readonly string[]).includes(id));

  const scenarioRows: D02ScenarioRow[] = SCENARIOS.map((id) => {
    const status: D02ScenarioStatus = snapshot.scenarioStatus[id] ?? (selection.includes(id) ? 'pending' : 'not-selected');
    return {
      id,
      status,
      statusLabel: SCENARIO_WORD[status],
      // The same words the D01 form offered as choices: during a run the page says what is
      // being measured right now, not only which scenario is next.
      label: `场景 ${id} · ${SCENARIO_DESCRIPTIONS[id]}`,
      note: scenarioNote(status),
    };
  });

  const denominatorNote =
    selection.length === 0
      ? '本次运行没有选择具体场景（分母为全部五个场景的执行情况）。'
      : `进度分母 = 本次实际选择的 ${selection.length} 个场景（${selection.join('、')}）；未选择的场景既不计入分母，也不会显示为失败。`;

  const counts = [
    counter(snapshot.counts.requests, '已用请求'),
    counter(snapshot.counts.maxRequests, '请求预算'),
    counter(snapshot.counts.timeouts, '超时次数'),
    counter(snapshot.counts.skipped, '跳过项'),
  ];

  const stopEffective = snapshot.state === 'stopped' || snapshot.state === 'completed' || snapshot.state === 'failed';
  const stopNote =
    snapshot.stopRequestedAt === null
      ? '尚未发出停止请求。'
      : stopEffective
        ? `停止请求于 ${snapshot.stopRequestedAt} 发出，停止已生效。`
        : `停止请求于 ${snapshot.stopRequestedAt} 发出，尚未生效：在途请求可能仍会完成。`;

  const resumeNote =
    snapshot.resumedFrom === null
      ? '本页显示的是本次运行。离开页面只影响查看，不影响执行侧的进程；重新打开能看到已有结果，但不承诺断点续跑。'
      : `本页显示的是上次运行 ${snapshot.resumedFrom} 的结果（恢复的是查看，不是执行）；执行侧不承诺从断点继续。`;

  /**
   * A cancelled run has to say what it is worth. Cancelling before a report existed leaves no
   * verdict at all; cancelling after one leaves a result that covers only what had run, and
   * neither may be read as "the endpoint is fine" or as "the endpoint failed".
   */
  const cancelNote =
    snapshot.state !== 'stopped'
      ? '本次没有取消。'
      : snapshot.reportPath === null
        ? '已取消，且没有产生判定（无判定）：本页的进度是执行进度，不是结论。'
        : '已取消：这份结果只覆盖取消前已经跑到的部分，判定以结果页写明的范围为准，未跑到的场景不计入通过。';

  const recoveryOptions = [
    { key: 'view', label: '恢复查看', available: true, note: '打开已取得的结果，不重新发出请求。' },
    { key: 'rerun', label: '重新检测', available: true, note: '回到新建检测页，用同一份配置重跑一次。' },
    {
      key: 'resume',
      label: '从断点继续执行',
      available: false,
      note: '当前能力不支持断点续跑，因此不提供「继续检测」的说法。',
    },
  ];

  return {
    runId: snapshot.runId,
    state: snapshot.state,
    stateLabel: state.label,
    stateNote: state.note,
    modeLabel: snapshot.mode === 'mock' ? '模拟（不外发请求）' : '真实端点（会外发请求）',
    modeNote: '执行页始终显示当前模式；模式决定这次运行是否发出真实请求。',
    startedAt: snapshot.startedAt ?? MISSING_TEXT,
    endedAt: snapshot.endedAt ?? MISSING_TEXT,
    scenarioRows,
    denominatorNote,
    counts,
    countsSemantics: [
      '计数口径：每次请求尝试（含重定向后的请求与重试）计入一次；Codex CLI 冒烟是独立进程，不计入本次预算。',
      '超时口径：单次交换（响应表头与正文合计）超时；空闲超时单独计时。',
      '预算口径：--max-requests 是硬上限，达到上限即停止尝试，不会自动延长。',
    ],
    stopRequestedAt: snapshot.stopRequestedAt ?? MISSING_TEXT,
    stopEffective,
    stopNote,
    cancelNote,
    resumeNote,
    recoveryOptions,
    notes: snapshot.notes,
    reportPath: snapshot.reportPath ?? MISSING_TEXT,
    reportAvailable: snapshot.reportPath !== null,
    failureSummary: snapshot.lastError,
    exitCodeNote:
      snapshot.cliExitCode === null
        ? '执行侧尚未返回退出码。'
        : snapshot.cliExitCode === 0
          ? '执行侧退出码 0：运行完成且判定不低于 --min-level。'
          : snapshot.cliExitCode === 1
            ? (() => {
                const failed = Object.entries(snapshot.scenarioStatus ?? {})
                  .filter(([, status]) => status === 'failed')
                  .map(([id]) => id);
                return failed.length > 0
                  ? `执行侧退出码 1：${failed.length} 个场景失败（${failed.join('、')}）——这是执行层面的失败，不只是判定偏低。`
                  : '执行侧退出码 1：判定低于 --min-level；进程本身正常退出，没有崩溃。';
              })()
            : `执行侧退出码 ${snapshot.cliExitCode}：用法或配置被拒绝。`,
    canStop: snapshot.state === 'pending' || snapshot.state === 'running',
    disconnected: !connected,
  };
}
