/**
 * The single result model for the v5 (0.3) surface.
 *
 * Everything the result page shows — the three questions, the evidence fold,
 * the configuration permission and the diagnostic report — is derived from ONE
 * value produced here, from the same report JSON that the CLI writes at the end
 * of a run. No renderer computes its own verdict.
 */
import { buildCodexConfig } from '../../codex-config/index.js';
import type { V5ProtocolId, V5ProtocolProbe, V5ProtocolStatus } from './protocol-probe.js';

export type V5StepId = 'connect' | 'chat' | 'stream' | 'tools' | 'continue';
export type V5StepStatus =
  | 'pass'
  | 'warn'
  | 'fail'
  | 'blocked'
  | 'not-tested'
  | 'running'
  | 'stopped'
  | 'not-run';
export type V5State = 'not-run' | 'running' | 'stopped' | 'completed' | 'failed' | 'expired';
export type V5VerdictKind =
  | 'protocol-pass'
  | 'protocol-fail'
  | 'limited'
  | 'account-blocked'
  | 'operational'
  | 'not-measured'
  | 'not-run'
  | 'running'
  | 'stopped'
  | 'failed'
  | 'expired';

export interface V5Step {
  id: V5StepId;
  scenario: string;
  status: V5StepStatus;
  durationMs: number | null;
  requests: number | null;
}

export interface V5Problem {
  kind: 'critical' | 'warning';
  title: string;
  detail: string;
  status: number | null;
}

export interface V5AssertionRow {
  id: string;
  name: string;
  scenario: string;
  level: string;
  status: string;
  httpStatus: number | null;
}

export interface V5Evidence {
  requestPhases: Array<{ id: V5StepId; scenario: string; status: V5StepStatus; requests: number | null; durationMs: number | null }>;
  httpStatuses: number[];
  counts: { pass: number; fail: number; warn: number; skip: number };
  assertions: V5AssertionRow[];
  tested: string[];
  notTested: string[];
  protocolOnly: boolean;
}

export interface V5DiagnosticReport {
  zh: string;
  en: string;
}

export interface V5ConfigView {
  allowed: boolean;
  reasonKey: string | null;
  snippet: string | null;
}

/** One protocol row on the result page: what was actually measured for that protocol. */
export interface V5ProtocolRow {
  id: V5ProtocolId;
  name: string;
  status: V5ProtocolStatus;
  httpStatus: number | null;
  detail: string;
  responseModel: string | null;
  durationMs: number | null;
}

export const V5_PROTOCOL_NAMES: Record<V5ProtocolId, string> = {
  responses: 'OpenAI Responses',
  chat: 'OpenAI Chat Completions',
  messages: 'Anthropic Messages',
};

/**
 * 0.7.1 J1: the result page says, in one of four user-readable conclusions, whether Codex can
 * reach this gateway — plus 检测中 while a probe is still running. The original protocol verdict
 * (headline / verdictKind) is left untouched: a run whose native checks failed and whose converted
 * path talked is still 协议检测未通过, and the access conclusion says 兼容层接入成功 next to it.
 */
export type V5AccessKind = 'native' | 'converted' | 'limited' | 'unconfirmed' | 'checking';

export interface V5AccessRow {
  id: 'responses' | 'chat';
  label: string;
  status: V5ProtocolStatus;
  detail: string;
}

export interface V5FallbackInfo {
  used: boolean;
  method: string;
  costs: string[];
  note: string;
}

export interface V5AccessConclusion {
  kind: V5AccessKind;
  label: string;
  note: string;
  /** The native Responses probe, on its own. */
  native: V5AccessRow;
  /** The converted access path (Responses → Chat Completions), on its own. */
  conversion: V5AccessRow;
  fallback: V5FallbackInfo;
}

const ACCESS_LABELS: Record<V5AccessKind, string> = {
  native: '原生兼容',
  converted: '兼容层接入成功',
  limited: '有限兼容',
  unconfirmed: '失败或无法确认',
  checking: '检测中',
};

const ACCESS_LABELS_EN: Record<V5AccessKind, string> = {
  native: 'Native compatible',
  converted: 'Connected through the compatibility layer',
  limited: 'Limited compatibility',
  unconfirmed: 'Failed or could not be confirmed',
  checking: 'Checking',
};

const FALLBACK_METHOD = '本机兼容层转换：把 Responses 请求翻成 Chat Completions，再发往你的网关。';

/** What a fallback conversion really costs, in user-facing terms — no measured numbers promised. */
const FALLBACK_COSTS = [
  '多一层本机转发：请求先经过本机兼容层，再发往你的网关。',
  '不保存会话：每轮重发完整历史，历史越长每轮越慢，也会多消耗一些 token。',
  '只保留消息与工具调用：Responses 的原生推理内容不会转发给上游。',
];

