/**
 * Permanent regressions for the 0.3 work order §3 matrix (U-01..U-26) and the
 * Astra P0 items the v5 surface owns.
 *
 * Each test names the matrix row it guards. The visual rows (U-17/U-18/U-21)
 * are measured in a real browser by `check:gui-acceptance`; here they are
 * pinned statically (media queries, 44px targets, contrast tokens) so a CSS
 * regression fails the unit suite before the browser run is even reached.
 * U-25 runs against the local server in `gui-run.test.ts`; this file pins the
 * parts of the flow that are renderer-owned.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_BLOCK_STATUSES,
  OPERATIONAL_STATUSES,
  buildV5Result,
  endpointHostOf,
  redactSecrets,
  resolveV5VerdictKind,
} from '../src/gui/v5/result.js';
import {
  renderV5DetectPage,
  renderV5EmptyPage,
  renderV5ResultPage,
  renderV5RunPage,
  type V5DetectOptions,
} from '../src/gui/v5/render.js';
import { V5_STRINGS } from '../src/gui/v5/strings.js';

const CSS = readFileSync('src/gui/shared/v5.css', 'utf8');
const RENDER_SOURCE = readFileSync('src/gui/v5/render.ts', 'utf8');
const RESULT_SOURCE = readFileSync('src/gui/v5/result.ts', 'utf8');
const GUI_RUN_SOURCE = readFileSync('scripts/gui-run.mjs', 'utf8');
const PASS_REPORT = loadReport('examples/verdicts/pass/report.json');
const FAIL_REPORT = loadReport('examples/verdicts/fail-no-tools/report.json');

interface AssertionLike {
  id: string;
  scenario: string;
  name: string;
  level: string;
  status: string;
  expected?: string;
  actual?: string;
  evidence?: string;
  httpStatus?: number;
  skipKind?: string;
}

interface ScenarioLike {
  id: string;
  title?: string;
  status: string;
  requests?: number;
}

interface ReportLike {
  verdict: {
    level?: string;
    incomplete?: boolean;
    source?: string;
    failureLayer?: string;
    criticalFailures?: string[];
    warnings?: number;
    [key: string]: unknown;
  };
  assertions: AssertionLike[];
  scenarios: ScenarioLike[];
  scope?: { tested?: string[]; notTested?: string[] };
  counters?: Record<string, number>;
  model?: string;
  generatedAt?: string;
  [key: string]: unknown;
}

function loadReport(path: string): ReportLike {
  return JSON.parse(readFileSync(path, 'utf8')) as ReportLike;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** A protocol-passing report that claims to come from a live endpoint. */
function livePass(): ReportLike {
  const report = clone(PASS_REPORT);
  report.verdict.source = 'live';
  report.verdict.level = 'RESPONSES-COMPATIBLE';
  report.verdict.incomplete = false;
  return report;
}

function assertionOf(report: ReportLike, id: string): AssertionLike {
  const found = report.assertions.find((a) => a.id === id);
  if (found === undefined) throw new Error(`fixture has no assertion ${id}`);
  return found;
}

function setScenario(report: ReportLike, id: string, status: string): void {
  const scenario = report.scenarios.find((s) => s.id === id);
  if (scenario === undefined) throw new Error(`fixture has no scenario ${id}`);
  scenario.status = status;
}

/** Visible text outside the evidence/report/advanced folds and outside scripts. */
function mainAreaText(html: string): string {
  const noStyle = html.replace(/<style[\s\S]*?<\/style>/g, ' ');
  const noScript = noStyle.replace(/<script[\s\S]*?<\/script>/g, ' ');
  const noDetails = noScript.replace(/<details[\s\S]*?<\/details>/g, ' ');
  return noDetails.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ');
}

function detectOptions(overrides: Partial<V5DetectOptions> = {}): V5DetectOptions {
  return {
    css: CSS,
    runId: 'probe',
    runAction: '/run',
    modelsAction: '/api/models',
    values: {
      mode: '',
      baseUrl: '',
      apiKeyEnv: '',
      model: '',
      modelManual: '',
      mockScenario: 'pass',
      maxRequests: '8',
      timeoutMs: '20000',
      idleTimeoutMs: '20000',
      maxResponseBytes: '',
      minLevel: 'NOT-READY',
      scenarios: [],
      consent: false,
    },
    choices: [
      { id: 'real', label: V5_STRINGS['detect.mode.real'] ?? '', selected: false },
      { id: 'mock', label: V5_STRINGS['detect.mode.mock'] ?? '', selected: false },
    ],
    modelOptions: [],
    modelLookupState: 'not-run',
    modelLookupCount: 0,
    modelLookupReason: '',
    errors: {},
    blockers: [],
    ready: false,
    inFlight: false,
    ...overrides,
  };
}

