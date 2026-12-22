/**
 * D03 view model — the read-only lens the GUI puts on a report JSON.
 *
 * WHY this is a module and not inline page code: the frozen GUI order requires the
 * result page to render only fields that exist, to never recompute a verdict, and
 * to keep every claim traceable. That is a mapping contract, so it is written here
 * once, driven by `tests/gui-d03-view.test.ts` against fixed samples, and the page
 * (and the built `gui/d03/view.js` bundle) is a thin shell over it.
 *
 * The rules this module encodes, all of them from the frozen review (line-level
 * citations live in `docs/gui-d03-field-map.md`):
 *
 * - The four first-screen questions are answered in a fixed order, and the
 *   conclusion question is never answered with a bare PASS.
 * - `protocolCeiling` and `evidenceCeiling` are ladder positions, compared as
 *   ranks: no numeric difference, no percentage, no invented composite score.
 * - The four counters map to the assertion rows' own `status` values
 *   (pass / warn / fail / skip). `scope.notTested` is presented separately and is
 *   never folded into `skip`.
 * - A field the report does not carry renders as "未提供" — never as a default
 *   value, and never as a zero invented for a missing counter.
 * - A mock run says so on every screen, in words, not only in colour.
 * - A failure row's cause, impact and remediation hint are each shown as
 *   "原因未确定 / 影响未提供 / 复现建议未提供" when the report has nothing to back them.
 */

import { REPORT_SCHEMA_VERSION } from '../constants.js';
import type { VerdictLevel } from '../types.js';

/** The verdict ladder, in rank order. A rung is never skipped. */
export const LADDER: readonly VerdictLevel[] = [
  'NOT-READY',
  'RESPONSES-COMPATIBLE',
  'CODEX-SMOKE-TESTED',
  'CODEX-READY',
];

export const MISSING_TEXT = '未提供';

/** Rank of a ladder position, or `null` when the value is not on the ladder. */
export function ladderIndex(level: unknown): number | null {
  if (typeof level !== 'string') return null;
  const index = LADDER.indexOf(level as VerdictLevel);
  return index === -1 ? null : index;
}

/**
 * A single displayed fact plus where it came from. `source` is the JSON path
 * (`verdict.level`) or a sentence saying the report does not carry the field, so
 * provenance can be shown without a second lookup table.
 */
export interface Field<T> {
  value: T | null;
  display: string;
  source: string;
  missing: boolean;
}

/** Wrap a maybe-present value; absent values become an explicit "未提供". */
export function field<T>(
  value: T | null | undefined,
  source: string,
  format: (value: T) => string = (v) => String(v),
): Field<T> {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
    return { value: null, display: MISSING_TEXT, source: `${source}（报告未提供该字段）`, missing: true };
  }
  return { value, display: format(value), source, missing: false };
}

export interface D03Question {
  question: string;
  answer: string;
  /** Fields the answer was read from. */
  source: string;
  /** Extra line when the answer only holds inside a stated boundary. */
  boundary: string | null;
}

export interface D03Failure {
  scenario: string;
  id: string;
  level: string;
  status: string;
  /**
   * The row's HTTP status as the report records it (empty when the report carries none). The
   * failure card uses it to tell an account-side refusal apart from a protocol failure, so a 402
   * gets the account step instead of the report's routing advice (R10-2).
   */
  httpStatus: string;
  /** Fixed five-part block: expected / actual / cause / impact / remediation. */
  expected: string;
  actual: string;
  cause: string;
  impact: string;
  remediation: string;
}

export interface D03DetailRow {
  scenario: string;
  id: string;
  name: string;
  level: string;
  status: string;
  skipKind: string | null;
  httpStatus: string;
  duplicateId: boolean;
  expected: string;
  actual: string;
  evidence: string;
}

export interface D03Scenario {
  id: string;
  title: string;
  rows: D03DetailRow[];
}

/**
 * The one sentence the result page exists to deliver. Four classes, never merged:
 * `usable` (the run finished and the level is RESPONSES-COMPATIBLE or above),
 * `unusable` (the run finished and the level is below that), `operational` (the endpoint
 * or the account refused — a 402/401/403/404/429/5xx is a state on their side, not a gap
 * in what this run measured) and `not-measured` (the run carried no level, or it stopped
 * before it finished with nothing recorded against it).
 *
 * WHY the split is here and not in the page: "the gateway has no balance" and "this
 * endpoint does not speak the dialect" reach a reader as two different facts, and a
 * run that stopped early reaches them as a third. Deriving that from the report's own
 * fields — `verdict.level`, `verdict.incomplete`, `scope`, each failing row's
 * `httpStatus`, and the fix layer the ground round added — keeps the page a shell.
 *
 * Second visual-gate round: `operational` is its own class because reading a 402 as
 * 「没测出来」 told the operator to re-run a run that could only fail the same way, and
 * because the class is also the colour and the tone word (色 + 文案双通道) the reviewer
 * asked the three failure stories to be distinguishable by.
 */