function buildAccessConclusion(input: {
  verdictKind: V5VerdictKind;
  demo: boolean;
  running: boolean;
  responses: V5ProtocolRow;
  chat: V5ProtocolRow;
}): V5AccessConclusion {
  const { verdictKind, demo, running, responses, chat } = input;
  const probing = responses.status === 'running' || chat.status === 'running';
  let kind: V5AccessKind;
  if (demo) kind = 'unconfirmed';
  // DEF-1: while a probe is still in flight the conclusion panel stays in 检测中, even if the
  // native checks already passed — the slow row is part of the conclusion being shown.
  else if (running || probing) kind = 'checking';
  else if (verdictKind === 'protocol-pass') kind = 'native';
  else if (chat.status === 'passed') kind = 'converted';
  else if (verdictKind === 'limited') kind = 'limited';
  else kind = 'unconfirmed';

  const note =
    kind === 'native'
      ? '网关原生接受 OpenAI Responses，Codex 可以按原协议直接接入；转换探测只作旁证。'
      : kind === 'converted'
        ? '原生 Responses 没有走通，但转换后的 Chat Completions 能对话：Codex 请求由本机兼容层转换后再发往网关。'
        : kind === 'limited'
          ? '原生检测没有跑完或只测出一部分能力，暂时不能确认完整接入。'
          : kind === 'checking'
            ? '协议探测还在进行，结论会在探测结束后出现。'
            : demo
              ? '这是一次模拟演示，没有真实端点的证据，不能确认可以接入。'
              : '现有证据不足以确认可以接入，先看下面的问题与证据。';

  const used = kind === 'converted';
  const fallbackNote = used
    ? '本次结论来自转换接入；原生 Responses 没有通过。'
    : kind === 'native'
      ? '原生 Responses 已经可用，不需要转换。'
      : kind === 'checking'
        ? '探测还在进行，暂未使用兜底。'
        : '没有走通转换接入，兜底不适用。';

  return {
    kind,
    label: ACCESS_LABELS[kind],
    note,
    native: { id: 'responses', label: '原生 Responses', status: responses.status, detail: responses.detail },
    conversion: { id: 'chat', label: '转换接入（Chat Completions）', status: chat.status, detail: chat.detail },
    fallback: {
      used,
      method: used ? FALLBACK_METHOD : '',
      costs: used ? [...FALLBACK_COSTS] : [],
      note: fallbackNote,
    },
  };
}

export interface V5ResultModel {
  state: V5State;
  verdictKind: V5VerdictKind;
  headline: string;
  headlineEn: string;
  summary: string;
  nextStep: string;
  demo: boolean;
  vault: boolean;
  level: string | null;
  warnings: number;
  criticalFailures: string[];
  incomplete: boolean;
  failureLayer: string | null;
  steps: V5Step[];
  protocols: V5ProtocolRow[];
  /** The four-way access conclusion (0.7.1 J1/J2/J3), computed from the rows above. */
  access: V5AccessConclusion;
  /** True while a run or a probe can still change the page — the result page polls until then. */
  pending: boolean;
  can: string[];
  canCaveat: boolean;
  problems: V5Problem[];
  usage: string[];
  evidence: V5Evidence;
  config: V5ConfigView;
  diagnostic: V5DiagnosticReport;
  endpointHost: string | null;
  endpointDisplay: string | null;
  model: string | null;
  toolVersion: string | null;
  generatedAt: string | null;
  requests: number | null;
  maxRequests: number | null;
  expired: boolean;
  error: string | null;
  reportPath: string | null;
}

export interface V5ResultInput {
  report: unknown | null;
  runState?: string | null;
  expired?: boolean;
  config?: { baseUrl?: string | null; model?: string | null; apiKeyEnv?: string | null } | null;
  error?: string | null;
  reportPath?: string | null;
  /** Probe results recorded with the run (chat + messages); Responses comes from the detector report. */
  protocols?: { chat?: V5ProtocolProbe | null; messages?: V5ProtocolProbe | null } | null;
}

export const ACCOUNT_BLOCK_STATUSES = [401, 402, 403, 429] as const;
export const OPERATIONAL_STATUSES = [404, 408, 500, 502, 503, 504] as const;

const LADDER = ['NOT-READY', 'RESPONSES-COMPATIBLE', 'CODEX-SMOKE-TESTED', 'CODEX-READY'] as const;

const STEP_ORDER: Array<{ id: V5StepId; scenario: string }> = [
  { id: 'connect', scenario: 'a' },
  { id: 'chat', scenario: 'a' },
  { id: 'stream', scenario: 'b' },
  { id: 'tools', scenario: 'c' },
  { id: 'continue', scenario: 'd' },
];

/** Human phrasing for the most common failed assertions, so the main area stays plain language. */
const PROBLEM_TITLES: Record<string, string> = {
  'A-HTTP-STATUS': '非流式请求没有返回成功状态码',
  'A-JSON-ENVELOPE': '非流式响应不是合法的 JSON 对象',
  'A-RESPONSE-FIELDS': '非流式响应缺少协议要求的字段',
  'A-OUTPUT-ITEM-TYPE': '非流式响应中的输出项类型不符合协议',
  'A-USAGE-OBJECT-SHAPE': '用量对象的类型或字段不符合协议',
  'A-USAGE-PRESENT': '响应没有返回用量信息',
  'A-TEXT-CONTENT-TYPE': '文本内容项的结构不符合协议',
  'B-CONTENT-TYPE': '流式响应的内容类型不是事件流',
  'B-FIRST-EVENT-CREATED': '流式响应没有以创建事件开头',
  'B-TERMINAL-SUCCESS': '流式响应没有以成功终态结束',
  'B-DELTA-ASSEMBLY': '流式文本增量没有拼成完整文本',
  'B-OUTPUT-ITEM-DONE': '流式输出项的完成事件顺序不完整',
  'B-TERMINAL-RESPONSE-ID': '终态响应缺少稳定的响应标识',
  'B-TERMINAL-CONFLICT': '流式响应同时出现冲突的终态',
  'B-TRUNCATED-STREAM': '流式响应在终态之前中断',
  'B-ERROR-EVENT-SHAPE': '流式错误事件的结构不符合协议',
  'C-FUNCTION-CALL-ITEM': '工具调用没有按协议返回可执行的调用',
  'C-TOOL-NAME': '工具调用的名字不一致',
  'C-CALL-ID': '工具调用缺少或错配了调用标识',
  'C-ARGUMENTS-JSON': '工具调用的参数不是合法 JSON',
  'C-TERMINAL-STATE': '工具调用场景没有以成功终态结束',
  'D-HTTP-STATUS': '续接请求没有返回成功状态码',
  'D-HTTP-STATELESS-REPLAY': '无状态回放没有还原完整、有序的对话',
  'D-STATELESS-CONTINUE': '无状态续接没有体现之前的对话内容',
  'D-STATELESS-INPUT-ECHO': '无状态续接没有把输入回显出来',
  'D-TERMINAL-STATE': '续接场景没有以成功终态结束',
  'D-AT-LEAST-ONE-CONTINUATION': '至少一次续接没有完成',
  'D-STATEFUL-CONTINUE': '服务端有状态续接的行为与预期不符',
  'D-STATEFUL-CONSUMES-TOOL-OUTPUT': '服务端有状态续接没有消费工具结果',
  'D-STATEFUL-PREVIOUS-ID-ECHOED': '服务端有状态续接没有回显之前的状态标识',
  'D-NO-FALSE-GLOBAL-FAILURE': '续接失败被错误地扩大成了全局失败',
  'E-HTTP-STATUS': '错误形态场景没有返回预期的错误状态码',
};