function requireString(value: string | undefined): string {
  if (value === undefined) throw new Error('missing string key');
  return value;
}

describe('U-01 a protocol pass never reads as a verified real Codex session', () => {
  const model = buildV5Result({
    report: PASS_REPORT,
    config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' },
  });
  const page = renderV5ResultPage(model, { css: CSS });

  it('picks the protocol-pass kind for a complete mock pass', () => {
    expect(model.verdictKind).toBe('protocol-pass');
    expect(model.headline).toContain('协议检测通过');
  });

  it('keeps the caveat in the main area and never claims a real session passed', () => {
    const main = mainAreaText(page);
    expect(main).toContain('协议检测通过');
    expect(main).toContain('以上只代表协议层能力，不代表真实 Codex 会话已经可用。');
    for (const banned of ['真实 Codex 会话通过', '已验证可用', '代码生成✓', '第二轮会忘记']) {
      expect(main).not.toContain(banned);
    }
  });
});

describe('U-02 an account block stops the chain without calling it a capability failure', () => {
  const report = livePass();
  report.verdict.level = 'NOT-READY';
  report.assertions.push({
    id: 'A-HTTP-STATUS',
    scenario: 'a',
    name: 'HTTP status is 2xx',
    level: 'critical',
    status: 'fail',
    httpStatus: 402,
    actual: 'HTTP 402 Payment Required',
    expected: 'HTTP 2xx',
  });
  setScenario(report, 'a', 'fail');
  const model = buildV5Result({
    report,
    config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' },
  });
  const page = renderV5ResultPage(model, { css: CSS });

  it('classifies the run as account-blocked', () => {
    expect(model.verdictKind).toBe('account-blocked');
    expect((ACCOUNT_BLOCK_STATUSES as readonly number[]).includes(402)).toBe(true);
  });

  it('marks the blocked step and leaves every later step not tested', () => {
    const statusOf = (id: string) => model.steps.find((step) => step.id === id)?.status;
    expect(statusOf('connect')).toBe('blocked');
    for (const id of ['chat', 'stream', 'tools', 'continue']) expect(statusOf(id)).toBe('not-tested');
  });

  it('offers no normal configuration handover', () => {
    expect(model.config.allowed).toBe(false);
    expect(page).not.toContain('id="codex-config-text"');
    expect(page).toContain('不提供正常接入配置');
  });
});

describe('U-03 limited or incomplete runs never hand over a config', () => {
  const report = clone(PASS_REPORT);
  report.verdict.level = 'RESPONSES-COMPATIBLE';
  report.verdict.incomplete = true;
  const model = buildV5Result({
    report,
    config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' },
  });
  const page = renderV5ResultPage(model, { css: CSS });

  it('classifies an incomplete pass as limited', () => {
    expect(model.verdictKind).toBe('limited');
    expect(model.headline).toContain('结论有限');
  });

  it('withholds the config and gives one next step', () => {
    expect(model.config.allowed).toBe(false);
    expect(page).not.toContain('id="codex-config-text"');
    const nextSteps = page.match(/id="nextStep"/g) ?? [];
    expect(nextSteps).toHaveLength(1);
    expect(model.nextStep.length).toBeGreaterThan(0);
  });
});