export type D03ConclusionKind = 'usable' | 'unusable' | 'not-measured' | 'operational';

export interface D03Conclusion {
  kind: D03ConclusionKind;
  /** 能用 / 不能用 / 没测出来, with the report's own level when it carries one. */
  headline: string;
  /** Why, in the report's own terms. */
  why: string;
  /** What the reader should do next. */
  next: string;
  /** Operational causes: the account or the gateway, not the dialect. */
  operational: string[];
  /** Dialect-level incompatibilities. */
  protocol: string[];
  /** A passing run that still carries warn-level failures; never silent. */
  warning: string | null;
  /** What an unfinished run did not measure. */
  notMeasured: string[];
  /** True when the conclusion is about the bundled fake endpoint, not a gateway. */
  demo: boolean;
}

/** What one failing row contributes to the operational / protocol split. */
interface FailureFact {
  id: string;
  httpStatus: string | null;
  layer: string | null;
}

export interface D03View {
  ok: boolean;
  error: { kind: 'empty' | 'unreadable-json' | 'not-a-report'; message: string; detail: string | null } | null;
  warnings: string[];
  identity: {
    tool: Field<string>;
    version: Field<string>;
    generatedAt: Field<string>;
    schemaVersion: Field<string>;
    mode: Field<string>;
    endpointDisplay: Field<string>;
    endpointClass: Field<string>;
  };
  /** Words-first source label; colour is never the only signal. */
  sourceLabel: string;
  mock: boolean;
  questions: D03Question[];
  verdict: {
    level: Field<string>;
    levelLabel: string;
    scope: Field<string>;
    incomplete: Field<boolean>;
    completenessNote: Field<string>;
    realCliTested: Field<boolean>;
    cliVerified: Field<boolean>;
    cliLevel: Field<string>;
  };
  /** The three-class conclusion, shown above every other panel. */
  conclusion: D03Conclusion;
  ceilings: {
    protocol: Field<string>;
    evidence: Field<string>;
    /** `equal` / `evidence-lower` / `evidence-higher` / `unknown`. */
    relation: 'equal' | 'evidence-lower' | 'evidence-higher' | 'unknown';
    explanation: string;
  };
  counts: {
    passed: number | null;
    warned: number | null;
    failed: number | null;
    skipped: number | null;
    skippedNotApplicable: number | null;
    skippedUnverified: number | null;
    totalRows: number | null;
    distinctIds: number | null;
    duplicateIdRows: Field<number>;
    note: string;
  };
  /** `scope.notTested`, presented as its own list — never as a fifth counter. */
  notTested: { items: string[]; source: string };
  unverified: {
    criticalUnverified: Field<number>;
    criticalUnrecorded: Field<number>;
    unrecordedIds: string[];
    notApplicable: Field<number>;
    rows: D03DetailRow[];
    summary: string;
  };
  failures: D03Failure[];
  scenarios: D03Scenario[];
  fixes: {
    id: string;
    title: string;
    action: string;
    confidence: string;
    triggeredBy: string[];
    appliesTo: string[];
    layer: string | null;
  }[];
  counters: {
    requests: Field<number>;
    maxRequests: Field<number>;
    timeouts: Field<number>;
    skippedScenarios: Field<number>;
  };
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const asString = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
};

const asNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const asBool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

const text = (value: unknown): string => asString(value) ?? MISSING_TEXT;

const scenarioOf = (row: Record<string, unknown>): string => text(row.scenario);
const idOf = (row: Record<string, unknown>): string => text(row.id);

function toDetailRow(row: Record<string, unknown>, duplicateIds: Set<string>): D03DetailRow {
  const id = idOf(row);
  return {
    scenario: scenarioOf(row),
    id,
    name: text(row.name),
    level: text(row.level),
    status: text(row.status),
    skipKind: asString(row.skipKind),
    httpStatus: asString(row.httpStatus) ?? MISSING_TEXT,
    duplicateId: duplicateIds.has(id),
    expected: text(row.expected),
    actual: text(row.actual),
    evidence: text(row.evidence),
  };
}

function sortRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return [...rows].sort((a, b) => {
    const s = scenarioOf(a).localeCompare(scenarioOf(b));
    if (s !== 0) return s;
    return idOf(a).localeCompare(idOf(b));
  });
}

function describeCeilings(protocol: unknown, evidence: unknown): D03View['ceilings'] {
  const p = ladderIndex(protocol);
  const e = ladderIndex(evidence);
  let relation: D03View['ceilings']['relation'] = 'unknown';
  let explanation: string;
  if (p === null || e === null) {
    explanation = '报告里的 ceiling 不在判定阶梯上，无法说明两者关系；本页不推断数值差。';
  } else if (p === e) {
    relation = 'equal';
    explanation = `协议上限与证据上限同为第 ${p + 1} 级（${LADDER[p]}）：本次运行的证据刚好支持协议能力所能支持的最高等级。`;
  } else if (e < p) {
    relation = 'evidence-lower';
    explanation =
      `证据上限低于协议上限：协议本身最多可支持 ${LADDER[p]}，而本次运行的证据只支持 ${LADDER[e]}。` +
      '两者是等级关系，不做数值相减；缺的是证据，不是协议能力。';
  } else {
    relation = 'evidence-higher';
    explanation =
      `证据上限高于协议上限（${LADDER[e]} > ${LADDER[p]}）：这是报告自身的等级关系，本页按原样呈现并标注，` +
      '不把它合并成单一结论，也不推断原因。';
  }
  return {
    protocol: field(asString(protocol), 'verdict.protocolCeiling'),
    evidence: field(asString(evidence), 'verdict.evidenceCeiling'),
    relation,
    explanation,
  };
}