const STATUS_TITLES: Record<number, string> = {
  401: '密钥或身份被拒绝',
  402: '账户余额不足',
  403: '访问被拒绝',
  404: '接口路径不存在',
  408: '请求超时',
  429: '请求被限流或配额用尽',
  500: '服务端内部错误',
  502: '网关上游错误',
  503: '服务暂时不可用',
  504: '网关超时',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function short(value: string, limit = 160): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

/** Strip obvious credential shapes. Used on every text that can reach the diagnostic report. */
export function redactSecrets(input: string): string {
  return input
    .replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, '[已脱敏密钥]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1[已脱敏]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, '$1[已脱敏]')
    .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[已脱敏]@');
}

/** Host-level endpoint label: no scheme path, query or credentials. */
export function endpointHostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.host || null;
  } catch {
    return null;
  }
}

function stripCredentials(value: string): string {
  try {
    const parsed = new URL(value);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return value;
  }
}

function durationFromEvidence(evidence: string): number | null {
  let best: number | null = null;
  const pattern = /(\d+(?:\.\d+)?)\s*ms\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(evidence)) !== null) {
    const ms = Number(match[1]);
    if (Number.isFinite(ms) && (best === null || ms > best)) best = ms;
  }
  return best;
}

/**
 * Decide the verdict kind from the report's own verdict plus the failed
 * assertions. Pure function so every caller shares one decision table.
 */
export function resolveV5VerdictKind(facts: {
  level: string | null;
  incomplete: boolean;
  criticalFailed: number;
  worstStatus: number | null;
  failureLayer: string | null;
}): V5VerdictKind {
  if (facts.worstStatus !== null && (ACCOUNT_BLOCK_STATUSES as readonly number[]).includes(facts.worstStatus)) {
    return 'account-blocked';
  }
  if (facts.worstStatus !== null && (OPERATIONAL_STATUSES as readonly number[]).includes(facts.worstStatus)) {
    return 'operational';
  }
  if (facts.failureLayer === 'connection' && facts.criticalFailed > 0) return 'operational';
  const rank = facts.level === null ? -1 : (LADDER as readonly string[]).indexOf(facts.level);
  if (rank >= 1 && !facts.incomplete && facts.criticalFailed === 0) return 'protocol-pass';
  if (facts.criticalFailed > 0 || rank === 0) return 'protocol-fail';
  if (facts.incomplete) return 'limited';
  return 'not-measured';
}

interface ParsedAssertion {
  id: string;
  name: string;
  scenario: string;
  level: string;
  status: string;
  httpStatus: number | null;
  actual: string;
  expected: string;
  evidence: string;
}

function parseAssertions(report: Record<string, unknown>): ParsedAssertion[] {
  return arr(report.assertions).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = text(entry.id);
    if (id === null) return [];
    return [
      {
        id,
        name: text(entry.name) ?? id,
        scenario: text(entry.scenario) ?? '',
        level: text(entry.level) ?? 'critical',
        status: text(entry.status) ?? 'skip',
        httpStatus: num(entry.httpStatus),
        actual: text(entry.actual) ?? '',
        expected: text(entry.expected) ?? '',
        evidence: text(entry.evidence) ?? '',
      },
    ];
  });
}

function parseScenarios(report: Record<string, unknown>): Array<{ id: string; status: string; requests: number | null }> {
  return arr(report.scenarios).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = text(entry.id);
    if (id === null) return [];
    return [{ id, status: text(entry.status) ?? 'skip', requests: num(entry.requests) }];
  });
}

function scenarioDurations(assertions: ParsedAssertion[]): Map<string, number | null> {
  const durations = new Map<string, number | null>();
  for (const assertion of assertions) {
    const ms = durationFromEvidence(assertion.evidence);
    if (ms === null) continue;
    const current = durations.get(assertion.scenario);
    if (current === undefined || current === null || ms > current) durations.set(assertion.scenario, ms);
  }
  return durations;
}

function emptySteps(runState: V5State): V5Step[] {
  return STEP_ORDER.map(({ id, scenario }) => ({
    id,
    scenario,
    status:
      runState === 'running'
        ? ('running' as const)
        : runState === 'stopped' || runState === 'expired'
          ? ('stopped' as const)
          : ('not-run' as const),
    durationMs: null,
    requests: null,
  }));
}