describe('U-04 a failed critical tool round trip is never a protocol pass', () => {
  const model = buildV5Result({ report: FAIL_REPORT, config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' } });
  const page = renderV5ResultPage(model, { css: CSS });

  it('keeps the existing NOT-READY judgement', () => {
    expect(model.verdictKind).toBe('protocol-fail');
    expect(model.headline).toBe('协议检测未通过');
    expect(model.criticalFailures).toContain('C-FUNCTION-CALL-ITEM');
  });

  it('shows the failure in the main area and offers no config', () => {
    const main = mainAreaText(page);
    expect(main).toContain('协议检测未通过');
    expect(main).not.toContain('协议检测通过');
    expect(model.config.allowed).toBe(false);
    expect(page).not.toContain('id="codex-config-text"');
  });
});

describe('U-05 continuation warnings and critical failures stay separate', () => {
  const report = livePass();
  assertionOf(report, 'C-FUNCTION-CALL-ITEM').status = 'fail';
  assertionOf(report, 'B-DONE-SENTINEL').status = 'fail';
  report.verdict.level = 'NOT-READY';
  const model = buildV5Result({ report, config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' } });
  const page = renderV5ResultPage(model, { css: CSS });

  it('keeps a critical problem and a warning as two separate problems', () => {
    const kinds = model.problems.map((p) => p.kind);
    expect(kinds).toContain('critical');
    expect(kinds).toContain('warning');
    expect(model.verdictKind).toBe('protocol-fail');
  });

  it('renders both headings instead of one merged sentence', () => {
    expect(page).toContain('关键问题');
    expect(page).toContain('警告');
    expect(page).toContain('class="problem critical"');
    expect(page).toContain('class="problem warning"');
  });
});

describe('U-06 changing address, model or key after a run expires the old result', () => {
  const model = buildV5Result({
    report: clone(PASS_REPORT),
    expired: true,
    config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' },
  });
  const page = renderV5ResultPage(model, { css: CSS });

  it('marks the model expired and blocks the old config', () => {
    expect(model.state).toBe('expired');
    expect(model.expired).toBe(true);
    expect(model.config.allowed).toBe(false);
    expect(page).not.toContain('id="codex-config-text"');
    expect(page).toContain('id="expiredBanner"');
  });

  it('disables the copy buttons once the expiry flag is read', () => {
    expect(page).toContain("var expired = false;");
    expect(page).toContain("sessionStorage.getItem('cc_v5_expired') === '1'");
    expect(page).toContain('staleButtons[s].disabled = true;');
    expect(page).toContain('检测结果已过期，不可复制');
  });

  it('invalidates the old list and marks the old result on the detect page', () => {
    const detect = renderV5DetectPage(detectOptions());
    expect(detect).toContain("function markExpired(snapshot)");
    expect(detect).toContain("sessionStorage.setItem(expiredKey, '1')");
    expect(detect).toContain('function clearList()');
    expect(detect).toContain('if (snapshotDiffers(readSnapshot(), false)) markExpired(readSnapshot());');
    expect(V5_STRINGS['detect.stale']).toContain('过期');
    expect(V5_STRINGS['detect.stale']).toContain('旧配置不可再复制');
  });
});

describe('U-07 switching the service host never inherits the previous key', () => {
  const detect = renderV5DetectPage(detectOptions());

  it('clears the key field when the host changes', () => {
    expect(detect).toContain('function hostOf(value)');
    expect(detect).toContain("if (host !== '' && lastHost !== '' && host !== lastHost) {");
    expect(detect).toContain('key.value = \'\';');
    expect(detect).toContain(V5_STRINGS['detect.hostCleared'] ?? '');
  });

  it('keeps the key out of sessionStorage (only a had-key flag is kept)', () => {
    expect(detect).toContain('hadKey: key.value.trim() !== \'\'');
    expect(detect).not.toMatch(/snapshot[^;]{0,80}apiKey/);
  });
});

describe('U-08 the run page polls real state and never draws fake progress', () => {
  const running = renderV5RunPage({
    css: CSS,
    runId: 'r1',
    state: 'running',
    steps: [{ id: 'connect', label: '连接', status: 'running', note: '等待事件' }],
    pollPath: '/api/run/r1',
    stopPath: '/api/run/r1/stop',
    reportHref: '/report/r1',
  });
  const history = renderV5RunPage({
    css: CSS,
    runId: 'r1',
    state: 'stopped',
    steps: [{ id: 'connect', label: '连接', status: 'stopped', note: '已停止' }],
    pollPath: '/api/run/r1',
    stopPath: '/api/run/r1/stop',
    reportHref: '/report/r1',
    history: true,
    failure: '执行未通过（退出码 1）',
  });

  it('stops starting new requests through the stop route and keeps polling until terminal', () => {
    expect(running).toContain('id="stopButton"');
    expect(running).toContain('fetch("/api/run/r1/stop", { method: \'POST\' })');
    expect(running).toContain('window.setInterval(poll, 800);');
    expect(running).toContain('data.state !== \'running\'');
    expect(running).toContain('停止只保证不再启动后续请求');
  });

  it('has no fabricated percentage progress in the visible page text', () => {
    expect(mainAreaText(running)).not.toMatch(/\d+\s*%/);
  });

  it('shows a stopped history record without polling or progress claims', () => {
    expect(history).toContain('id="historyNote"');
    expect(history).toContain('id="runFailure"');
    expect(history).toContain('失败原因');
    expect(history).toContain('var finished = true;');
    expect(history).toContain('if (finished) return;');
  });
});

describe('U-09/U-10/U-11 model lookup: exactly one request, degradable, snapshot-bound', () => {
  const detect = renderV5DetectPage(detectOptions());

  it('always keeps the model field typeable and offers search after a successful list', () => {
    expect(detect).toContain('id="modelManual"');
    expect(detect).toContain('id="modelSearch"');
    expect(detect).toContain('id="fetchModels"');
    expect(detect).toContain('模型字段始终可以手动填写，不会被列表锁定。');
    expect(detect).toContain('列出了模型 ≠ 密钥能调用 ≠ 能跑 Codex。');
  });

  it('issues exactly one lookup request per click and no retry loop', () => {
    const script = detect.slice(detect.indexOf('<script>'));
    const fetches = script.match(/fetch\(/g) ?? [];
    expect(fetches).toHaveLength(1);
    expect(detect).toContain("body.set('apiKey', key.value.trim());");
    expect(detect).toContain("body.set('consent', confirmBox && confirmBox.checked ? '1' : '');");
    expect(detect).toContain("fetch(");
  });

  it('discards late answers for an older snapshot and drops the list on input change', () => {
    expect(detect).toContain('var generation = 0;');
    expect(detect).toContain('var thisGen = generation + 1;');
    expect(detect).toContain('if (thisGen !== generation) return;');
    expect(detect).toContain('if (asked !== base.value.trim() +');
    expect(detect).toContain('base.addEventListener(\'input\'');
    expect(detect).toContain('key.addEventListener(\'input\'');
    expect(detect).toContain('clearList();');
  });

  it('turns every failure class into a message with a manual fallback', () => {
    for (const state of ['empty', 'failed']) {
      expect(V5_STRINGS['detect.model.lookup' + (state === 'empty' ? 'Empty' : 'Failed')]).toBeDefined();
    }
    expect(V5_STRINGS['detect.model.lookupFailed']).toContain('可以手动填写');
    expect(V5_STRINGS['detect.model.lookupEmpty']).toContain('手动填写');
  });
});

describe('U-12/U-13 report preview-then-copy and clipboard failure honesty', () => {
  const model = buildV5Result({
    report: FAIL_REPORT,
    config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' },
  });
  const page = renderV5ResultPage(model, { css: CSS });
  const script = page.slice(page.indexOf('<script'));

  it('renders both report languages with the required fields', () => {
    expect(page).toContain('id="reportZhText"');
    expect(page).toContain('id="reportEnText"');
    for (const field of ['工具版本', '检测时间', '端点主机', '模型', '结论', '证据范围', '未验证项', '失败阶段与状态码', '断言摘要']) {
      expect(model.diagnostic.zh).toContain(field);
    }
    for (const field of ['Tool version', 'Checked at', 'Endpoint host', 'Model', 'Conclusion', 'Evidence scope', 'Not tested', 'Failure stage and status', 'Assertion summary']) {
      expect(model.diagnostic.en).toContain(field);
    }
    expect(model.diagnostic.zh).toContain(model.diagnostic.zh.split('\n')[0] ?? '');
    expect(model.diagnostic.zh.startsWith('codex-compat 诊断报告（已脱敏）')).toBe(true);
    expect(model.diagnostic.en.startsWith('codex-compat diagnostic report (redacted)')).toBe(true);
  });

  it('requires a first click to open the preview and only a confirmed second click copies', () => {
    expect(page).toContain('data-confirm="1"');
    expect(page).toContain('data-armed="0"');
    expect(page).toContain('预览并复制');
    expect(page).toContain('Preview and copy');
    const start = script.indexOf("if (button.getAttribute('data-confirm') === '1'");
    const branch = script.slice(start, script.indexOf('var target = document.getElementById', start));
    expect(branch).toContain('return;');
    expect(branch).not.toContain('copyText(');
  });

  it('shows failure text and never the success text when the clipboard write fails', () => {
    const okStart = script.indexOf('if (ok) {');
    const elseStart = script.indexOf('} else {', okStart);
    const okBranch = script.slice(okStart, elseStart);
    const failBranch = script.slice(elseStart, elseStart + 260);
    expect(okBranch).toContain('data-copied');
    expect(failBranch).toContain('data-failed');
    expect(failBranch).not.toContain('data-copied');
    expect(V5_STRINGS['result.report.copyFailed']).toContain('复制失败');
  });
});

describe('U-14 no secret or credentialed URL reaches the report or the page', () => {
  const report = livePass();
  const leaky = assertionOf(report, 'A-HTTP-STATUS');
  leaky.status = 'fail';
  leaky.level = 'critical';
  leaky.httpStatus = 401;
  leaky.actual = 'HTTP 401 with Bearer sk-live-SECRET123456 and https://user:pass@gw.example/v1?key=sk-other-SECRET789';
  report.endpoint = { display: 'https://user:pass@gw.example/v1?api_key=sk-other-SECRET789' };
  const model = buildV5Result({
    report,
    config: { baseUrl: 'https://user:pass@gw.example/v1?api_key=sk-other-SECRET789', model: 'gpt-5-codex' },
  });
  const page = renderV5ResultPage(model, { css: CSS });

  it('reduces the endpoint to a host-level label', () => {
    expect(model.endpointHost).toBe('gw.example');
    expect(endpointHostOf('https://user:pass@gw.example/v1?api_key=sk-other-SECRET789')).toBe('gw.example');
    expect(endpointHostOf('not a url')).toBeNull();
  });

  it('scrubs credential shapes from the diagnostic and the rendered page', () => {
    for (const text of [model.diagnostic.zh, model.diagnostic.en, page]) {
      expect(text).not.toContain('sk-live-SECRET123456');
      expect(text).not.toContain('sk-other-SECRET789');
      expect(text).not.toContain('user:pass@gw.example');
    }
    expect(redactSecrets('key sk-abcdef123456')).toBe('key [已脱敏密钥]');
    expect(redactSecrets('Authorization: Bearer abc.def.ghi')).toBe('Authorization: Bearer [已脱敏]');
    expect(redactSecrets('https://gw.example/v1?api_key=secret123')).toBe('https://gw.example/v1?api_key=[已脱敏]');
  });
});

describe('U-15/U-16 one result model feeds four places; unverified abilities stay unverified', () => {
  const liveModel = buildV5Result({
    report: livePass(),
    config: { baseUrl: 'https://gateway.example/v1', model: 'gpt-5-codex' },
  });
  const page = renderV5ResultPage(liveModel, { css: CSS });

  it('shows the same conclusion in the hero and the conclusion panel and in the diagnostic', () => {
    const occurrences = page.split(liveModel.headline).length - 1;
    expect(occurrences).toBeGreaterThanOrEqual(2);
    expect(page).toContain(`data-kind="${liveModel.verdictKind}"`);
    expect(page).toContain(liveModel.nextStep);
    expect(liveModel.diagnostic.zh).toContain(liveModel.headline);
    expect(liveModel.diagnostic.en).toContain(liveModel.headlineEn);
    expect(liveModel.diagnostic.en).not.toMatch(/[\u4e00-\u9fff]/);
    expect(liveModel.diagnostic.en).not.toContain(liveModel.headline);
  });

  it('shows the live config exactly when the model allows it', () => {
    expect(liveModel.config.allowed).toBe(true);
    expect(liveModel.config.snippet ?? '').toContain('gateway.example');
    expect(liveModel.config.snippet ?? '').toContain('gpt-5-codex');
    expect(page).toContain('id="codex-config-text"');
    expect(page).toContain('gateway.example');
  });

  it('never paints code editing or a real Codex session as passed', () => {
    for (const line of liveModel.can) {
      expect(line).not.toContain('代码编辑');
      expect(line).not.toContain('Codex 会话');
    }
    expect(liveModel.usage.join(' ')).toContain('没有运行它们');
    expect(page).toContain('协议层能力');
    expect(page).toContain('未验证项');
    expect(page).not.toContain('✓');
  });

  it('lists operational statuses separately from account blocks', () => {
    expect((OPERATIONAL_STATUSES as readonly number[]).includes(503)).toBe(true);
    const kind = resolveV5VerdictKind({
      level: 'NOT-READY',
      incomplete: false,
      criticalFailed: 1,
      worstStatus: 503,
      failureLayer: 'protocol',
    });
    expect(kind).toBe('operational');
  });
});

describe('U-17/U-18/U-21 layout, touch targets and contrast tokens', () => {
  it('keeps 44px touch targets and a bounded layout for narrow and wide viewports', () => {
    expect(CSS).toContain('min-height: 44px');
    expect(CSS).toContain('@media (min-width: 720px)');
    expect(CSS).toContain('max-width: 980px');
    expect(CSS).toContain('overflow-wrap: anywhere');
  });

  it('meets 4.5:1 for the palette pairs the probe measures', () => {
    const ratio = (fg: string, bg: string): number => {
      const luminance = (hex: string): number => {
        const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
        const linear = channels.map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
        return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
      };
      const a = luminance(fg);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const pairs: Array<[string, string]> = [
      ['#1d1d1f', '#ffffff'],
      ['#3a3a3f', '#ffffff'],
      ['#5f5f66', '#ffffff'],
      ['#5f5f66', '#f5f5f7'],
      ['#0066cc', '#ffffff'],
      ['#14532d', '#eaf5ee'],
      ['#8a1c14', '#fdeeec'],
      ['#6b4a00', '#fff5e0'],
      ['#ffffff', '#0066cc'],
      ['#1d1d1f', '#f5f5f7'],
    ];
    for (const [fg, bg] of pairs) {
      expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(CSS.toLowerCase()).toContain(fg);
    }
    expect(CSS).toContain('color: var(--v5-ink)');
    expect(CSS).toContain('background: var(--v5-bg)');
  });

  it('pins the work-order motion values', () => {
    expect(CSS).toContain('--v5-page: 180ms');
    expect(CSS).toContain('--v5-result: 260ms');
    expect(CSS).toContain('--v5-step: 160ms');
    expect(CSS).toContain('--v5-fold: 180ms');
    expect(CSS).toContain('--v5-error: 140ms');
    expect(CSS).toContain('--v5-press: 100ms');
    expect(CSS).toContain('animation: v5-spin 900ms linear infinite');
  });
});

describe('U-19/U-20 keyboard flow and reduced motion', () => {
  it('closes the evidence and report folds with Escape and marks the toggle state', () => {
    const page = renderV5ResultPage(buildV5Result({ report: PASS_REPORT }), { css: CSS });
    expect(page).toContain("document.addEventListener('keydown', function (event) {");
    expect(page).toContain("if (event.key !== 'Escape') return;");
    expect(page).toContain('nodes[i].id === \'evidence\' || nodes[i].classList.contains(\'report-block\')');
    expect(page).toContain('toggle.setAttribute(\'aria-expanded\'');
    // The details toggle event is asynchronous; Escape must sync the trigger state itself.
    expect(page).toContain('if (toggle && evidence && !evidence.open) toggle.setAttribute(\'aria-expanded\', \'false\');');
    expect(page).toContain('aria-controls="evidence"');
  });

  it('keeps focus visible and disables every animation under prefers-reduced-motion', () => {
    expect(CSS).toContain(':focus-visible');
    expect(CSS).toContain('@media (prefers-reduced-motion: reduce)');
    const reduced = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('animation-duration: 0.01ms !important');
    expect(reduced).toContain('transition-duration: 0.01ms !important');
    expect(reduced).toContain('.spinner');
    expect(reduced).toContain('display: none !important');
    expect(CSS).toContain('transform: translateY(-150%)');
  });
});

describe('U-22 field errors are bound to their own fields', () => {
  const page = renderV5DetectPage(
    detectOptions({
      values: { ...detectOptions().values, mode: 'real', baseUrl: 'ftp://bad', model: '' },
      errors: {
        baseUrl: V5_STRINGS['detect.error.baseUrl'],
        apiKey: V5_STRINGS['detect.error.apiKey'],
        model: V5_STRINGS['detect.error.model'],
      },
    }),
  );

  it('renders one error node per field instead of one aggregated card', () => {
    expect(page).toContain('id="baseUrlError"');
    expect(page).toContain('id="apiKeyError"');
    expect(page).toContain('id="modelError"');
    expect(page).toContain('aria-describedby="baseUrlError"');
    expect(page).toMatch(/aria-describedby="[^"]*apiKeyError/);
    expect(page).toMatch(/aria-describedby="[^"]*modelError/);
    expect(page).toContain('API 地址需要是 http:// 或 https:// 开头的完整地址。');
    expect(page).toContain('请选择或手动填写模型名。');
  });
});

describe('U-23 empty workspace pages are honest empty states', () => {
  it('shows empty states without invented history', () => {
    const myApi = renderV5EmptyPage('my-api', CSS);
    const messages = renderV5EmptyPage('messages', CSS);
    expect(myApi).toContain('id="myApiEmpty"');
    expect(messages).toContain('id="messagesEmpty"');
    expect(myApi).toContain(requireString(V5_STRINGS['myApi.empty']));
    expect(messages).toContain(requireString(V5_STRINGS['messages.empty']));
    for (const page of [myApi, messages]) {
      expect(page).not.toContain('示例');
      expect(page).not.toContain('2026-');
      expect(page).not.toContain('<li');
    }
  });

  it('the shell navigation reaches all three entries', () => {
    const page = renderV5DetectPage(detectOptions());
    expect(page).toContain('href="/"');
    expect(page).toContain('href="/my-api"');
    expect(page).toContain('href="/messages"');
    expect(page).toContain(requireString(V5_STRINGS['nav.detect']));
    expect(page).toContain(requireString(V5_STRINGS['nav.myApi']));
    expect(page).toContain(requireString(V5_STRINGS['nav.messages']));
  });
});

describe('U-24 step timing and progress come from real events only', () => {
  it('reads durations from assertion evidence and leaves unknown values as a dash', () => {
    expect(RESULT_SOURCE).toContain('function durationFromEvidence');
    expect(RESULT_SOURCE).toContain('durationMs: durations.get(scenario) ?? null');
    const none = buildV5Result({ report: PASS_REPORT });
    const durations = none.steps.map((step) => step.durationMs);
    expect(durations.every((d) => d === null || typeof d === 'number')).toBe(true);
    const page = renderV5ResultPage(none, { css: CSS });
    expect(page).toContain('—');
  });

  it('the run page takes steps from the poll payload, not from a timer', () => {
    expect(RENDER_SOURCE).toContain('var list = data.steps || [];');
    expect(RENDER_SOURCE).toContain('mark(list[i].id, list[i].status, list[i].durationMs, list[i].requests);');
    expect(RENDER_SOURCE).not.toMatch(/setTimeout\([^)]*duration/i);
  });
});

describe('U-25/U-26 mock flow hooks and no internal vocabulary in the main area', () => {
  it('offers the mock path without needing a key or network', () => {
    const detect = renderV5DetectPage(detectOptions());
    expect(detect).toContain('name="mode"');
    expect(detect).toContain('value="mock"');
    expect(detect).toContain('value="real"');
    expect(detect).toContain('id="demoLink"');
    expect(detect).toContain('离线演示：不发任何网络请求');
    expect(V5_STRINGS['detect.mode.mockNote']).toContain('不发任何网络请求');
  });

  it('leaves no verdict/assertion/trace/previous_response_id in the main area', () => {
    const pages = [
      renderV5ResultPage(buildV5Result({ report: PASS_REPORT, config: { baseUrl: 'https://gw.example/v1', model: 'm' } }), { css: CSS }),
      renderV5ResultPage(buildV5Result({ report: FAIL_REPORT, config: { baseUrl: 'https://gw.example/v1', model: 'm' } }), { css: CSS }),
      renderV5DetectPage(detectOptions()),
      renderV5EmptyPage('my-api', CSS),
      renderV5EmptyPage('messages', CSS),
    ];
    for (const page of pages) {
      const main = mainAreaText(page);
      for (const word of ['verdict', 'assertion', 'trace', 'previous_response_id']) {
        expect(main.toLowerCase(), `${word} leaked into ${page.slice(0, 60)}`).not.toContain(word);
      }
    }
  });

  it('keeps the server-side model lookup single-shot and redirect-free', () => {
    expect(GUI_RUN_SOURCE).toContain('redirect: \'error\'');
    expect(GUI_RUN_SOURCE).toContain('const url = trimmed.endsWith(\'/v1\') ? `${trimmed}/models` : `${trimmed}/v1/models`;');
    expect(GUI_RUN_SOURCE).toContain('/api/models');
    expect(GUI_RUN_SOURCE).toContain('renderV5EmptyPage');
  });
});