export function buildD03ViewFromReport(input: unknown): D03View {
  const report = asRecord(input);
  const v = asRecord(report.verdict);
  const tool = asRecord(report.tool);
  const endpoint = asRecord(report.endpoint);
  const scopeBlock = asRecord(report.scope);
  const countersBlock = asRecord(report.counters);
  const warnings: string[] = [];

  const rows = asArray(report.assertions).map(asRecord);
  const duplicateIds = new Set<string>();
  const seenIds = new Map<string, number>();
  for (const row of rows) {
    const id = idOf(row);
    if (id === MISSING_TEXT) continue;
    const seen = (seenIds.get(id) ?? 0) + 1;
    seenIds.set(id, seen);
    if (seen > 1) duplicateIds.add(id);
  }
  /* One sentence for the whole set: the reading note is about counting rows, and naming each id
   * here would put assertion ids back into the half of the page a person reads first. The ids stay
   * visible in the table rows and their evidence folds. */
  if (duplicateIds.size > 0) {
    warnings.push(
      `有 ${duplicateIds.size} 个检查项在同一份报告里出现了多行：本页按行计数并逐行标注，另记去重后的检查项条数。`,
    );
  }

  const schemaVersion = asString(report.schemaVersion);
  if (schemaVersion !== null && schemaVersion !== REPORT_SCHEMA_VERSION) {
    warnings.push(
      `报告 schemaVersion=${schemaVersion}，本页按 ${REPORT_SCHEMA_VERSION} 的字段口径解读：字段可能已变化。`,
    );
  }
  if (rows.length === 0) {
    warnings.push('报告里没有任何断言行（assertions 为空）：本页不把它当作"全部通过"。');
  }

  const mode = asString(report.mode);
  const sourceRaw = asString(v.source);
  const mock = mode === 'mock' || sourceRaw === 'mock';
  let sourceLabel: string;
  if (mock) sourceLabel = '模拟来源：内置假端点。它是检查器与自带样本的一致，不是关于真实网关的证据。';
  else if (sourceRaw === 'live')
    sourceLabel = '真实来源：本次运行确实向报告所列端点发送了真实请求。';
  else sourceLabel = '来源未确认：报告没有给出可识别的来源字段，本页不把它当作真实验证。';

  const realCliTested = asBool(v.realCliTested);
  const cliVerified = asBool(v.cliVerified);
  const cliLevel = asString(v.cliLevel);
  const criticalUnverified = asNumber(v.criticalUnverified);
  const criticalNotApplicable = asNumber(v.criticalNotApplicable);
  const criticalUnrecorded = asNumber(v.criticalUnrecorded);
  const unrecordedIds = asArray(v.unrecordedIds)
    .map((item) => text(item))
    .filter((item) => item !== MISSING_TEXT);
  const scopeRaw = asString(v.scope);
  const incomplete = asBool(v.incomplete);
  const completenessNote = asString(v.completenessNote);

  const verdictLevel = asString(v.level);
  const levelText = verdictLevel ?? MISSING_TEXT;
  const boundaryBits: string[] = [];
  if (scopeRaw !== null && scopeRaw !== 'complete') boundaryBits.push(`本次运行范围：${scopeRaw}`);
  // The report's own field name is not a sentence a reader should meet in the main area. The
  // meaning stays the same and the raw `incomplete` field is still listed in the technical fold.
  if (incomplete === true) boundaryBits.push('本次运行没跑完：报告标为不完整');
  if (completenessNote !== null) boundaryBits.push(completenessNote);
  if (realCliTested !== true) boundaryBits.push('真实 Codex CLI 未验证');
  const boundary = boundaryBits.length > 0 ? boundaryBits.join('；') : null;

  const ceilings = describeCeilings(v.protocolCeiling, v.evidenceCeiling);

  const passed = countStatus(rows, 'pass');
  const warned = countStatus(rows, 'warn');
  const failed = countStatus(rows, 'fail');
  const skipped = countStatus(rows, 'skip');
  const skippedUnverified = rows.filter((row) => row.status === 'skip' && row.skipKind === 'unverified').length;
  const skippedNotApplicable = rows.filter((row) => row.status === 'skip' && row.skipKind !== 'unverified').length;
  const distinctIds = rows.length > 0 ? new Set(rows.map((row) => idOf(row))).size : null;
  const notTested = asArray(scopeBlock.notTested)
    .map((item) => text(item))
    .filter((item) => item !== MISSING_TEXT);
  const testedEntries = asArray(scopeBlock.tested).map((item) => text(item));

  const unverifiedRows = sortRows(rows.filter((row) => row.status === 'skip' && row.skipKind === 'unverified')).map(
    (row) => toDetailRow(row, duplicateIds),
  );

  const fixes = asArray(report.fixes).map((entry) => {
    const fx = asRecord(entry);
    return {
      id: text(fx.id),
      title: text(fx.title),
      action: text(fx.action),
      confidence: text(fx.confidence),
      triggeredBy: asArray(fx.triggeredBy).map((item) => text(item)),
      appliesTo: asArray(fx.appliesTo).map((item) => text(item)),
      /** `connection` / `protocol`, or null when the report predates the field. */
      layer: asString(fx.layer),
    };
  });
  const fixById = new Map(fixes.map((fx) => [fx.id, fx]));

  const failureFacts: FailureFact[] = [];
  const failures: D03Failure[] = sortRows(rows.filter((row) => row.status === 'fail' || row.status === 'warn')).map(
    (row) => {
      const detail = toDetailRow(row, duplicateIds);
      const fixId = asString(row.fixId);
      const fix = fixId === null ? undefined : fixById.get(fixId);
      // Collected for the three-class conclusion: the fix layer is evidence-backed when
      // the report carries it, and the row's own status code is the fallback.
      if (detail.status === 'fail') {
        failureFacts.push({ id: detail.id, httpStatus: asString(row.httpStatus), layer: fix?.layer ?? null });
      }
      return {
        scenario: detail.scenario,
        id: detail.id,
        level: detail.level,
        status: detail.status,
        httpStatus: detail.httpStatus,
        expected: detail.expected,
        actual: detail.actual,
        cause: detail.evidence === MISSING_TEXT ? '原因未确定：报告没有给出可以核对的依据。' : detail.evidence,
        impact: fix ? `${fix.title}（置信度：${fix.confidence}）` : '影响未提供：报告没有对应的处置条目。',
        remediation: fix ? fix.action : '复现建议未提供：报告没有对应的处置条目。',
      };
    },
  );

  const scenarioIds = new Set<string>(rows.map(scenarioOf));
  for (const entry of testedEntries) {
    const id = entry.trim().charAt(0);
    if (id !== '') scenarioIds.add(id);
  }
  const scenarios: D03Scenario[] = [...scenarioIds]
    .filter((id) => id !== MISSING_TEXT && id !== '')
    .sort()
    .map((id) => ({
      id,
      title: scenarioTitle(id, testedEntries),
      rows: sortRows(rows.filter((row) => scenarioOf(row) === id)).map((row) => toDetailRow(row, duplicateIds)),
    }));

  const unverifiedBits: string[] = [];
  unverifiedBits.push(
    criticalUnverified === null ? '关键项未验证数：未提供' : `关键项未验证数：${criticalUnverified}`,
  );
  if (criticalUnrecorded !== null && criticalUnrecorded > 0) {
    unverifiedBits.push(`关键项无记录数：${criticalUnrecorded}`);
  }
  if (unrecordedIds.length > 0) {
    unverifiedBits.push(`无记录的声明检查项：${unrecordedIds.length} 个（清单在技术详情里）`);
  }
  if (criticalNotApplicable !== null && criticalNotApplicable > 0) {
    unverifiedBits.push(`关键项不适用数：${criticalNotApplicable}（不适用不等于已验证）`);
  }
  if (realCliTested === null) unverifiedBits.push('真实 Codex CLI：报告未提供该字段');
  else if (realCliTested === false) unverifiedBits.push('真实 Codex CLI：未验证');
  if (cliLevel === null && realCliTested === true) unverifiedBits.push('CLI 能力等级：报告未提供');
  if (cliVerified === false) unverifiedBits.push('真实 CLI 会话：没有，所以这条结论没有 CLI 侧证据');

  const questions: D03Question[] = [
    {
      question: '这次得出了什么结论？',
      answer: mock
        ? `模拟运行的判定：${levelText}（模拟证据的结论，不是真实网关的结论）`
        : `判定：${levelText}（等级沿用报告自己的结论，本页不重新计算）`,
      source: mock ? 'verdict.level / mode' : 'verdict.level',
      boundary,
    },
    {
      question: '这个结论基于什么证据？',
      answer: sourceLabel,
      source: 'verdict.source / mode / tool.version',
      boundary:
        asString(endpoint.display) !== null
          ? `端点（报告原文，已脱敏）：${text(endpoint.display)}；分类：${text(endpoint.class)}（字面分类，不是 DNS 解析结果）`
          : null,
    },
    {
      question: '结论最多能说明什么？',
      answer: ceilings.explanation,
      source: 'verdict.protocolCeiling / verdict.evidenceCeiling',
      boundary: '本页不使用"兼容性检测通过"作为无条件总标题：标题与徽章都带等级与来源。',
    },
    {
      question: '还有什么没有验证？',
      answer: unverifiedBits.join('；'),
      source: 'verdict.criticalUnverified / criticalUnrecorded / criticalNotApplicable / realCliTested / cliVerified',
      boundary:
        notTested.length > 0
          ? `未测试清单（${notTested.length} 条，与 skipped 分开呈现）：${notTested.slice(0, 3).join('；')}${notTested.length > 3 ? ' …' : ''}`
          : '本次运行没有给出未测试清单。',
    },
  ];

  const warningsExtra: string[] = [];
  if (Object.keys(countersBlock).length === 0) warningsExtra.push('报告里没有请求计数这一块：计数一律显示"未提供"，不显示 0。');
  if (schemaVersion === null) warningsExtra.push('报告没有版本号：无法核对报告字段口径。');
  if (asString(report.generatedAt) === null) warningsExtra.push('报告没有生成时间。');

  const conclusion = buildConclusion({
    level: verdictLevel,
    levelText,
    incomplete,
    scope: scopeRaw,
    failureLayer: asString(v.failureLayer),
    mock,
    warned: warned ?? 0,
    failureFacts,
    fixes,
    notTested,
    completenessNote,
  });

  return {
    ok: true,
    error: null,
    warnings: [...warnings, ...warningsExtra],
    identity: {
      tool: field(asString(tool.name), 'tool.name'),
      version: field(asString(tool.version), 'tool.version'),
      generatedAt: field(asString(report.generatedAt), 'generatedAt'),
      schemaVersion: field(schemaVersion, 'schemaVersion'),
      mode: field(mode, 'mode'),
      endpointDisplay: field(asString(endpoint.display), 'endpoint.display'),
      endpointClass: field(asString(endpoint.class), 'endpoint.class'),
    },
    sourceLabel,
    mock,
    questions,
    verdict: {
      level: field(verdictLevel, 'verdict.level'),
      levelLabel: mock ? `${levelText}（模拟）` : levelText,
      scope: field(scopeRaw, 'verdict.scope'),
      incomplete: field(incomplete, 'verdict.incomplete'),
      completenessNote: field(completenessNote, 'verdict.completenessNote'),
      realCliTested: field(realCliTested, 'verdict.realCliTested'),
      cliVerified: field(cliVerified, 'verdict.cliVerified'),
      cliLevel: field(cliLevel, 'verdict.cliLevel'),
    },
    /** §2 of the segment order: the three-class conclusion, above every other panel. */
    conclusion,
    ceilings,
    counts: {
      passed,
      warned,
      failed,
      skipped,
      skippedNotApplicable: rows.length > 0 ? skippedNotApplicable : null,
      skippedUnverified: rows.length > 0 ? skippedUnverified : null,
      totalRows: rows.length > 0 ? rows.length : null,
      distinctIds,
      duplicateIdRows: field(asNumber(v.duplicateIdRows), 'verdict.duplicateIdRows'),
      note:
        rows.length === 0
          ? '报告没有断言行：四类计数一律显示"未提供"。'
          : `按断言行自身的 status 计数（pass/warn/fail/skip）；同一 id 的多行分别计数，去重后共 ${distinctIds} 条检查项。`,
    },
    notTested: { items: notTested, source: 'scope.notTested' },
    unverified: {
      criticalUnverified: field(criticalUnverified, 'verdict.criticalUnverified'),
      criticalUnrecorded: field(criticalUnrecorded, 'verdict.criticalUnrecorded'),
      unrecordedIds,
      notApplicable: field(criticalNotApplicable, 'verdict.criticalNotApplicable'),
      rows: unverifiedRows,
      summary: unverifiedBits.join('；'),
    },
    failures,
    scenarios,
    fixes,
    counters: {
      requests: field(asNumber(countersBlock.requests), 'counters.requests'),
      maxRequests: field(asNumber(countersBlock.maxRequests), 'counters.maxRequests'),
      timeouts: field(asNumber(countersBlock.timeouts), 'counters.timeouts'),
      skippedScenarios: field(asNumber(countersBlock.skippedScenarios), 'counters.skippedScenarios'),
    },
  };
}