/**
 * Build the single result model. `report` is the parsed report JSON (or null);
 * `runState` is the runner state when there is no report yet.
 */
const PROTOCOL_STATUS_ZH: Record<V5ProtocolStatus, string> = {
  passed: '通过',
  failed: '失败',
  running: '检测中',
  'no-result': '无结果',
  'not-run': '未执行',
};
const PROTOCOL_STATUS_EN: Record<V5ProtocolStatus, string> = {
  passed: 'passed',
  failed: 'failed',
  running: 'running',
  'no-result': 'no result',
  'not-run': 'not run',
};

function protocolRow(
  id: V5ProtocolId,
  status: V5ProtocolStatus,
  detail: string,
  httpStatus: number | null = null,
  responseModel: string | null = null,
  durationMs: number | null = null,
): V5ProtocolRow {
  return { id, name: V5_PROTOCOL_NAMES[id], status, httpStatus, detail, responseModel, durationMs };
}

function probeRow(
  id: 'chat' | 'messages',
  probe: V5ProtocolProbe | null | undefined,
  fallback: { status: V5ProtocolStatus; detail: string },
): V5ProtocolRow {
  if (probe === null || probe === undefined || typeof probe !== 'object') {
    return protocolRow(id, fallback.status, fallback.detail);
  }
  const known: V5ProtocolStatus[] = ['passed', 'failed', 'running', 'no-result', 'not-run'];
  const status = known.includes(probe.status) ? probe.status : 'no-result';
  return protocolRow(
    id,
    status,
    text(probe.detail) ?? fallback.detail,
    typeof probe.httpStatus === 'number' ? probe.httpStatus : null,
    text(probe.responseModel),
    typeof probe.durationMs === 'number' ? probe.durationMs : null,
  );
}