interface ConclusionInput {
  level: string | null;
  levelText: string;
  incomplete: boolean | null;
  scope: string | null;
  failureLayer: string | null;
  mock: boolean;
  warned: number;
  failureFacts: FailureFact[];
  fixes: D03View['fixes'];
  notTested: string[];
  completenessNote: string | null;
}

/**
 * Status codes that say something about the account or the gateway rather than about the
 * dialect. Everything else — including a 200-shaped response that does not parse — lands in
 * the protocol list, because that is the only claim the row's own evidence supports.
 */
const OPERATIONAL_BY_STATUS: Record<string, string> = {
  '401': '端点拒绝了这份凭据',
  '402': '端点报告余额不足',
  '403': '端点报告没有额度或权限',
  '404': '端点没有这个模型或路径',
  '429': '端点限流',
};

export function operationalReason(status: string): string | null {
  const named = OPERATIONAL_BY_STATUS[status];
  if (named !== undefined) return named;
  const code = Number(status);
  if (Number.isFinite(code) && code >= 500) return '端点或它的上游故障';
  return null;
}

/**
 * P0-6: what to do about an operational cause, as the next step when there is no protocol cause
 * to fix at all. These deliberately never name the address: a 402 or a 503 is an account or
 * upstream state, and rewriting a base path cannot change either.
 */
export function operationalNext(status: string): string | null {
  const named: Record<string, string> = {
    '401': '确认这份 Key 有效、没有过期或被撤销，然后重跑一次；地址不用改。',
    '402': '先充值或换一个有余额的账号，再重跑一次；地址不用改。',
    '403': '确认账号有额度与权限，再重跑一次；地址不用改。',
    '404': '先换模型并查一次 /v1/models，再决定地址要不要改。',
    '429': '等限流窗口过去或减少请求量，再重跑一次；地址不用改。',
  };
  const hit = named[status];
  if (hit !== undefined) return hit;
  const code = Number(status);
  if (Number.isFinite(code) && code >= 500) return '端点或它的上游正在故障，稍后重跑一次；地址不用改。';
  return null;
}

/** The three-class conclusion, derived only from fields the report actually carries. */
function buildConclusion(input: ConclusionInput): D03Conclusion {
  const rank = ladderIndex(input.level);
  const scopeUnfinished = input.scope !== null && input.scope !== 'complete';
  const unfinished = input.incomplete === true || scopeUnfinished;

  const operational: string[] = [];
  const protocol: string[] = [];
  const connectionRun = input.failureLayer === 'connection';
  let firstOperationalStatus: string | null = null;
  let firstOperationalReason: string | null = null;
  for (const fact of input.failureFacts) {
    if (connectionRun || fact.layer === 'connection') {
      operational.push('连接层：请求没有到达端点，这一行不是协议兼容性结论。');
      continue;
    }
    const reason = fact.httpStatus === null ? null : operationalReason(fact.httpStatus);
    if (reason !== null) {
      firstOperationalStatus ??= fact.httpStatus;
      firstOperationalReason ??= reason;
      const advice =
        fact.httpStatus === '404'
          ? '先换模型并查一次 /v1/models，再考虑地址'
          : '这是端点或账号的状态，不是协议不兼容';
      operational.push(`${fact.httpStatus} ${reason}：${advice}。`);
      continue;
    }
    protocol.push(
      `协议层：${
        fact.httpStatus === null ? '端点没有给出可用的 HTTP 状态' : `HTTP ${fact.httpStatus}`
      }，响应不符合 Responses 协议的形状。`,
    );
  }

  /*
   * R12-3 (second visual-gate round): the ways a run ends without a usable verdict are different
   * stories, so each gets its own class. Operational first — when the endpoint or the account
   * refused (a 402 balance, a 403 quota, a 5xx upstream), the report is about their side, and
   * reading it as 「没测出来」 sent the operator to re-run something that could only fail the same
   * way. Protocol second: failures whose evidence says the response is not the dialect are a
   * verdict, not a gap. Only then 「not measured」, which now means one thing: the run stopped
   * early with nothing recorded against it.
   */
  const reachable = rank !== null && rank >= 1 && !unfinished;
  /*
   * R12-3 (freeze §二): 「真未测完」 means exactly one thing — the run stopped early and nothing
   * decisive was recorded against it. A critical failure is a verdict even when the run is
   * partial: the archived tool-call sample (NOT-READY, one critical failure, incomplete=true)
   * was read as 「没测完」, which hides that the endpoint already failed a required check. So
   * `rank === 0` (a critical failure, or a level below the usable gate) reaches `unusable`
   * before the `unfinished` fallback does; only `rank >= 1 && unfinished` stays not-measured.
   */
  const kind: D03ConclusionKind = reachable
    ? 'usable'
    : firstOperationalStatus !== null
      ? 'operational'
      : protocol.length > 0 || rank === 0
        ? 'unusable'
        : 'not-measured';
  const operationalCause =
    firstOperationalStatus !== null && firstOperationalReason !== null
      ? `${firstOperationalStatus} ${firstOperationalReason}`
      : null;

  const modelRow = input.failureFacts.find((fact) => fact.httpStatus === '404');
  let next: string;
  if (kind === 'usable') {
    next = input.mock
      ? '下一步：这只是一次演示运行；接入真实端点才能得到真实判定。'
      : '下一步：用这个端点跑一次真实 Codex CLI 会话，才有可能到 CODEX-SMOKE-TESTED 及以上。';
  } else if (kind === 'unusable') {
    const firstFix = input.fixes[0];
    /*
     * P0-6 (visual-gate round): an operational cause leads, even when the report also carries
     * protocol failures. The review caught a 402 report whose next step was routing advice
     * ("check /v1/models, maybe change the base path") — rewriting an address cannot refill a
     * balance, so the account step comes first and the protocol defect is named after it as a
     * separate thing to fix. This reorders advice only; the verdict and the failure set are
     * untouched.
     */
    const operationalAdvice = firstOperationalStatus === null ? null : operationalNext(firstOperationalStatus);
    if (operationalAdvice !== null) {
      next =
        protocol.length > 0
          ? `下一步：${operationalAdvice}另外，协议层还有失败行要单独修，明细见下面「失败与注意事项」。`
          : `下一步：${operationalAdvice}`;
    } else if (modelRow !== undefined) next = '下一步：先换模型，并查一次 /v1/models 再决定地址要不要改。';
    else if (firstFix === undefined) next = '下一步：报告没有给出处置条目；按上面第一条失败的证据自查。';
    else next = `下一步：${firstFix.action}`;
  } else if (kind === 'operational') {
    /*
     * R10-2 (second visual-gate round): an operational failure leads with the account step. The
     * report's own fix entry for such a row is routing advice («the /v1/responses route is not
     * mounted…»), which is the wrong instruction for a 402 — refilling a balance is not a base-path
     * edit — so this line and the failure card both use the operational step instead. Nothing about
     * the verdict or the failure set changes; only which sentence leads.
     */
    const advice = firstOperationalStatus === null ? null : operationalNext(firstOperationalStatus);
    const lead = advice ?? '先确认端点与账号的状态（余额、额度、限流），再重跑一次；地址不用改。';
    next = `下一步：${lead}`;
    if (protocol.length > 0) next += '另外，协议层还有失败行要单独修，明细见下面「失败与注意事项」。';
    if (unfinished) next += '（这次没跑完：先把这次没测完的部分跑完。）';
  } else {
    /*
     * The genuine 「stopped early」 case, and the only story this branch tells now: the run is
     * incomplete and nothing was recorded against it. An operational refusal has its own class
     * above, so this branch no longer has to lead with account advice; the level stays a lower
     * bound and the sentence says exactly that.
     */
    next = '下一步：先把这次没测完的部分跑完，再下结论。';
  }

  let why: string;
  if (kind === 'operational') {
    why = `等级是 ${input.levelText}：这次没跑出判定，原因在端点或账号侧（${
      operationalCause ?? '报告记录的失败状态'
    }），不是协议不兼容。`;
  } else if (kind === 'not-measured') {
    why =
      rank === null
        ? '报告没有给出判定等级：这次运行没有得出判定。'
        : `这次运行没跑完（${input.completenessNote ?? '报告没有给出完整性说明'}），等级 ${
            input.levelText
          } 只覆盖已经跑到的那部分。`;
  } else if (kind === 'usable') {
    why = `协议方言在这次运行里保持一致：等级 ${input.levelText} 已达到可用门槛（等级只看报告自带的结论，本页不重算）。`;
  } else {
    why = `等级是 ${input.levelText}：依据全部来自报告自己记录的失败行，不是本页的推测。`;
  }

  let headline: string;
  const demoTag = input.mock ? '（模拟）' : '';
  if (kind === 'usable') {
    headline = `能用${demoTag}：等级 ${input.levelText} 已达到可用门槛，而且这次运行是完整的。`;
  } else if (kind === 'operational') {
    headline = `没测出结果${demoTag}：卡在端点或账号侧（${
      operationalCause ?? '报告记录了失败状态'
    }）——先把这一层解决，再谈协议兼容性。`;
  } else if (kind === 'unusable') {
    headline = `不能用${demoTag}：等级是 ${input.levelText}，下面是报告记录的原因。`;
  } else {
    headline =
      rank === null
        ? `没测出来${demoTag}：报告里没有判定。`
        : `没测完${demoTag}：等级 ${input.levelText} 只是已经跑到的那部分。`;
  }

  // The warning line is for the two states that still invite a caveat: a usable run with warnings
  // above it, and a run that stopped early. A protocol failure and an operational refusal already
  // carry their own reason, so a second sentence there would only compete with it.
  const warning =
    (kind === 'usable' || kind === 'not-measured') && input.warned > 0
      ? `顶层结论之外还有 ${input.warned} 条警告级断言没有通过：只看顶层结论不等于全绿，明细见下面「失败与注意事项」里带「注意」的条目。`
      : null;

  let notMeasured: string[] = [];
  if (unfinished) {
    notMeasured =
      input.notTested.length > 0 ? input.notTested : ['报告没有给出未测试清单。'];
  }

  return { kind, headline, why, next, operational, protocol, warning, notMeasured, demo: input.mock };
}