export function buildV5Result(input: V5ResultInput): V5ResultModel {
  const report = isRecord(input.report) ? input.report : null;
  const expired = input.expired === true;
  const config = isRecord(input.config) ? input.config : null;
  const error = text(input.error);

  if (report === null) {
    const runRaw = text(input.runState) ?? 'not-run';
    let state: V5State;
    if (expired) state = 'expired';
    else if (runRaw === 'running' || runRaw === 'queued' || runRaw === 'stopping') state = 'running';
    else if (runRaw === 'stopped') state = 'stopped';
    else if (runRaw === 'failed') state = 'failed';
    else state = 'not-run';

    const kind: V5VerdictKind = state;
    const headline =
      state === 'running'
        ? '检测进行中'
        : state === 'stopped'
          ? '检测已停止'
          : state === 'failed'
            ? '运行没有完成'
            : state === 'expired'
              ? '结果已过期'
              : '还没有检测';
    const headlineEn =
      state === 'running'
        ? 'Check in progress'
        : state === 'stopped'
          ? 'Check stopped'
          : state === 'failed'
            ? 'The run did not finish'
            : state === 'expired'
              ? 'Result expired'
              : 'No check yet';
    const nextStep =
      state === 'running'
        ? '等待检测结束，或停止检测。'
        : state === 'stopped'
          ? '重新检测，拿到完整结果。'
          : state === 'failed'
            ? '按错误提示修复后重新检测。'
            : state === 'expired'
              ? '重新检测，旧结果和旧配置都不再可用。'
              : '填好地址、密钥、模型，然后开始检测。';

    const steps = emptySteps(state);
    const can = [] as string[];
    const usage = state === 'not-run' ? [] : [nextStep];
    const protocolFallbackStatus: V5ProtocolStatus =
      state === 'running' ? 'running' : state === 'failed' ? 'failed' : 'not-run';
    const protocolFallbackDetail =
      state === 'running'
        ? '检测进行中，尚未返回协议结论。'
        : state === 'failed'
          ? '运行没有完成，未得出协议结论。'
          : state === 'stopped'
            ? '检测已停止，未得出协议结论。'
            : state === 'expired'
              ? '结果已过期，请重新检测。'
              : '还没有检测。';
    const protocols: V5ProtocolRow[] = [
      protocolRow('responses', protocolFallbackStatus, protocolFallbackDetail),
      probeRow('chat', input.protocols?.chat, { status: protocolFallbackStatus, detail: protocolFallbackDetail }),
      probeRow('messages', input.protocols?.messages, { status: protocolFallbackStatus, detail: protocolFallbackDetail }),
    ];
    const pending = state === 'running' || protocols.some((row) => row.status === 'running');
    const [responsesRow, chatRow] = protocols;
    const access = buildAccessConclusion({
      verdictKind: kind,
      demo: false,
      running: state === 'running',
      responses: responsesRow ?? protocolRow('responses', 'not-run', ''),
      chat: chatRow ?? protocolRow('chat', 'not-run', ''),
    });
    return {
      state,
      verdictKind: kind,
      headline,
      headlineEn,
      summary: state === 'failed' && error !== null ? short(error, 160) : headline,
      nextStep,
      demo: false,
      vault: false,
      level: null,
      warnings: 0,
      criticalFailures: [],
      incomplete: false,
      failureLayer: null,
      steps,
      protocols,
      access,
      pending,
      can,
      canCaveat: false,
      problems: [],
      usage,
      evidence: {
        requestPhases: steps.map((step) => ({
          id: step.id,
          scenario: step.scenario,
          status: step.status,
          requests: step.requests,
          durationMs: step.durationMs,
        })),
        httpStatuses: [],
        counts: { pass: 0, fail: 0, warn: 0, skip: 0 },
        assertions: [],
        tested: [],
        notTested: [],
        protocolOnly: true,
      },
      config: { allowed: false, reasonKey: `result.config.reasons.${state === 'expired' ? 'expired' : state === 'running' ? 'running' : state === 'stopped' ? 'stopped' : 'fail'}`, snippet: null },
      diagnostic: { zh: '', en: '' },
      endpointHost: endpointHostOf(typeof config?.baseUrl === 'string' ? config.baseUrl : null),
      endpointDisplay: null,
      model: text(config?.model),
      toolVersion: null,
      generatedAt: null,
      requests: null,
      maxRequests: null,
      expired,
      error,
      reportPath: input.reportPath ?? null,
    };
  }

  const verdict = isRecord(report.verdict) ? report.verdict : {};
  const level = text(verdict.level);
  const incomplete = verdict.incomplete === true;
  const source = text(verdict.source) ?? 'mock';
  const demo = source !== 'live';
  const failureLayer = text(verdict.failureLayer);
  const criticalFailures = arr(verdict.criticalFailures).filter((v): v is string => typeof v === 'string');
  const warnings = num(verdict.warnings) ?? 0;

  const assertions = parseAssertions(report);
  const scenarios = parseScenarios(report);
  const failed = assertions.filter((a) => a.status === 'fail');
  const failedCritical = failed.filter((a) => a.level === 'critical');
  const failedWarnings = failed.filter((a) => a.level === 'warning');
  const accountHit = failed.find(
    (a) => a.httpStatus !== null && (ACCOUNT_BLOCK_STATUSES as readonly number[]).includes(a.httpStatus),
  );
  const operationalHit = failed.find(
    (a) => a.httpStatus !== null && (OPERATIONAL_STATUSES as readonly number[]).includes(a.httpStatus),
  );
  const worstStatus = accountHit?.httpStatus ?? operationalHit?.httpStatus ?? null;

  const kind: V5VerdictKind = resolveV5VerdictKind({
    level,
    incomplete,
    criticalFailed: failedCritical.length,
    worstStatus,
    failureLayer,
  });

  const state: V5State = expired ? 'expired' : 'completed';
  const durations = scenarioDurations(assertions);
  const scenarioById = new Map(scenarios.map((s) => [s.id, s]));
  const failedWarnScenarios = new Set(failedWarnings.map((a) => a.scenario));
  const blockingScenario = accountHit?.scenario ?? null;

  let blockingReached = false;
  const steps: V5Step[] = STEP_ORDER.map(({ id, scenario }) => {
    const sc = scenarioById.get(scenario);
    let status: V5StepStatus;
    if (!blockingReached && blockingScenario !== null && scenario === blockingScenario) {
      blockingReached = true;
      status = 'blocked';
    } else if (blockingReached) {
      status = 'not-tested';
    } else if (sc === undefined || sc.status === 'skip') {
      status = 'not-tested';
    } else if (sc.status === 'fail') {
      status = 'fail';
    } else if (sc.status === 'pass') {
      status = failedWarnScenarios.has(scenario) ? 'warn' : 'pass';
    } else {
      status = 'not-tested';
    }
    return {
      id,
      scenario,
      status,
      durationMs: durations.get(scenario) ?? null,
      requests: sc?.requests ?? null,
    };
  });

  const headline = (() => {
    switch (kind) {
      case 'protocol-pass':
        return demo ? '协议检测通过（模拟演示）' : '协议检测通过';
      case 'protocol-fail':
        return '协议检测未通过';
      case 'limited':
        return '结论有限：检测没有跑完';
      case 'account-blocked':
        return '被账户或端点阻断';
      case 'operational':
        return '端点当前不可用';
      default:
        return '没测出结果';
    }
  })();
  // The diagnostic report is copied in English too; its two summary sentences must not fall
  // back to the Chinese ones, or the "English version" would be a half-translated document.
  const headlineEn = (() => {
    switch (kind) {
      case 'protocol-pass':
        return demo ? 'Protocol check passed (simulated demo)' : 'Protocol check passed';
      case 'protocol-fail':
        return 'Protocol check failed';
      case 'limited':
        return 'Limited conclusion: the check did not finish';
      case 'account-blocked':
        return 'Blocked by the account or endpoint';
      case 'operational':
        return 'The endpoint is currently unavailable';
      default:
        return 'No result measured';
    }
  })();

  const summaryParts: string[] = [];
  if (kind === 'protocol-pass') summaryParts.push('协议层的关键检查全部通过。');
  else if (kind === 'protocol-fail') summaryParts.push(`有 ${failedCritical.length} 项关键检查没有通过。`);
  else if (kind === 'limited') summaryParts.push('检测没有跑完整，暂时不能下结论。');
  else if (kind === 'account-blocked') summaryParts.push(`对方返回了 ${String(worstStatus)}，后面的步骤没有继续检测。`);
  else if (kind === 'operational') summaryParts.push(`端点返回了 ${String(worstStatus)}，或连接失败。`);
  if (failedWarnings.length > 0) summaryParts.push(`另有 ${failedWarnings.length} 条警告。`);
  if (incomplete && kind !== 'limited') summaryParts.push('这次运行不完整。');
  if (demo) summaryParts.push('这是一次模拟演示，不代表真实端点。');

  const sortedCritical = [...failedCritical].sort((a, b) => Number(b.httpStatus !== null) - Number(a.httpStatus !== null));
  const problems: V5Problem[] = [
    ...sortedCritical.map((a) => {
      const title =
        (a.httpStatus !== null ? STATUS_TITLES[a.httpStatus] : undefined) ??
        PROBLEM_TITLES[a.id] ??
        '有一项关键检查没有通过';
      const http = a.httpStatus !== null ? `HTTP ${String(a.httpStatus)}；` : '';
      const statusTag = PROBLEM_TITLES[a.id] && a.httpStatus !== null ? `${PROBLEM_TITLES[a.id]}；` : '';
      return {
        kind: 'critical' as const,
        title: a.httpStatus !== null ? `${title}（${PROBLEM_TITLES[a.id] ?? 'HTTP 状态'}）` : title,
        detail: short(redactSecrets(`${statusTag}${http}${a.actual || a.expected || '实际结果与预期不符'}`), 200),
        status: a.httpStatus,
      };
    }),
    ...failedWarnings.map((a) => ({
      kind: 'warning' as const,
      title: PROBLEM_TITLES[a.id] ?? '有一项警告级检查没有通过',
      detail: short(redactSecrets(a.actual || a.expected || '详见证据。'), 200),
      status: a.httpStatus,
    })),
  ];
  if (problems.length === 0 && kind !== 'protocol-pass') {
    problems.push({
      kind: 'critical',
      title: kind === 'limited' ? '检测没有跑完整' : kind === 'not-measured' ? '没有得到可以下结论的结果' : '检测没有完成',
      detail: failureLayer !== null && failureLayer !== 'none' ? `失败阶段：${failureLayer}` : '报告里没有可用的失败断言。',
      status: worstStatus,
    });
  }

  const can: string[] = [];
  if (kind === 'protocol-pass') {
    if (steps.find((s) => s.id === 'connect')?.status === 'pass' || steps.find((s) => s.id === 'connect')?.status === 'warn') {
      can.push('非流式对话：返回合法的协议响应');
    }
    if (steps.find((s) => s.id === 'stream')?.status === 'pass' || steps.find((s) => s.id === 'stream')?.status === 'warn') {
      can.push('流式输出：事件按顺序完整结束');
    }
    if (steps.find((s) => s.id === 'tools')?.status === 'pass' || steps.find((s) => s.id === 'tools')?.status === 'warn') {
      can.push('工具调用：返回结构正确的调用并可回传结果');
    }
    if (steps.find((s) => s.id === 'continue')?.status === 'pass' || steps.find((s) => s.id === 'continue')?.status === 'warn') {
      can.push('多轮续接：无状态回放保持对话顺序');
    }
  }

  const nextStep = (() => {
    switch (kind) {
      case 'protocol-pass':
        return demo
          ? '换成真实端点重新检测，才能生成可用的 Codex 配置。'
          : '复制并保存下面的 Codex 配置片段，并确认密钥所在环境变量已设置。';
      case 'protocol-fail':
        return `先处理第一条关键问题：${problems[0]?.title ?? '关键检查未通过'}，然后重新检测。`;
      case 'limited':
        return '把没有跑完的部分重新检测一遍，再下结论。';
      case 'account-blocked':
        return `先解决对方的访问限制（HTTP ${String(worstStatus)}），再重新检测。`;
      case 'operational':
        return `检查 API 地址和端点状态（HTTP ${String(worstStatus ?? '连接失败')}），再重新检测。`;
      default:
        return '再跑一次完整检测。';
    }
  })();
  const nextStepEn = (() => {
    switch (kind) {
      case 'protocol-pass':
        return demo
          ? 'Run the check again against a real endpoint to generate a usable Codex config.'
          : 'Copy and save the Codex config snippet below and make sure the key environment variable is set.';
      case 'protocol-fail':
        return 'Fix the first critical problem (see Failed items), then run the check again.';
      case 'limited':
        return 'Re-run the parts that did not finish, then draw a conclusion.';
      case 'account-blocked':
        return `Resolve the endpoint's access restriction (HTTP ${String(worstStatus)}), then run the check again.`;
      case 'operational':
        return `Check the API address and endpoint status (HTTP ${String(worstStatus ?? 'connection failed')}), then run the check again.`;
      default:
        return 'Run a complete check again.';
    }
  })();

  const usage: string[] = [];
  if (kind === 'protocol-pass') {
    if (demo) {
      usage.push('这是一次模拟演示：不能据此配置真实端点。');
      usage.push('换成真实端点重新检测后，再复制配置。');
    } else {
      usage.push('把下面的配置片段写入 Codex 配置，并让密钥环境变量在启动 Codex 的终端里生效。');
      usage.push('真实 Codex 会话与代码编辑能力需要你在本地另行验证；本工具没有运行它们。');
    }
  } else {
    usage.push(nextStep);
  }

  const configReasonKey = expired
    ? 'result.config.reasons.expired'
    : kind === 'account-blocked'
      ? 'result.config.reasons.blocked'
      : kind === 'limited' || kind === 'not-measured'
        ? 'result.config.reasons.limited'
        : kind === 'protocol-pass' && demo
          ? 'result.config.reasons.mock'
          : kind === 'protocol-pass'
            ? null
            : 'result.config.reasons.fail';

  const snapBase = text(config?.baseUrl);
  const snapModel = text(config?.model);
  const keyEnv = text(config?.apiKeyEnv) ?? 'CODEX_COMPAT_API_KEY';
  let snippet: string | null = null;
  let allowed = false;
  let reasonKey = configReasonKey;
  if (configReasonKey === null) {
    if (snapBase !== null && snapModel !== null && level !== null) {
      try {
        const built = buildCodexConfig({ baseUrl: snapBase, model: snapModel, keyEnv, verdictLevel: level });
        if (built === null) {
          snippet = null;
          reasonKey = 'result.config.reasons.noSnapshot';
        } else {
          snippet = [built.toml, '', ...built.placement.map((line) => `# ${line}`), `# ${built.assumption}`].join('\n');
          allowed = true;
        }
      } catch {
        snippet = null;
        reasonKey = 'result.config.reasons.noSnapshot';
      }
    } else {
      reasonKey = 'result.config.reasons.noSnapshot';
    }
  }

  const evidence: V5Evidence = {
    requestPhases: steps.map((step) => ({
      id: step.id,
      scenario: step.scenario,
      status: step.status,
      requests: step.requests,
      durationMs: step.durationMs,
    })),
    httpStatuses: [...new Set(assertions.map((a) => a.httpStatus).filter((s): s is number => s !== null))].sort((a, b) => a - b),
    counts: {
      pass: assertions.filter((a) => a.status === 'pass').length,
      fail: failedCritical.length,
      warn: failedWarnings.length,
      skip: assertions.filter((a) => a.status === 'skip').length,
    },
    assertions: assertions.map((a) => ({
      id: a.id,
      name: a.name,
      scenario: a.scenario,
      level: a.level,
      status: a.status,
      httpStatus: a.httpStatus,
    })),
    tested: arr(report.scope).length === 0 && isRecord(report.scope) ? arr(report.scope.tested).map((v) => String(v)) : arr(isRecord(report.scope) ? report.scope.tested : []).map((v) => String(v)),
    notTested: arr(isRecord(report.scope) ? report.scope.notTested : []).map((v) => String(v)),
    protocolOnly: true,
  };

  const endpoint = isRecord(report.endpoint) ? report.endpoint : {};
  const displayRaw = text(endpoint.display);
  const endpointDisplay = displayRaw === null ? null : stripCredentials(displayRaw);
  const endpointHost = endpointHostOf(displayRaw) ?? endpointHostOf(snapBase);
  const tool = isRecord(report.tool) ? report.tool : {};
  const toolVersion = text(tool.version);
  const generatedAt = text(report.generatedAt);
  const modelName = text(report.model) ?? snapModel;
  const counters = isRecord(report.counters) ? report.counters : {};

  const protocolDemoDetail = '离线演示没有发送真实请求，未执行。';
  const withStatus = (sentence: string): string => (worstStatus === null ? sentence : `HTTP ${String(worstStatus)}：${sentence}`);
  const responsesStatus: V5ProtocolStatus = expired
    ? 'not-run'
    : demo
      ? 'not-run'
      : kind === 'protocol-pass'
        ? 'passed'
        : kind === 'protocol-fail' || kind === 'account-blocked' || kind === 'operational'
          ? 'failed'
          : 'no-result';
  const responsesDetail = expired
    ? '结果已过期，旧结论不再展示，请重新检测。'
    : demo
      ? protocolDemoDetail
      : kind === 'protocol-pass'
        ? `协议检测通过${level === null ? '' : `（等级 ${level}）`}。`
        : kind === 'limited'
          ? '检测没有跑完整，结论有限。'
          : kind === 'protocol-fail'
            ? `有 ${failedCritical.length} 项关键检查没有通过。`
            : kind === 'account-blocked'
              ? withStatus('账户或端点阻断了检测。')
              : kind === 'operational'
                ? withStatus('端点当前不可用或连接失败。')
                : '没测出协议结论。';
  const probeFallback: { status: V5ProtocolStatus; detail: string } = expired
    ? { status: 'not-run', detail: '结果已过期，请重新检测。' }
    : demo
      ? { status: 'not-run', detail: protocolDemoDetail }
      : { status: 'not-run', detail: '本次运行没有这项协议探测的记录。' };
  const protocols: V5ProtocolRow[] = [
    protocolRow('responses', responsesStatus, responsesDetail),
    probeRow('chat', input.protocols?.chat, probeFallback),
    probeRow('messages', input.protocols?.messages, probeFallback),
  ];
  const pending = protocols.some((row) => row.status === 'running');
  const [responsesRow, chatRow] = protocols;
  const access = buildAccessConclusion({
    verdictKind: kind,
    demo,
    running: false,
    responses: responsesRow ?? protocolRow('responses', 'no-result', ''),
    chat: chatRow ?? protocolRow('chat', 'not-run', ''),
  });

  const diagnostic = buildDiagnostic({
    toolVersion,
    generatedAt,
    endpointHost,
    model: modelName,
    headline,
    headlineEn,
    level,
    demo,
    tested: evidence.tested,
    notTested: evidence.notTested,
    failedAssertions: failed,
    counts: evidence.counts,
    criticalFailures,
    failureLayer,
    worstStatus,
    nextStep,
    nextStepEn,
    protocols,
    access,
  });

  return {
    state,
    verdictKind: kind,
    headline,
    headlineEn,
    summary: summaryParts.join(' '),
    nextStep,
    demo,
    vault: false,
    level,
    warnings,
    criticalFailures,
    incomplete,
    failureLayer,
    steps,
    protocols,
    access,
    pending,
    can,
    canCaveat: kind === 'protocol-pass',
    problems,
    usage,
    evidence,
    config: { allowed, reasonKey, snippet },
    diagnostic,
    endpointHost,
    endpointDisplay,
    model: modelName,
    toolVersion,
    generatedAt,
    requests: num(counters.requests),
    maxRequests: num(counters.maxRequests),
    expired,
    error,
    reportPath: input.reportPath ?? null,
  };
}