function countStatus(rows: Record<string, unknown>[], status: string): number | null {
  if (rows.length === 0) return null;
  return rows.filter((row) => row.status === status).length;
}

/**
 * Scenario titles come from `scope.tested`, whose entries look like
 * `a — Non-streaming text (10 assertion(s) over 1 request(s))`. Only the human
 * title is kept; the counts stay in the counts block so they are not restated.
 */
function scenarioTitle(id: string, entries: string[]): string {
  const entry = entries.find((item) => item.trim().startsWith(id));
  if (entry === undefined) return `${id} 场景（scope.tested 未提供标题）`;
  const match = entry.match(/^[a-z]\s*[—–-]\s*(.+?)\s*(\(|$)/);
  return match === null ? entry : match[1] ?? entry;
}

/** Parse-then-render entry point: a broken file is a state the page must show. */
export function buildD03View(raw: string): D03View {
  const broken = (
    kind: 'empty' | 'unreadable-json' | 'not-a-report',
    message: string,
    detail: string | null,
  ): D03View => ({
    ...buildD03ViewFromReport({}),
    ok: false,
    error: { kind, message, detail },
    warnings: [],
  });

  if (raw.trim() === '') return broken('empty', '文件是空的：没有可以展示的报告内容。', null);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return broken(
      'unreadable-json',
      '这个文件不是合法 JSON，无法作为报告读取。',
      String(error instanceof Error ? error.message : error),
    );
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return broken('not-a-report', '这是一个 JSON 值，但不是报告对象。', null);
  }
  const report = asRecord(parsed);
  if (!('verdict' in report) && !('assertions' in report)) {
    return broken(
      'not-a-report',
      '这份 JSON 里既没有 verdict 也没有 assertions，看起来不是 codex-compat 报告。',
      `顶层字段：${Object.keys(report).join('、') || '（无）'}`,
    );
  }
  return buildD03ViewFromReport(parsed);
}