function buildDiagnostic(input: {
  toolVersion: string | null;
  generatedAt: string | null;
  endpointHost: string | null;
  model: string | null;
  headline: string;
  headlineEn: string;
  level: string | null;
  demo: boolean;
  tested: string[];
  notTested: string[];
  failedAssertions: ParsedAssertion[];
  counts: { pass: number; fail: number; warn: number; skip: number };
  criticalFailures: string[];
  failureLayer: string | null;
  worstStatus: number | null;
  nextStep: string;
  nextStepEn: string;
  protocols: V5ProtocolRow[];
  access: V5AccessConclusion;
}): V5DiagnosticReport {
  const {
    toolVersion,
    generatedAt,
    endpointHost,
    model,
    headline,
    headlineEn,
    level,
    demo,
    tested,
    notTested,
    failedAssertions,
    counts,
    criticalFailures,
    failureLayer,
    worstStatus,
    nextStep,
    nextStepEn,
    protocols,
    access,
  } = input;
  const failureStage = failedAssertions[0]?.scenario ?? (failureLayer !== null && failureLayer !== 'none' ? failureLayer : '无');
  const failedIds = failedAssertions.slice(0, 8).map((a) => a.id);
  const failedTail = failedAssertions.length > 8 ? ` …(+${failedAssertions.length - 8})` : '';
  const stageLine = failedAssertions[0]
    ? `${failedAssertions[0].name}（场景 ${failedAssertions[0].scenario}）`
    : String(failureStage);
  const stageLineEn = failedAssertions[0]
    ? `${failedAssertions[0].name} (scenario ${failedAssertions[0].scenario})`
    : (failureLayer ?? 'none');
  const statusText = worstStatus !== null ? `HTTP ${worstStatus}` : (failureLayer ?? '无');
  const statusTextEn = worstStatus !== null ? `HTTP ${worstStatus}` : (failureLayer ?? 'none');
  const testedShort = tested.slice(0, 6).map((line) => short(line, 120)).join('；') || '无';
  const notTestedShort = notTested.slice(0, 4).map((line) => short(line, 140)).join('；') || '无';
  const testedShortEn = tested.slice(0, 6).map((line) => short(line, 120)).join('; ') || 'none';
  const notTestedShortEn = notTested.slice(0, 4).map((line) => short(line, 140)).join('; ') || 'none';
  const protocolLineZh = `协议探测：${protocols.map((row) => `${row.name}：${PROTOCOL_STATUS_ZH[row.status]}`).join('；')}`;
  const protocolLineEn = `Protocol probes: ${protocols.map((row) => `${row.name}: ${PROTOCOL_STATUS_EN[row.status]}`).join('; ')}`;
  const accessLineZh = `接入结论：${access.label}（原生 Responses：${PROTOCOL_STATUS_ZH[access.native.status]}；转换接入（Chat Completions）：${PROTOCOL_STATUS_ZH[access.conversion.status]}）；兜底转换：${access.fallback.used ? `已使用（${access.fallback.method}）` : '未使用'}`;
  const accessLineEn = `Access conclusion: ${ACCESS_LABELS_EN[access.kind]} (native Responses: ${PROTOCOL_STATUS_EN[access.native.status]}; converted access (Chat Completions): ${PROTOCOL_STATUS_EN[access.conversion.status]}); fallback conversion: ${access.fallback.used ? 'used' : 'not used'}`;

  const zh = [
    'codex-compat 诊断报告（已脱敏）',
    `工具版本：${toolVersion ?? '未知'}`,
    `检测时间：${generatedAt ?? '未知'}`,
    `端点主机：${endpointHost ?? '未提供'}`,
    `模型：${model ?? '未提供'}`,
    `结论：${headline}${level === null ? '' : `（等级 ${level}）`}${demo ? '；来源：模拟演示' : '；来源：真实端点'}`,
    '证据范围：协议重放（没有运行真实 Codex 会话）',
    protocolLineZh,
    accessLineZh,
    `已验证范围：${testedShort}`,
    `未验证项：${notTestedShort}`,
    `失败阶段与状态码：${stageLine} / ${statusText}`,
    `断言摘要：通过 ${counts.pass} / 关键未通过 ${counts.fail} / 警告 ${counts.warn} / 跳过 ${counts.skip}${criticalFailures.length > 0 ? `；关键失败项：${criticalFailures.join(', ')}` : ''}`,
    `未通过项：${failedIds.length > 0 ? failedIds.join(', ') + failedTail : '无'}`,
    `下一步：${nextStep}`,
  ].join('\n');

  const en = [
    'codex-compat diagnostic report (redacted)',
    `Tool version: ${toolVersion ?? 'unknown'}`,
    `Checked at: ${generatedAt ?? 'unknown'}`,
    `Endpoint host: ${endpointHost ?? 'not provided'}`,
    `Model: ${model ?? 'not provided'}`,
    `Conclusion: ${headlineEn}${level === null ? '' : ` (level ${level})`}${demo ? '; source: simulated demo' : '; source: live endpoint'}`,
    'Evidence scope: protocol replay (no real Codex session was run)',
    protocolLineEn,
    accessLineEn,
    `Tested: ${testedShortEn}`,
    `Not tested: ${notTestedShortEn}`,
    `Failure stage and status: ${stageLineEn} / ${statusTextEn}`,
    `Assertion summary: pass ${counts.pass} / critical fail ${counts.fail} / warning ${counts.warn} / skipped ${counts.skip}${criticalFailures.length > 0 ? `; critical failures: ${criticalFailures.join(', ')}` : ''}`,
    `Failed items: ${failedIds.length > 0 ? failedIds.join(', ') + failedTail : 'none'}`,
    `Next step: ${nextStepEn}`,
  ].join('\n');

  return { zh: redactSecrets(zh), en: redactSecrets(en) };
}
