#!/usr/bin/env node
/**
 * The local execution side behind the D01 and D02 pages.
 *
 * It binds 127.0.0.1 only, and it is deliberately the only thing that ever runs
 * `codex-compat`: the pages post a form, this process parses it, previews it and
 * spawns the CLI with exactly the argv it previewed.
 *
 * A key can arrive two ways, and neither one puts the value in a command line:
 *  - typed into the page → this process keeps it in memory for that run and hands
 *    it to the child as CODEX_COMPAT_API_KEY in the child's own environment. The
 *    value appears in no argv, no run record, no snapshot and no report.
 *  - named as a variable → the form carries the *name*, and the child resolves the
 *    value from its own environment, exactly as the CLI's --api-key-env does.
 * Either way the value is in memory only while the child lives, and it is dropped
 * when the child exits.
 *
 *   npx tsx scripts/gui-run.mjs [--port 0] [--repo <dir>] [--cli <path>]
 *
 * Prints `GUI_PORT=<n>` once listening so a caller (or a test) can find it.
 */
import { spawn } from 'node:child_process';
import { randomUUID, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildD01View } from '../src/gui/d01-view.js';
import { renderD01Page } from '../src/gui/d01/render.js';
import { buildR01View } from '../src/gui/r01-view.js';
import { renderR01Page } from '../src/gui/r01/render.js';
import { R04Document } from '../src/gui/r04-view.js';
import { renderR04Page } from '../src/gui/r04/render.js';
import { buildR06View } from '../src/gui/r06-view.js';
import { renderR06Page } from '../src/gui/r06/render.js';
import {
  buildR02View,
  buildR03View,
  cancelWorkflow,
  editPreviewWorkflow,
  previewWorkflow,
} from '../src/gui/r02r03-view.js';
import { renderR02Page, renderR03Page } from '../src/gui/r02r03/render.js';
import { buildD04View, configSnapshotFrom, reportFactsFrom, selectedEntry } from '../src/gui/d04-view.js';
import { renderD04Page } from '../src/gui/d04/render.js';
import { endpointTypeLabel, evaluateUrlPolicy } from '../src/security/url-policy.js';
import { Redactor } from '../src/security/redact.js';
import {
  renderV5DetectPage,
  renderV5RunPage,
  renderV5ResultPage,
  renderV5EmptyPage,
} from '../src/gui/v5/render.js';
import { buildV5Result } from '../src/gui/v5/result.js';
import { probeProtocols } from '../src/gui/v5/protocol-probe.js';
import { DEFAULT_MODEL } from '../src/constants.js';
import { t } from '../src/gui/v5/strings.js';
import {
  buildHistoryComparison,
  buildHistoryEntries,
  buildHistoryReport,
  previousEntry,
} from '../src/gui/v5/history.js';
import { renderHistoryReportMarkdown, renderV5HistoryPage } from '../src/gui/v5/render-history.js';
import {
  buildSetupConfig,
  buildSetupEvidence,
  checksAfterInterruption,
  configFromVerifyRecord,
  checksFromVerify,
  checksWhileRunning,
  configIdOfRecord,
  deriveSetupState,
  keyFingerprintOf,
  normalizeBaseUrlInput,
  renderSetupEvidenceMarkdown,
  sameSetupTarget,
  safeDisplayBaseUrl,
  validateSetupInput,
} from '../src/gui/v5/setup.js';
import { renderV5SetupPage, renderVerifyRecordPage } from '../src/gui/v5/render-setup.js';
import { renderV5InitPage } from '../src/gui/v5/render-init.js';
import { applyCodexInit, fingerprintCodexInitPlan, planCodexInit, resolveCodexConfigPath } from '../src/codex-config/init.js';
import { verifyCodexConfig } from '../src/codex-config/verify.js';

/**
 * The variable this process hands a typed-in key through. It is the CLI's own first
 * candidate, so the child resolves it with no flag on the command line — and the argv
 * the page previewed stays exactly the argv that runs.
 */
const GUI_KEY_ENV = 'CODEX_COMPAT_API_KEY';

/**
 * A4: the export execution side is opt-in. When it is not configured the page says so and
 * offers no button, and the endpoint refuses instead of reporting a success that never happened.
 */
function r06ExportRunner() {
  const python = process.env.REC2SOP_PYTHON ?? '';
  const root = process.env.REC2SOP_ROOT ?? '';
  const sample = process.env.REC2SOP_EXPORT_SAMPLE ?? '';
  const configured =
    python !== '' && root !== '' && sample !== '' && existsSync(python) && existsSync(sample) && existsSync(root);
  return {
    configured,
    display: configured
      ? `已配置导出执行端：${python}`
      : '未配置导出执行端：本页不提供导出按钮，也不以页面状态代替真实导出',
    note: configured
      ? `导出在检出 ${root} 上执行，样本 SOP：${sample}；一次提交只跑一次。`
      : '配置 REC2SOP_PYTHON / REC2SOP_ROOT / REC2SOP_EXPORT_SAMPLE 之后，本页才会真的执行一次导出。',
  };
}

/** sha256 of a file, uppercase hex — the export result page prints it verbatim. */
function sha256Of(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase();
}

/** Files and bytes under a directory, for the before/after check on the sample SOP. */
function treeSize(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const target = join(current, entry.name);
      if (entry.isDirectory()) walk(target);
      else {
        files += 1;
        bytes += readFileSync(target).length;
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { files, bytes };
}

const HERE = fileURLToPath(new URL('.', import.meta.url));

/**
 * This file runs from two layouts, and both have to work without a flag:
 *  - a checkout: `scripts/gui-run.mjs`, next to `src/`, `dist/` and `package.json`;
 *  - the published package: `dist/gui/server.js`, next to `assets/` (written by
 *    `npm run build:gui-server`), with no `src/` in the tarball at all.
 * So the package root is the first ancestor that carries a package.json, and the asset
 * directory is used whenever the build wrote one.
 */
function firstAncestorWithManifest(start) {
  for (const candidate of [resolve(start, '..'), resolve(start, '..', '..'), process.cwd()]) {
    if (existsSync(join(candidate, 'package.json'))) return candidate;
  }
  return resolve(start, '..');
}

const REPO = firstAncestorWithManifest(HERE);
/** Writes `dist/gui/assets/**` so the published package has no runtime read of `src/`. */
const ASSETS = existsSync(join(HERE, 'assets')) ? join(HERE, 'assets') : null;
const CSS_DIR = ASSETS === null ? join(REPO, 'src/gui/shared') : join(ASSETS, 'css');
const D03_PAGE_DIR = ASSETS === null ? join(REPO, 'gui/d03') : join(ASSETS, 'd03');
const R06_EVIDENCE_FILE =
  ASSETS === null
    ? join(REPO, 'src/gui/r06/fixtures/export-evidence.json')
    : join(ASSETS, 'r06/fixtures/export-evidence.json');

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 || index + 1 >= process.argv.length ? fallback : process.argv[index + 1];
}

/** 4517 unless asked otherwise; `--port 0` asks the OS for a free one. */
const PORT = Number(argValue('--port', '4517'));
// A6: the run history root is overridable so a test suite can point it at a temporary
// directory and then assert the workspace's own history was never touched.
const REPORT_ROOT = process.env.GUI_REPORT_ROOT ? resolve(process.env.GUI_REPORT_ROOT) : join(REPO, 'gui-reports');

/**
 * R10-3 / §三.3: the main area names a record by where it sits *inside the report root*, never by
 * an absolute path. A record outside that root (a run recorded under a different root) shows its
 * file name only; the absolute path itself stays reachable in the technical fold.
 */
function shownRecordPath(absolutePath) {
  const absolute = String(absolutePath).replace(/\\/g, '/');
  const rel = relative(REPORT_ROOT, String(absolutePath)).replace(/\\/g, '/');
  const inside = rel !== '' && !rel.startsWith('..') && !rel.startsWith('/') && !rel.includes(':');
  return inside ? rel : absolute.slice(absolute.lastIndexOf('/') + 1);
}

/**
 * R10-3 / §三.1 (second visual-gate round): the lifecycle log quotes the argv the child actually
 * runs, and that argv carries the absolute `--out` directory — the run page printed it in the main
 * area. Arguments pointing inside the report root are shown the way the result page shows the
 * report file (relative to the root); anything else is left untouched, because the log is the
 * execution record, not a rewritten story.
 */
function shownArgs(args) {
  return args.map((argument) =>
    typeof argument === 'string' && argument.includes(REPORT_ROOT) ? shownRecordPath(argument) : argument,
  );
}

/** Everything the page needs, read once at startup. */
const CSS = [
  join(CSS_DIR, 'tokens.css'),
  join(CSS_DIR, 'components.css'),
  join(CSS_DIR, 'forms.css'),
  join(CSS_DIR, 'r01.css'),
  join(CSS_DIR, 'r02r03.css'),
  join(CSS_DIR, 'r04.css'),
  join(CSS_DIR, 'd04.css'),
  join(CSS_DIR, 'r06.css'),
  join(CSS_DIR, 'v5.css'),
]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');

/** The CLI entry point to run: the built one when it exists, the source otherwise. */
const CLI = argValue('--cli', existsSync(join(REPO, 'dist/cli.js')) ? join(REPO, 'dist/cli.js') : null);

function cliInvocation(args) {
  return CLI === null
    ? { command: process.execPath, args: ['--import', 'tsx', join(REPO, 'src/cli.ts'), ...args] }
    : { command: process.execPath, args: [CLI, ...args] };
}

const runs = new Map();
/** Parsed forms awaiting a start button press, keyed by the run id in the hidden field. */
const prechecks = new Map();
/**
 * Key values typed into the page, keyed by run id. In memory only, never serialised, never
 * written to a report and deleted as soon as the child process exits — the run record, the
 * command snapshot and every export carry the variable *name*, never the value.
 */
const secrets = new Map();

function now() {
  return new Date().toISOString();
}

function numberOr(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = Number(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function textOr(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * P0-1: the two CLI flags follow from the operator's consent plus the address class, so the page
 * can never hand `--allow-private` to a run whose consent box was never ticked.
 */
function allowFlagsFor(baseUrl, consent) {
  if (consent !== true || baseUrl === null) return { allowPrivate: false, allowRemote: false };
  try {
    const decision = evaluateUrlPolicy(baseUrl, { allowPrivate: true, allowRemote: true });
    return {
      allowPrivate: decision.class === 'private-network',
      allowRemote: decision.class === 'public',
    };
  } catch {
    // An address the policy cannot classify runs nowhere: the page reports the blocker instead.
    return { allowPrivate: false, allowRemote: false };
  }
}

/** One parse of a submitted form, used for both the preview and the run. */
function parseForm(body) {
  const params = new URLSearchParams(body);
  const typedKey = textOr(params.get('apiKey'));
  const namedEnv = textOr(params.get('apiKeyEnv'));
  const consent = params.get('consent') === 'on' || params.get('consent') === '1';
  const baseUrl = textOr(params.get('baseUrl'));
  const flags = allowFlagsFor(baseUrl, consent);
  return {
    runId: textOr(params.get('runId')) ?? randomUUID().slice(0, 8),
    // The demo entry is a form of its own now — it used to live inside the first screen's form,
    // where a mode the operator had not chosen yet could veto the button — so the button's own
    // marker decides the mode instead of a `mode` field nobody sees.
    mode: params.get('demoRun') === '1' ? 'mock' : textOr(params.get('mode')),
    baseUrl,
    model: textOr(params.get('model')),
    modelManual: textOr(params.get('modelManual')),
    // A key typed into the page is handed to the child through this process's own
    // variable, so `apiKeyEnv` is a name in both routes and a value in neither.
    apiKeyEnv: typedKey !== null ? GUI_KEY_ENV : namedEnv,
    apiKeyPresent: null,
    keySource: typedKey !== null ? 'value' : namedEnv !== null ? 'name' : null,
    /** Transient: cleared by `inputFor`, never serialised, dropped when the child exits. */
    keyValue: typedKey,
    scenarios: params.getAll('scenarios').filter((id) => id !== ''),
    mockScenario: textOr(params.get('mockScenario')) ?? 'pass',
    maxRequests: numberOr(params.get('maxRequests')),
    timeoutMs: numberOr(params.get('timeoutMs')),
    idleTimeoutMs: numberOr(params.get('idleTimeoutMs')),
    maxResponseBytes: numberOr(params.get('maxResponseBytes')),
    minLevel: textOr(params.get('minLevel')),
    consent,
    allowPrivate: flags.allowPrivate,
    allowRemote: flags.allowRemote,
  };
}

function runDirFor(runId) {
  return join(REPORT_ROOT, runId);
}

function inputFor(config) {
  const input = {
    ...config,
    // Forward slashes on purpose: the preview must read the same on every platform,
    // and the CLI accepts this form on Windows too.
    outDir: reportPathArg(config.runId),
  };
  // One place, deliberately: from here on nothing downstream — view model, snapshot, report —
  // can carry the typed value even by accident.
  delete input.keyValue;
  return input;
}

function defaults() {
  return {
    runId: randomUUID().slice(0, 8),
    mode: null,
    baseUrl: null,
    model: null,
    apiKeyEnv: null,
    apiKeyPresent: null,
    keySource: null,
    keyValue: null,
    scenarios: [],
    mockScenario: 'pass',
    maxRequests: null,
    timeoutMs: null,
    idleTimeoutMs: null,
    maxResponseBytes: null,
    minLevel: null,
    modelManual: null,
    consent: false,
    allowPrivate: false,
    allowRemote: false,
  };
}

function renderD01(config, options = {}) {
  const view = buildD01View({ ...inputFor(config), modelLookup: options.modelLookup ?? null });
  const page = renderD01Page(view, {
    css: CSS,
    precheckAction: '/',
    runAction: '/run',
    modelsAction: '/api/models',
    runId: config.runId,
    // R10-3: the first screen's header line used to print the execution side's own absolute path,
    // which both leaks a local path into the main area and was (measured at 390px) the widest
    // thing on the page. The session path is still on the page — inside the technical fold.
    serveNote: '本地执行侧 · 本机 CLI',
    servePath: REPO,
    keyProvided: config.keySource === 'value',
    values: {
      mode: config.mode ?? '',
      baseUrl: config.baseUrl ?? '',
      model: config.model ?? '',
      modelManual: config.modelManual ?? '',
      apiKeyEnv: config.apiKeyEnv ?? '',
      scenarios: config.scenarios,
      mockScenario: config.mockScenario ?? 'pass',
      maxRequests: config.maxRequests === null ? '' : String(config.maxRequests),
      timeoutMs: config.timeoutMs === null ? '' : String(config.timeoutMs),
      idleTimeoutMs: config.idleTimeoutMs === null ? '' : String(config.idleTimeoutMs),
      maxResponseBytes: config.maxResponseBytes === null ? '' : String(config.maxResponseBytes),
      minLevel: config.minLevel ?? '',
      consent: config.consent === true,
    },
    runInFlight: options.runInFlight === true,
  });
  return { view, page };
}

/**
 * The v5 (0.3) first page. Readiness, blockers and argv still come from `buildD01View`
 * so the CLI surface, its consent rule and its limits stay in exactly one place; only
 * the presentation is the v5 shell. Field-level errors are shown only after a submit
 * (or when the caller asks), so a fresh page stays quiet.
 */
function renderDetectV5(config, options = {}) {
  const view = buildD01View({ ...inputFor(config), modelLookup: options.modelLookup ?? null });
  const errors = {};
  if (options.showErrors === true) {
    for (const blocker of view.blockers) {
      const key = /key|密钥|令牌|token/i.test(blocker)
        ? 'apiKey'
        : /确认|consent/i.test(blocker)
          ? 'consent'
          : /模型|model/i.test(blocker)
            ? 'model'
            : /地址|端点|base-url|url|策略/i.test(blocker)
              ? 'baseUrl'
              : 'form';
      errors[key] = errors[key] === undefined ? blocker : `${errors[key]}；${blocker}`;
    }
  }
  const page = renderV5DetectPage({
    css: CSS,
    runId: config.runId,
    runAction: '/run',
    modelsAction: '/api/models',
    values: {
      mode: config.mode ?? '',
      baseUrl: config.baseUrl ?? '',
      apiKeyEnv: config.apiKeyEnv ?? '',
      model: config.model ?? '',
      modelManual: config.modelManual ?? '',
      mockScenario: config.mockScenario ?? 'pass',
      maxRequests: config.maxRequests === null ? '' : String(config.maxRequests),
      timeoutMs: config.timeoutMs === null ? '' : String(config.timeoutMs),
      idleTimeoutMs: config.idleTimeoutMs === null ? '' : String(config.idleTimeoutMs),
      maxResponseBytes: config.maxResponseBytes === null ? '' : String(config.maxResponseBytes),
      minLevel: config.minLevel ?? '',
      scenarios: config.scenarios,
      consent: config.consent === true,
    },
    choices: view.choices,
    modelOptions: view.modelOptions,
    modelLookupState: view.modelLookupState,
    modelLookupCount: view.modelOptions.length,
    modelLookupReason: view.modelLookupState === 'failed' ? view.modelLookupNote : '',
    errors,
    blockers: options.showErrors === true ? view.blockers : [],
    ready: view.ready,
    inFlight: options.runInFlight === true,
    setup: setupEntryFor(),
  });
  return { view, page };
}

/** The five visible steps of a run, derived from the same scenario status D02 reads. */
const V5_STEP_MAP = [
  { id: 'connect', label: '连接端点', scenario: 'a' },
  { id: 'chat', label: '文本对话', scenario: 'a' },
  { id: 'stream', label: '流式输出', scenario: 'b' },
  { id: 'tools', label: '工具调用', scenario: 'c' },
  { id: 'continue', label: '多轮续接', scenario: 'd' },
];

function v5StepsForRecord(record) {
  const statuses = record.scenarioStatus ?? {};
  const failedScenarios = Array.isArray(record.reportFailure?.failedScenarios)
    ? record.reportFailure.failedScenarios
    : [];
  return V5_STEP_MAP.map((step) => {
    const raw = statuses[step.scenario];
    let status = 'not-run';
    if (raw === 'running') status = 'running';
    else if (raw === 'done') status = failedScenarios.includes(step.scenario) ? 'fail' : 'pass';
    else if (raw === 'failed' || raw === 'unfinished') status = 'fail';
    return { id: step.id, label: step.label, status, note: '' };
  });
}

/** Record state (pending/stopping included) → the state names the v5 run page knows. */
function v5RunState(record) {
  switch (record.state) {
    case 'pending':
      return 'queued';
    case 'stopping':
      return 'stopping';
    case 'stopped':
      return 'stopped';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    default:
      return 'running';
  }
}

// ---------------------------------------------------------------------------
// 0.7 three-protocol rows: the Responses side comes from the existing detector,
// Chat Completions and Messages from one minimal text probe each. The probe
// lives in src/gui/v5/protocol-probe.ts; this record only ever carries the
// outcome, never the key it was given.
// ---------------------------------------------------------------------------

const V5_PROTOCOL_IDS = ['chat', 'messages'];
const V5_PROTOCOL_PROBE_LABELS = { chat: 'OpenAI Chat Completions', messages: 'Anthropic Messages' };

function normalizeProtocolProbe(raw) {
  const status = ['passed', 'failed', 'running', 'no-result', 'not-run'].includes(raw?.status) ? raw.status : 'not-run';
  return {
    status,
    httpStatus: typeof raw?.httpStatus === 'number' ? raw.httpStatus : null,
    detail: typeof raw?.detail === 'string' ? raw.detail : '',
    responseModel: typeof raw?.responseModel === 'string' ? raw.responseModel : null,
    durationMs: typeof raw?.durationMs === 'number' ? raw.durationMs : null,
  };
}

function protocolsOf(record) {
  return {
    chat: normalizeProtocolProbe(record?.protocols?.chat),
    messages: normalizeProtocolProbe(record?.protocols?.messages),
  };
}

function idleProtocols() {
  return {
    chat: normalizeProtocolProbe(null),
    messages: normalizeProtocolProbe(null),
  };
}

/**
 * A probe waiting longer than its own 20s timeout cannot still be in flight; the slack lets a
 * live run's promise settle on its own before the row is closed as failed.
 */
const PROBE_SETTLE_GRACE_MS = 30_000;

/**
 * 0.7.1 DEF-1: a row that says 检测中 must mean a probe is actually still running. A record read
 * from disk has no process behind it, and a live run that already ended can no longer finish its
 * probes — after the grace window the row is closed as failed, so the page stops waiting and the
 * conclusion names an outcome instead of a permanent 检测中.
 */
function protocolsForView(record, live) {
  const probes = protocolsOf(record);
  const state = v5RunState(record);
  const terminal = state === 'completed' || state === 'failed' || state === 'stopped';
  const endedMs = typeof record?.endedAt === 'string' ? Date.parse(record.endedAt) : NaN;
  const staleLive =
    live !== null &&
    terminal &&
    (!Number.isFinite(endedMs) || Date.now() - endedMs > PROBE_SETTLE_GRACE_MS);
  const out = {};
  for (const id of ['chat', 'messages']) {
    const probe = probes[id];
    if (probe.status !== 'running' || (live === null) || staleLive) {
      out[id] =
        probe.status === 'running' && (live === null || staleLive)
          ? { ...probe, status: 'failed', httpStatus: null, detail: '协议探测没有在运行结束前完成。' }
          : probe;
    } else {
      out[id] = probe;
    }
  }
  return out;
}

function protocolRowsForRun(record, probesArg) {
  const probes = probesArg ?? protocolsOf(record);
  return V5_PROTOCOL_IDS.map((id) => {
    const probe = probes[id];
    const fallback =
      probe.status === 'running'
        ? '正在发出最小文本请求…'
        : record?.mode === 'mock'
          ? '模拟运行不会发出真实请求。'
          : '本次运行没有这项协议探测的记录。';
    return {
      id,
      name: V5_PROTOCOL_PROBE_LABELS[id],
      status: probe.status,
      httpStatus: probe.httpStatus,
      detail: probe.detail === '' ? fallback : probe.detail,
      responseModel: probe.responseModel,
      durationMs: probe.durationMs,
    };
  });
}

function startProtocolProbes(run, keyValue) {
  const cfg = run.config ?? {};
  const resolvedKey =
    typeof keyValue === 'string' && keyValue !== ''
      ? keyValue
      : typeof cfg.apiKeyEnv === 'string' && cfg.apiKeyEnv !== ''
        ? process.env[cfg.apiKeyEnv]
        : undefined;
  // Same model resolution as the detector's own form view (D01): a manually typed model wins
  // over the select, and an empty form falls back to the CLI's default model. The probes must
  // ask the endpoint about the model the run actually used, or a real run with a typed model
  // would silently skip the Chat Completions and Messages probes.
  const resolvedModel =
    typeof cfg.modelManual === 'string' && cfg.modelManual !== ''
      ? cfg.modelManual
      : typeof cfg.model === 'string' && cfg.model !== ''
        ? cfg.model
        : DEFAULT_MODEL;
  if (
    typeof resolvedKey !== 'string' ||
    resolvedKey === '' ||
    typeof cfg.baseUrl !== 'string' ||
    cfg.baseUrl === ''
  ) {
    return;
  }
  const pending = {
    status: 'running',
    httpStatus: null,
    detail: '正在发出最小文本请求…',
    responseModel: null,
    durationMs: null,
  };
  run.protocols = { chat: { ...pending }, messages: { ...pending } };
  probeProtocols({ baseUrl: cfg.baseUrl, apiKey: resolvedKey, model: resolvedModel })
    .then((results) => {
      if (run.stopRequestedAt !== null) return;
      run.protocols = { chat: normalizeProtocolProbe(results.chat), messages: normalizeProtocolProbe(results.messages) };
      persistRun(run);
    })
    .catch(() => {
      if (run.stopRequestedAt !== null) return;
      const failed = {
        status: 'failed',
        httpStatus: null,
        detail: '协议探测没有完成：本地请求出错。',
        responseModel: null,
        durationMs: null,
      };
      run.protocols = { chat: { ...failed }, messages: { ...failed } };
      persistRun(run);
    });
}

/*
 * P0-8: the run record is an export surface, so the address inside it is masked by the same rule
 * the CLI uses on the same address in its report — same rule, same token, so a reader can line the
 * two up. The raw address stays in memory (`run.config`), where the child process needs it and
 * where the D01 form prefills from; only the copy leaving the process is rewritten. A loopback
 * address names nobody and stays readable, exactly as it does in the CLI.
 */

/** The two spellings of an address's host, so a portless mention cannot slip past. */
function hostNamesOf(url) {
  if (typeof url !== 'string' || url.trim() === '') return [];
  try {
    const parsed = new URL(url);
    return [parsed.host, parsed.hostname];
  } catch {
    return [];
  }
}

/** True when the CLI would leave this address readable (a loopback endpoint). */
function isReadableAddress(url) {
  if (typeof url !== 'string' || url.trim() === '') return true;
  try {
    const { class: endpointClass } = evaluateUrlPolicy(url);
    return endpointClass === 'localhost-http' || endpointClass === 'localhost-https';
  } catch {
    return true;
  }
}

function redactorForRun(run) {
  const redactor = new Redactor();
  if (typeof run.secretLiteral === 'string') redactor.addLiteral(run.secretLiteral);
  const baseUrl = run.config?.baseUrl ?? null;
  // Never shorter than the 3 chars `addHost` accepts, so a tiny local name is not replaced by luck.
  if (baseUrl !== null && baseUrl.length >= 3 && !isReadableAddress(baseUrl)) {
    for (const name of hostNamesOf(baseUrl)) redactor.addHost(name);
  }
  return redactor;
}

function maskedConfigFor(run, redactor) {
  const config = run.config ?? null;
  if (config === null) return null;
  const baseUrl = config.baseUrl ?? null;
  return { ...config, baseUrl: typeof baseUrl === 'string' ? redactor.text(baseUrl) : baseUrl };
}

function snapshotOf(run) {
  const redactor = redactorForRun(run);
  return {
    runId: run.id,
    state: run.state,
    mode: run.mode === 'real' ? 'real' : 'mock',
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    selection: run.selection,
    scenarioStatus: run.scenarioStatus,
    counts: run.counts,
    // The lifecycle log carries the argv, which carries the address: same rewrite as the report.
    notes: run.notes.slice(-40).map((entry) => ({ ...entry, text: redactor.text(entry.text) })),
    reportPath: run.reportPath,
    stopRequestedAt: run.stopRequestedAt,
    resumedFrom: null,
    cliExitCode: run.cliExitCode,
    lastError: run.lastError === null ? null : redactor.text(run.lastError),
    stderrTail: run.stderrTail === null ? null : redactor.text(run.stderrTail),
    protocols: protocolsOf(run),
    config: maskedConfigFor(run, redactor),
  };
}

/**
 * A run has to outlive the page that started it: leaving, reloading, or opening the list
 * from another window must find the same record. Every transition writes the snapshot
 * into the run's report directory, and `/runs` reads those files back — the page never
 * invents a state that was not persisted.
 */
const RUN_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Write text so a concurrent reader never observes a half-written file: a sibling temp file is
 * written first and then renamed over the target. renameSync replaces the destination atomically
 * on this platform (MoveFileEx with MOVEFILE_REPLACE_EXISTING on Windows), so readers see either
 * the old or the new document — never a truncated one. The page polls `/api/setup` every 800 ms,
 * tests wait on `run.json`, and a concurrent verification reads the scratch TOML another attempt
 * just wrote.
 */
function writeTextAtomic(file, text) {
  const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(temp, text, 'utf8');
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temp file was never created; nothing to clean up.
    }
    throw error;
  }
}

function writeJsonAtomic(file, value) {
  writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

function persistRun(run) {
  try {
    const dir = runDirFor(run.id);
    mkdirSync(dir, { recursive: true });
    writeJsonAtomic(join(dir, 'run.json'), snapshotOf(run));
  } catch (error) {
    if (run.persistFailureNoted !== true) {
      run.persistFailureNoted = true;
      note(run, `运行状态未能写入磁盘（执行不受影响）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** The on-disk record of a run, as the history list and the reconnect path read it. */
function readRunRecord(runId) {
  const file = join(runDirFor(runId), 'run.json');
  if (!existsSync(file)) return null;
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof record?.runId !== 'string') return null;
    return {
      ...record,
      notes: [
        ...(Array.isArray(record.notes) ? record.notes : []),
        { at: now(), text: '本页显示的是磁盘上的运行记录（离开页面后重连或服务器重启）：不会再启动任何进程。' },
      ],
      live: false,
    };
  } catch {
    return null;
  }
}

/**
 * Every run record on disk, newest first. A file that cannot be parsed is counted rather
 * than skipped silently: the list page has to be able to say that something is wrong.
 */
function listRuns() {
  const list = [];
  let unreadable = 0;
  if (!existsSync(REPORT_ROOT)) return { runs: list, unreadable };
  for (const name of readdirSync(REPORT_ROOT)) {
    const file = join(REPORT_ROOT, name, 'run.json');
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof parsed?.runId === 'string') list.push(parsed);
      else unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  list.sort((left, right) => String(right.startedAt ?? '').localeCompare(String(left.startedAt ?? '')));
  return { runs: list, unreadable };
}

function runIsStale(run) {
  const started = typeof run.startedAt === 'string' ? Date.parse(run.startedAt) : Number.NaN;
  if (Number.isNaN(started)) return false;
  return Date.now() - started > RUN_STALE_AFTER_MS;
}

const D04_REPORT_FILE = 'codex-compat-report.json';

/** The configuration as D01 parsed it, in the shape D04 displays and the record stores. */
function d01ConfigSnapshot(config) {
  return {
    mode: config.mode === 'real' ? 'real' : 'mock',
    baseUrl: config.baseUrl ?? null,
    model: config.model ?? null,
    apiKeyEnv: config.apiKeyEnv ?? null,
    // Where the key came from and whether there was one — never the value. A record that
    // could reconstruct a credential would be a credential store with no key on it.
    keySource: config.keySource === 'value' || config.keySource === 'name' ? config.keySource : 'none',
    keyProvided: config.keySource === 'value',
    scenarios: Array.isArray(config.scenarios) ? config.scenarios : [],
    mockScenario: config.mockScenario ?? null,
    limits: {
      maxRequests: config.maxRequests ?? null,
      timeoutMs: config.timeoutMs ?? null,
      idleTimeoutMs: config.idleTimeoutMs ?? null,
      maxResponseBytes: config.maxResponseBytes ?? null,
    },
    minLevel: config.minLevel ?? null,
    // P0-1/P0-2: the record says whether the operator confirmed, and which model field the run
    // actually used, so a later reader can tell a typed model from a picked one.
    modelManual: config.modelManual ?? null,
    consent: config.consent === true,
    allowPrivate: config.allowPrivate === true,
    allowRemote: config.allowRemote === true,
  };
}

function readReportFactsFile(file) {
  try {
    return reportFactsFrom(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

/**
 * The D04 history. Two sources, both local: run records, and report directories whose
 * record is gone — a report can outlive the record written beside it, and hiding it would
 * let the page claim a report does not exist.
 */
function d04HistoryEntries() {
  const { runs: records, unreadable } = listRuns();
  const entries = [];
  for (const record of records) {
    const file = join(runDirFor(record.runId), D04_REPORT_FILE);
    const report = existsSync(file) ? readReportFactsFile(file) : null;
    entries.push({
      runId: String(record.runId),
      state: String(record.state ?? ''),
      mode: typeof record.mode === 'string' ? record.mode : null,
      startedAt: typeof record.startedAt === 'string' ? record.startedAt : null,
      endedAt: typeof record.endedAt === 'string' ? record.endedAt : null,
      reportPath: report === null ? null : file,
      config: configSnapshotFrom(record),
      report,
      reportMissing: report === null,
      recordMissing: false,
    });
  }
  if (existsSync(REPORT_ROOT)) {
    for (const name of readdirSync(REPORT_ROOT)) {
      const file = join(REPORT_ROOT, name, D04_REPORT_FILE);
      if (existsSync(join(REPORT_ROOT, name, 'run.json')) || !existsSync(file)) continue;
      const report = readReportFactsFile(file);
      entries.push({
        runId: name,
        state: '',
        mode: typeof report?.mode === 'string' ? report.mode : null,
        startedAt: typeof report?.generatedAt === 'string' ? report.generatedAt : null,
        endedAt: null,
        reportPath: report === null ? null : file,
        config: null,
        report,
        reportMissing: report === null,
        recordMissing: true,
      });
    }
  }
  entries.sort((left, right) => String(right.startedAt ?? '').localeCompare(String(left.startedAt ?? '')));
  return { entries, unreadable };
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The workspace list the frozen matrix asks for: existing runs, their state, and a
 * reconnect entry — except for a record past its window, which is kept for the archive
 * and explicitly offers no way back in.
 */
const R04_SAMPLES_DIR = ASSETS === null ? join(REPO, 'src/gui/r04/samples') : join(ASSETS, 'r04/samples');

/** The sample documents the editor offers. An empty directory is reported, not hidden. */
function r04Samples() {
  if (!existsSync(R04_SAMPLES_DIR)) return [];
  return readdirSync(R04_SAMPLES_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ key: name.replace(/\.json$/, ''), label: name.replace(/\.json$/, ''), file: join(R04_SAMPLES_DIR, name) }));
}

let r04Session = null;

/** Load a sample, or keep the one in hand. An unknown key is refused rather than substituted. */
function currentR04(key) {
  if (r04Session !== null && (key === null || key === r04Session.key)) return r04Session;
  const samples = r04Samples();
  if (samples.length === 0) throw new Error('R04 样本文档目录为空：无法载入文档');
  const wanted = key === null ? samples[0] : samples.find((sample) => sample.key === key) ?? null;
  if (wanted === null) throw new Error(`没有这个样本文档：${key}`);
  r04Session = { key: wanted.key, doc: R04Document.fromStepsFile(JSON.parse(readFileSync(wanted.file, 'utf8'))) };
  return r04Session;
}

function wholeNumberOrNull(value) {
  const parsed = numberOr(value);
  return parsed === null ? null : Math.trunc(parsed);
}

/**
 * The demo workflow state R02 and R03 share. It is a seed, not a measurement: the pages
 * are what this stage delivers, and the real import/confirm chain is accepted in stage 5
 * once the privacy defects are closed. Nothing here leaves the machine.
 */
function workflowSeed() {
  return {
    taskId: 'wf-demo-01',
    stage: 'previewed',
    sourceFile: 'demo/recording.mp4',
    frames: { total: 24, framedPreview: 24, sentCopy: null },
    redaction: { status: 'unverifiable', note: '本构建无法展示真实发送副本（F-03 / R-01 未关闭）' },
    outbound: {
      endpoint: 'http://127.0.0.1:4123/v1',
      model: 'qwen3-vl-plus',
      sentItems: '打码后的关键帧图像与步骤文本',
      scopeNote: '外发到该端点的只有打码后的关键帧图像与步骤文本；原始录像与 frames 目录不出本机。',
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
      { id: 'F-03', title: '打码元数据与实际文件不一致', whyStatusIsNotEnough: '状态文字或 frames_masked 数值都不能作为关闭依据（黑盒报告 F-03）' },
      { id: 'R-01', title: '导出未继承打码', whyStatusIsNotEnough: '导出成功不等于隐私链路通过（黑盒报告 R-01）' },
    ],
    mockRun: true,
    refused: null,
  };
}

let workflowState = workflowSeed();

/** Keep the content fingerprint in step with the frames, so a changed document shows as changed. */
function touchWorkflow(state) {
  return {
    ...state,
    confirmation: {
      ...state.confirmation,
      currentFingerprint: `frames-${state.frames.total}-${state.frames.framedPreview}`,
    },
  };
}

function renderRunsPage(runs, unreadable) {
  const rows = runs
    .map((run) => {
      const stale = runIsStale(run);
      const report = typeof run.reportPath === 'string' && run.reportPath !== ''
        ? `<a class="link" href="/report/${escapeHtml(run.runId)}">打开报告</a>`
        : '<span class="hint">没有报告</span>';
      const entry = stale
        ? '<span class="hint">记录已超过 24 小时：只做留档显示，不提供重连</span>'
        : `<a class="link" href="/run/${escapeHtml(run.runId)}">重连查看这次运行</a>`;
      return `      <tr>
        <td>${escapeHtml(run.runId)}</td>
        <td>${escapeHtml(run.state ?? '未知')}${stale ? '（已过期）' : ''}</td>
        <td>${escapeHtml(run.mode ?? '未知')}</td>
        <td>${escapeHtml(run.startedAt ?? '未提供')}</td>
        <td>${escapeHtml(String(run.cliExitCode ?? '未提供'))}</td>
        <td>${report} · ${entry}</td>
      </tr>`;
    })
    .join('\n');
  const body = runs.length === 0
    ? '  <p class="note">磁盘上还没有运行记录。在「新建检测」里跑一次之后，这里会出现它。</p>'
    : `  <table class="dim-table">
    <thead>
      <tr><th>运行编号</th><th>状态</th><th>模式</th><th>开始时间</th><th>退出码</th><th>入口</th></tr>
    </thead>
    <tbody>
${rows}
    </tbody>
  </table>`;
  const unreadableNote = unreadable === 0
    ? ''
    : `  <p class="banner error">有 ${unreadable} 份运行记录无法解析：列表不展示它们，也不推测其状态。</p>\n`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>工作区 · 已有运行</title>
<style>${CSS}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>工作区</h2>
    <p class="source-line">只读列出 ${escapeHtml(shownRecordPath(REPORT_ROOT))} 下的运行记录；本页不启动、不重跑任何检测。</p>
  </header>
${unreadableNote}${body}
  <div class="action-bar">
    <a class="link" href="/">回到新建检测</a>
    <span class="hint">刷新即重新读取磁盘；运行记录由执行侧在每次状态变化时写入。</span>
  </div>
</div>
</body>
</html>
`;
}

function note(run, text) {
  run.notes.push({ at: now(), text });
  persistRun(run);
}

/** Reads the report the run wrote, if any, and folds it into the run record. */
function absorbReport(run) {
  const file = join(runDirFor(run.id), 'codex-compat-report.json');
  if (!existsSync(file)) return;
  run.reportPath = file;
  try {
    const report = JSON.parse(readFileSync(file, 'utf8'));
    const counters = report.counters ?? {};
    run.counts = {
      requests: typeof counters.requests === 'number' ? counters.requests : null,
      maxRequests: typeof counters.maxRequests === 'number' ? counters.maxRequests : null,
      timeouts: typeof counters.timeouts === 'number' ? counters.timeouts : null,
      skipped: typeof counters.skippedScenarios === 'number' ? counters.skippedScenarios : null,
    };
    const rows = Array.isArray(report.assertions) ? report.assertions : [];
    const verdict = report.verdict ?? {};
    const incomplete = verdict.incomplete === true;
    for (const id of run.selection) {
      const forScenario = rows.filter((row) => row.scenario === id);
      // P0-5: an empty scenario is not a finished one. When the report itself says the run was cut
      // short, a scenario with no assertion rows is exactly the scenario that never ran — calling
      // it "done" is what made a cancelled run read as finished.
      run.scenarioStatus[id] = forScenario.some((row) => row.status === 'fail')
        ? 'failed'
        : forScenario.length === 0 && incomplete
          ? 'unfinished'
          : 'done';
    }
    // A7 (second round): a real transport failure never reaches stderr — the CLI prints
    // `note: wrote …` there and records the cause in the report instead, so the cause is read
    // from the report (verdict + per-scenario skippedReason + failing assertion evidence).
    const reasons = [];
    for (const scenario of Array.isArray(report.scenarios) ? report.scenarios : []) {
      if (typeof scenario?.skippedReason === 'string' && scenario.skippedReason.trim() !== '') {
        reasons.push(`${scenario.id ?? '?'}：${scenario.skippedReason.trim()}`);
      }
    }
    if (typeof verdict.completenessNote === 'string' && verdict.completenessNote.trim() !== '') reasons.push(verdict.completenessNote.trim());
    for (const row of rows) {
      if (row.status === 'fail' && typeof row.evidence === 'string' && row.evidence.trim() !== '') reasons.push(`${row.scenario}/${row.id}：${row.evidence.trim()}`);
    }
    run.reportFailure = {
      level: typeof verdict.level === 'string' ? verdict.level : null,
      incomplete: verdict.incomplete === true,
      failedScenarios: Object.entries(run.scenarioStatus)
        .filter(([, status]) => status === 'failed')
        .map(([id]) => id),
      reasons: reasons.slice(0, 4),
    };
  } catch (error) {
    note(run, `报告存在但无法解析：${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * The words for a failure the CLI left in the report rather than on stderr. Only a non-zero
 * exit reaches this: a run that exited 0 has no failure, whatever the report's counters say.
 */
function reportFailureSummary(run) {
  const failure = run.reportFailure;
  if (failure === null) return null;
  const parts = [];
  if (failure.level !== null) parts.push(`判定 ${failure.level}`);
  if (failure.incomplete) parts.push('本次运行未完成：部分场景没有执行');
  if (failure.failedScenarios.length > 0) parts.push(`${failure.failedScenarios.length} 个场景失败（${failure.failedScenarios.join('、')}）`);
  if (failure.reasons.length > 0) parts.push(`原因：${failure.reasons[0]}`);
  if (parts.length === 0) return null;
  return `执行未通过（退出码 ${run.cliExitCode}）：${parts.join('；')}`;
}

/**
 * The CLI prints progress and `note:` lines on stderr as well, so "the last line" is no
 * error channel. Only a line that announces a failure is allowed into `lastError`; everything
 * else stays in `stderrTail`, which the diagnostics show without claiming it is a cause.
 */
function looksLikeCliError(line) {
  return /^(error|Error|Traceback|RuntimeError|FileNotFoundError|PermissionError|TypeError|ValueError)/.test(line);
}

/**
 * The path handed to the CLI: relative while the history lives inside the repository (so no
 * record carries a machine-specific absolute path), absolute once the root was overridden.
 */
function reportPathArg(runId) {
  const dir = runDirFor(runId);
  return dir.startsWith(REPO) ? dir.slice(REPO.length + 1).replace(/\\/g, '/') : dir;
}

function spawnRun(run) {
  // A stop that arrived while the run was still queued must win: the process then
  // never starts, and the page says so instead of pretending a run took place.
  if (run.stopRequestedAt !== null) {
    run.state = 'stopped';
    run.endedAt = now();
    note(run, '停止请求在启动之前生效：这次运行没有开始，也没有发出任何请求。');
    return;
  }
  const parsed = JSON.parse(run.argsJson);
  const invocation = cliInvocation(parsed.args);
  run.state = 'running';
  run.startedAt = now();
  note(run, `开始执行：codex-compat ${shownArgs(parsed.args).join(' ')}`);
  note(run, `报告目录：gui-reports/${run.id}/`);
  for (const id of run.selection) run.scenarioStatus[id] = 'running';

  // The typed key travels this way and only this way: one entry in this child's environment,
  // read here once, absent from the argv printed above and from every record written below.
  const childEnv = { ...process.env };
  const keyValue = secrets.get(run.id);
  if (typeof keyValue === 'string') childEnv[GUI_KEY_ENV] = keyValue;
  const child = spawn(invocation.command, invocation.args, {
    cwd: REPO,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  run.pid = child.pid ?? null;
  run.child = child;
  if (run.mode === 'real') startProtocolProbes(run, keyValue);
  persistRun(run);

  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => {
    // `stderrTail` keeps the last line for diagnostics; `lastError` is reserved for real
    // failures. Before this split the last line ("note: wrote …html") landed in
    // `lastError`, so a successful run reported an error and a failed one lost its cause.
    const lines = String(chunk)
      // Strip ANSI colour codes: the page shows the failure line, not terminal escape noise.
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split('\n')
      .filter((part) => part.trim() !== '');
    for (const raw of lines) {
      const line = raw.trim();
      run.stderrTail = line;
      if (run.lastError === null && looksLikeCliError(line)) run.lastError = line;
    }
  });

  child.on('error', (error) => {
    // The value is done with the moment the child is: nothing here keeps a credential
    // for a run that never started.
    secrets.delete(run.id);
    run.state = 'failed';
    run.endedAt = now();
    run.lastError = error instanceof Error ? error.message : String(error);
    note(run, `执行侧无法启动：${run.lastError}`);
  });

  child.on('exit', (code) => {
    run.child = null;
    secrets.delete(run.id);
    run.cliExitCode = typeof code === 'number' ? code : null;
    run.endedAt = now();
    // A run that exited 0 has no error, whatever the CLI printed on the way out.
    if (run.cliExitCode === 0) run.lastError = null;
    absorbReport(run);
    // A7: stderr only carried `note:` lines, but a non-zero exit with a report that says the
    // run never executed is a real failure, and D02 has to be able to show it.
    if (run.lastError === null && run.cliExitCode !== 0) {
      const summary = reportFailureSummary(run);
      if (summary !== null) run.lastError = summary;
    }
    for (const id of run.selection) {
      // P0-5: the process is gone, so a scenario still marked running (or never marked at all —
      // which means there was no report to absorb) was never measured. It is not "done".
      if (!run.scenarioStatus[id] || run.scenarioStatus[id] === 'running') run.scenarioStatus[id] = 'unfinished';
    }
    if (run.stopRequestedAt !== null) {
      run.state = 'stopped';
      note(run, `进程已退出（退出码 ${run.cliExitCode}）：停止已生效，已有结果保留。`);
    } else if (run.cliExitCode === null || run.cliExitCode > 1) {
      run.state = 'failed';
      note(run, `进程异常退出（退出码 ${run.cliExitCode}）：${run.lastError ?? '无错误输出'}`);
    } else {
      run.state = 'completed';
      note(
        run,
        run.cliExitCode === 1
          ? '进程退出（退出码 1）：判定未通过（低于 --min-level）；若有场景失败，原因见本页的失败摘要。'
          : `进程退出（退出码 ${run.cliExitCode}）：执行结束；结论见结果页，退出码只描述判定，不描述进程是否崩溃。`,
      );
    }
  });
}

function stopRun(run) {
  if (run.state !== 'running' && run.state !== 'pending') return false;
  run.state = 'stopping';
  run.stopRequestedAt = now();
  note(run, '已发出停止请求：不承诺在途请求已经取消。');
  for (const id of V5_PROTOCOL_IDS) {
    if (run.protocols?.[id]?.status === 'running') {
      run.protocols[id] = {
        status: 'no-result',
        httpStatus: null,
        detail: '运行已停止，没有等待这项探测的结果。',
        responseModel: null,
        durationMs: null,
      };
    }
  }
  persistRun(run);
  if (run.child && run.pid !== null) {
    run.child.kill('SIGTERM');
    // Windows does not always deliver SIGTERM to the whole tree.
    setTimeout(() => {
      if (run.child && process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(run.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }, 3000).unref();
  }
  return true;
}

function readBody(request) {
  const cached = requestBodyPromises.get(request);
  if (cached !== undefined) return cached;
  const promise = new Promise((resolvePromise, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) reject(new Error('form too large'));
    });
    request.on('end', () => resolvePromise(body));
    request.on('error', reject);
  });
  requestBodyPromises.set(request, promise);
  return promise;
}

/**
 * The R01 page reads a snapshot the snapshot script wrote; it never collects on demand.
 * A snapshot that exists but cannot be parsed is reported as such — the page must not
 * fall back to an older file, and an empty list must not look like a deliberate result.
 */
function readProjectsSnapshot() {
  const file = join(REPORT_ROOT, 'projects.json');
  if (!existsSync(file)) {
    return {
      projects: [],
      snapshotNote: `尚未采集项目快照：${relative(REPO, file)} 不存在。先运行 npm run snapshot:projects；本页不显示占位项目。`,
    };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return {
      generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : null,
      snapshotNote: typeof parsed.snapshotNote === 'string' ? parsed.snapshotNote : null,
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
    };
  } catch (error) {
    return {
      projects: [],
      snapshotNote: `快照文件无法解析（${error instanceof Error ? error.message : String(error)}）：本页不推测内容，也不回退到旧快照。`,
    };
  }
}

// ---------------------------------------------------------------------------
// A2: the local management surface only answers to its own pages
//
// Three checks run for every request, before the dispatcher:
//   1. Host must be a loopback name this server answers to, at the port it is actually on.
//   2. An Origin header, when present, must be the same loopback origin; missing Origin is
//      fine for non-browser callers, which still have to pass checks 1 and 3.
//   3. Every state-changing method must carry this process's random CSRF token, as a header
//      or (form / JSON) as the `_csrf` field. The token never leaves memory except into the
//      HTML we serve; it is never put in a URL or a log.
// ---------------------------------------------------------------------------

/** Per-process, unpredictable; a restart gets a new one, so old pages simply reload. */
const ADMIN_CSRF_TOKEN = randomBytes(32).toString('base64url');
const TRUSTED_LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** Set in `started()` to the port actually bound, so a fallback port is what Host is checked against. */
let activePort = null;
/** JSON endpoints must say application/json — a text/plain body from a cross-site page is refused. */
const JSON_POST_PATHS = new Set(['/api/setup/models']);

/** Count the raw header fields, before Node's headers object may merge or keep only the first value. */
function rawHeaderCount(request, name) {
  const raw = request.rawHeaders;
  if (!Array.isArray(raw)) return 0;
  let count = 0;
  for (let index = 0; index + 1 < raw.length; index += 2) {
    if (String(raw[index]).toLowerCase() === name) count += 1;
  }
  return count;
}

/**
 * One raw field, or null when it is duplicated or Node could not represent it as a string. The
 * boolean keeps "absent" distinct from "present but invalid", which matters for Origin.
 */
function oneHeader(request, name) {
  const count = rawHeaderCount(request, name);
  if (count === 0) return { present: false, value: null };
  if (count !== 1) return { present: true, value: null };
  const value = request.headers[name];
  return { present: true, value: typeof value === 'string' ? value : null };
}

/** Exact Content-Type media type recognition, shared by token extraction and the JSON route gate. */
function isJsonMediaType(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split(';');
  if (parts[0]?.trim().toLowerCase() !== 'application/json') return false;
  let seenCharset = false;
  for (let index = 1; index < parts.length; index += 1) {
    const parameter = parts[index].trim();
    if (parameter === '') return false;
    const equal = parameter.indexOf('=');
    if (equal <= 0) return false;
    const name = parameter.slice(0, equal).trim().toLowerCase();
    if (name !== 'charset' || seenCharset) return false;
    let parameterValue = parameter.slice(equal + 1).trim();
    if (parameterValue.length >= 2 && parameterValue.startsWith('"') && parameterValue.endsWith('"')) {
      parameterValue = parameterValue.slice(1, -1);
    }
    const charset = parameterValue.toLowerCase();
    if (charset !== 'utf-8' && charset !== 'utf8') return false;
    seenCharset = true;
  }
  return true;
}

function requestHasJsonMediaType(request) {
  if (rawHeaderCount(request, 'content-type') !== 1) return false;
  return isJsonMediaType(request.headers['content-type']);
}

/** A request body can only be consumed once; the guard reads it first and routes reuse the promise. */
const requestBodyPromises = new WeakMap();

/** Parse a Host header against the loopback names, honouring IPv6 brackets and default-port rules. */
function trustedHostOf(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const value = rawHost.trim();
  if (value === '' || value.includes(',') || /\s/.test(value)) return null;
  let hostname = '';
  let portText = '';
  if (value.startsWith('[')) {
    const close = value.indexOf(']');
    if (close <= 0) return null;
    hostname = value.slice(0, close + 1).toLowerCase();
    const rest = value.slice(close + 1);
    if (rest === '') portText = '';
    else if (rest.startsWith(':')) portText = rest.slice(1);
    else return null;
  } else {
    const colon = value.indexOf(':');
    if (colon !== value.lastIndexOf(':')) return null;
    if (colon < 0) {
      hostname = value.toLowerCase();
      portText = '';
    } else {
      hostname = value.slice(0, colon).toLowerCase();
      portText = value.slice(colon + 1);
    }
  }
  if (!TRUSTED_LOOPBACK_HOSTNAMES.has(hostname)) return null;
  let port;
  if (portText === '') {
    // Browsers and HTTP clients omit the port only for the default port 80.
    if (activePort !== 80) return null;
    port = 80;
  } else {
    if (!/^[0-9]{1,5}$/.test(portText)) return null;
    port = Number(portText);
    if (port < 1 || port > 65535) return null;
  }
  if (activePort === null || port !== activePort) return null;
  return { hostname, port };
}

/**
 * Same-origin under URL semantics: the Origin's scheme, host and effective port must equal the
 * validated Host header's http origin. Loopback aliases are different origins, and a path, query,
 * fragment or embedded credentials makes an Origin value malformed rather than merely unequal.
 *
 * The host is compared from the raw authority instead of a normalised URL: WHATWG URL parsing
 * silently turns `127.0.0.1.` into `127.0.0.1`, which would erase a trailing-dot spelling that this
 * contract keeps distinct. Host/scheme case and the default HTTP port remain equivalent, as in a
 * browser's origin comparison.
 */
function originMatchesAdmin(rawOrigin, rawHost) {
  const trusted = trustedHostOf(rawHost);
  if (trusted === null || typeof rawOrigin !== 'string') return false;
  if (rawOrigin === '' || rawOrigin === 'null') return false;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(rawOrigin);
  if (scheme === null || scheme[1]?.toLowerCase() !== 'http') return false;
  let authority = rawOrigin.slice(scheme[0].length);
  const suffixAt = authority.search(/[/?#]/);
  if (suffixAt >= 0) {
    if (authority.slice(suffixAt) !== '/') return false;
    authority = authority.slice(0, suffixAt);
  }
  if (authority === '' || authority.includes('@')) return false;

  let hostname;
  let portText;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close <= 0) return false;
    hostname = authority.slice(0, close + 1).toLowerCase();
    const rest = authority.slice(close + 1);
    if (rest === '') portText = '';
    else if (rest.startsWith(':')) portText = rest.slice(1);
    else return false;
  } else {
    const colon = authority.indexOf(':');
    if (colon !== authority.lastIndexOf(':')) return false;
    hostname = (colon >= 0 ? authority.slice(0, colon) : authority).toLowerCase();
    portText = colon >= 0 ? authority.slice(colon + 1) : '';
  }
  if (hostname === '' || hostname.endsWith('.') || hostname.includes('%')) return false;
  if (hostname !== trusted.hostname) return false;

  let port;
  if (portText === '') {
    if (trusted.port !== 80) return false;
    port = 80;
  } else {
    if (!/^[0-9]{1,5}$/.test(portText)) return false;
    port = Number(portText);
    if (port < 1 || port > 65535) return false;
  }
  return port === trusted.port;
}

function adminTextReject(response, status, message) {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  response.end(message);
}

function csrfTokenMatches(raw) {
  if (typeof raw !== 'string' || raw === '') return false;
  const given = Buffer.from(raw);
  const expected = Buffer.from(ADMIN_CSRF_TOKEN);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function tokenFromRequest(request, rawBody) {
  if (rawHeaderCount(request, 'x-csrf-token') > 1) return null;
  const header = request.headers['x-csrf-token'];
  const headerToken = Array.isArray(header) ? header[0] : header;
  if (typeof headerToken === 'string' && headerToken !== '') return headerToken;
  const contentTypeHeader = oneHeader(request, 'content-type');
  if (contentTypeHeader.present && contentTypeHeader.value === null) return null;
  const contentType = contentTypeHeader.value ?? '';
  if (contentTypeHeader.present && isJsonMediaType(contentType)) {
    try {
      const parsed = rawBody === '' ? null : JSON.parse(rawBody);
      if (parsed !== null && typeof parsed === 'object' && typeof parsed._csrf === 'string') return parsed._csrf;
    } catch {
      // Malformed JSON is the route's own business; the token simply is not there.
    }
    return null;
  }
  if (!contentTypeHeader.present || contentType === '' || contentType.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    try {
      return new URLSearchParams(rawBody).get('_csrf');
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The uniform guard. Returns null when the request may proceed; otherwise it has already
 * answered and the caller must return without touching state or the network.
 */
async function adminGuard(request, response, path) {
  const host = oneHeader(request, 'host');
  if (!host.present || host.value === null || trustedHostOf(host.value) === null) {
    adminTextReject(response, 403, '仅接受本机受信地址的请求。\n');
    return false;
  }
  const origin = oneHeader(request, 'origin');
  if (origin.present && (origin.value === null || !originMatchesAdmin(origin.value, host.value))) {
    adminTextReject(response, 403, '仅接受同源管理页面发出的请求。\n');
    return false;
  }
  const method = String(request.method ?? 'GET').toUpperCase();
  const writes = method !== 'GET' && method !== 'HEAD';
  if (!writes) return true;
  let rawBody;
  try {
    rawBody = await readBody(request);
  } catch {
    adminTextReject(response, 413, '请求体过大。\n');
    return false;
  }
  if (!csrfTokenMatches(tokenFromRequest(request, rawBody))) {
    adminTextReject(response, 403, '禁止访问：缺少或无效的会话令牌。\n');
    return false;
  }
  if (JSON_POST_PATHS.has(path) && !requestHasJsonMediaType(request)) {
    adminTextReject(response, 415, '此接口只接受 application/json。\n');
    return false;
  }
  return true;
}

/** Put the token into HTML we serve: a meta tag, a fetch wrapper, and a hidden form field. */
function injectAdminPage(html) {
  if (typeof html !== 'string' || !html.includes('</head>')) return html;
  const meta = `<meta name="csrf-token" content="${ADMIN_CSRF_TOKEN}">`;
  const script =
    '<script data-gui-admin="1">(function(){var m=document.querySelector(\'meta[name="csrf-token"]\');if(!m)return;var t=m.getAttribute("content");' +
    'var f=window.fetch;if(typeof f==="function"){window.fetch=function(input,init){try{' +
    'var raw=(typeof input==="string")?input:((input&&input.url)||"");var u=new URL(raw,location.href);' +
    'var method=String((init&&init.method)||(input&&input.method)||"GET").toUpperCase();' +
    'if(u.origin===location.origin&&method!=="GET"&&method!=="HEAD"){var opts=init?Object.assign({},init):{};' +
    'var h=new Headers(opts.headers||(input&&input.headers)||{});h.set("x-csrf-token",t);opts.headers=h;' +
    'return f.call(this,input,opts);}}catch(e){}return f.call(this,input,init);};}' +
    'document.addEventListener("DOMContentLoaded",function(){var fs=document.querySelectorAll(\'form[method="post"],form[method="POST"]\');' +
    'for(var i=0;i<fs.length;i++){if(fs[i].querySelector(\'input[name="_csrf"]\'))continue;var x=document.createElement("input");' +
    'x.type="hidden";x.name="_csrf";x.value=t;fs[i].appendChild(x);}});})();</script>';
  let out = html.replace('</head>', `${meta}\n${script}\n</head>`);
  out = out.replace(
    /<form\b[^>]*\bmethod\s*=\s*["']?post["']?[^>]*>/gi,
    (tag) => `${tag}<input type="hidden" name="_csrf" value="${ADMIN_CSRF_TOKEN}">`,
  );
  return out;
}

function send(response, status, type, body) {
  const payload = typeof type === 'string' && type.startsWith('text/html') ? injectAdminPage(body) : body;
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  response.end(payload);
}

function redirect(response, location) {
  response.writeHead(303, { location, 'cache-control': 'no-store' });
  response.end('');
}

/**
 * The first flow submits its three fields with every start, while the advanced settings were
 * stored by the earlier precheck. Only fields the submitted form actually carried are taken
 * from the new parse, so a field the operator never touched keeps the value they set before —
 * and a field they did touch can never be run as the older value.
 */
/**
 * The form fields a first screen owns, in the order the page shows them.
 *
 * Read this together with `parseForm`: a key that appears there and not here is a field the
 * operator can type and the run will silently ignore. That was P0-2 — a direct start (no fresh
 * precheck in between) kept the stored round's values for everything the list below was missing,
 * so a typed model, the request budget, the timeouts, the size cap, the scenario selection and the
 * level floor all fell back to the page's own defaults while the page showed them as filled in.
 *
 * Three groups cannot be merged on presence alone, because an empty form value and an absent field
 * mean different things:
 *  - `consent`: an unticked box sends nothing, so the hidden `consentField` marker carries the
 *    difference between "left unticked" and "this form never asked" (P0-1);
 *  - `scenarios`: the same shape — unticking every box sends no `scenarios` at all, and the marker
 *    `scenariosField` is what lets "no scenario chosen (run everything)" overrule a stored
 *    `--only a` instead of inheriting it;
 *  - the key: `apiKey`/`apiKeyEnv` are one decision with two spellings, handled together below.
 */
const FORM_CONTROLLED_KEYS = [
  'mode',
  'baseUrl',
  'model',
  'modelManual',
  'mockScenario',
  'maxRequests',
  'timeoutMs',
  'idleTimeoutMs',
  'maxResponseBytes',
  'minLevel',
];

function mergeMainFields(stored, parsed, body) {
  // The stored round may already be holding a typed key; only a submitted key field replaces it.
  const merged = { ...stored, runId: stored.runId };
  const carried = (key) => body.has(key);
  for (const key of FORM_CONTROLLED_KEYS) {
    if (carried(key)) merged[key] = parsed[key];
  }
  if (carried('consent') || carried('consentField')) merged.consent = parsed.consent === true;
  // P0-1, second half: the two CLI flags are a function of the consent plus the address class — they
  // are never a stored opinion of their own. The first flow submits `consent` and no flag field at
  // all, so inheriting them from the stored round kept a run refused after the box had been ticked
  // (the page said "该端点需要显式确认" with the box visibly ticked). Deriving them here is the only
  // place both the stored round and the submitted form are in hand.
  const mergedFlags = allowFlagsFor(merged.baseUrl ?? null, merged.consent === true);
  merged.allowPrivate = mergedFlags.allowPrivate;
  merged.allowRemote = mergedFlags.allowRemote;
  if (carried('scenarios') || carried('scenariosField')) merged.scenarios = parsed.scenarios;
  if (carried('apiKey') || carried('apiKeyEnv')) {
    merged.apiKeyEnv = parsed.apiKeyEnv;
    merged.keySource = parsed.keySource;
    merged.keyValue = parsed.keyValue;
  } else if (!sameSetupTarget(merged.baseUrl ?? null, stored.baseUrl ?? null)) {
    // A1: the address now names a different target while no key field was submitted — the
    // stored round's key must not travel to it.
    merged.apiKeyEnv = null;
    merged.keySource = null;
    merged.keyValue = null;
  }
  return merged;
}

/**
 * The `/v1/models` probe behind the model field.
 *
 * It is not part of the verdict chain: it exists so the operator can pick a model instead of
 * typing one, and it is built to behave like a probe rather than a check.
 *  - the URL policy is applied first, so a private or third-party endpoint without the
 *    operator's confirmation sends nothing — the same rule a run follows;
 *  - no key means nothing is sent, for the same reason;
 *  - exactly one request, no retries, no URL guess chain — appending `/models` to a `/v1`
 *    address and `/v1/models` otherwise — and a failure is reported as a *class* (with the
 *    execution side's own reading of it) so the page can say what happened instead of
 *    guessing or dressing it up as "the endpoint offers no models";
 * The key value is used for this one request: not stored, not logged, not echoed back.
 */
const MODEL_LOOKUP_TIMEOUT_MS = 10_000;

/** `data[].id` (OpenAI) or `models[]`, tolerating plain strings. Null = not a model list. */
function modelIds(payload) {
  const candidates = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : null;
  if (candidates === null) return null;
  // P0-4: an empty array is an answer, not a malformed one. This used to return null for "no ids",
  // which sent `data: []` down the same path as a response that is not a model list at all — so the
  // page could only say "this is not an OpenAI-compatible list" about a list that was perfectly well
  // formed and simply had nothing in it.
  return candidates
    .map((entry) => (typeof entry === 'string' ? entry : typeof entry?.id === 'string' ? entry.id : null))
    .filter((id) => id !== null && id.trim() !== '')
    .map((id) => id.trim());
}

async function lookupModels({ baseUrl, apiKey, allowPrivate, allowRemote }) {
  const address = textOr(baseUrl);
  if (address === null) {
    return { state: 'failed', reasonClass: 'url-policy', reasonText: '还没有填写 API 地址' };
  }
  let decision;
  try {
    decision = evaluateUrlPolicy(address, { allowPrivate: allowPrivate === true, allowRemote: allowRemote === true });
  } catch (error) {
    return {
      state: 'failed',
      reasonClass: 'url-policy',
      reasonText: `地址无法分类：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (decision.requiresConfirmation) {
    return {
      state: 'failed',
      reasonClass: 'url-policy',
      reasonText: `${endpointTypeLabel(decision.class)}：勾选确认之后才会发出请求`,
    };
  }
  const key = textOr(apiKey);
  if (key === null) {
    return { state: 'failed', reasonClass: 'no-key', reasonText: '还没有填写 Key' };
  }
  // Exactly one request per click, no retry, no URL guess chain: `/v1` addresses get
  // `/models` appended, everything else gets the conventional `/v1/models` form. A failure
  // keeps a class and the page's model field stays freely typeable.
  const trimmed = address.replace(/\/+$/, '');
  const url = trimmed.endsWith('/v1') ? `${trimmed}/models` : `${trimmed}/v1/models`;
  let response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      signal: globalThis.AbortSignal.timeout(MODEL_LOOKUP_TIMEOUT_MS),
      // A lookup that followed a redirect would carry the key to wherever it pointed; the
      // run does not do that either, so neither does this.
      redirect: 'error',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const timedOut = error?.name === 'TimeoutError' || /timed out|timeout/i.test(message);
    return { state: 'failed', reasonClass: timedOut ? 'timeout' : 'unreachable', reasonText: message };
  }
  if (!response.ok) {
    const status = `${response.status}${response.statusText === '' ? '' : ` ${response.statusText}`}`;
    return { state: 'failed', reasonClass: 'http-status', reasonText: `端点返回 ${status}` };
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    return { state: 'failed', reasonClass: 'bad-shape', reasonText: '响应不是 JSON' };
  }
  const ids = modelIds(payload);
  if (ids === null) {
    return {
      state: 'failed',
      reasonClass: 'bad-shape',
      reasonText: '响应里没有模型列表（期望 data[].id 或 models[]）',
    };
  }
  // P0-4: an endpoint that answers with an empty list has answered. It is not a broken response,
  // and "0 models" is not something an operator can act on — so it gets its own state instead of
  // being folded into either the success path or the malformed-shape failure.
  if (ids.length === 0) {
    return {
      state: 'empty',
      models: [],
      reasonClass: 'empty-list',
      reasonText: '端点返回了模型列表，但列表里没有可用的模型 id',
    };
  }
  return { state: 'ok', models: ids.slice(0, 200), reasonClass: null, reasonText: null };
}

// ---------------------------------------------------------------------------
// 0.4: local history + Codex config init
// ---------------------------------------------------------------------------

function readReportForRecord(record) {
  const file =
    typeof record.reportPath === 'string' && record.reportPath !== ''
      ? record.reportPath
      : join(runDirFor(String(record.runId)), 'codex-compat-report.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function historyRowsFor() {
  const { runs: list } = listRuns();
  const sources = list.map((record) => ({ record, report: readReportForRecord(record) }));
  const entries = buildHistoryEntries(sources);
  return entries.map((entry, index) => {
    const previous = previousEntry(entries, index);
    return { entry, previous, comparison: previous === null ? null : buildHistoryComparison(entry, previous) };
  });
}

function readConfigFile(file) {
  try {
    return { ok: true, text: existsSync(file) ? readFileSync(file, 'utf8') : null };
  } catch (error) {
    return { ok: false, error: `读不到现有配置：${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * The address/model a result page may show as a handover: the live config while the run is in
 * memory; after a restart only a loopback address survives un-masked on disk, so only that can be
 * read back into a config. A masked host never becomes a base_url.
 */
function configViewFor(live, record) {
  // 0.7.1 DEF-2: a manually typed model wins over the select, exactly as it does for the run and
  // for the protocol probes — otherwise a run on a typed model hands back no config at all.
  const modelOf = (cfg) => {
    if (typeof cfg?.modelManual === 'string' && cfg.modelManual !== '') return cfg.modelManual;
    return typeof cfg?.model === 'string' && cfg.model !== '' ? cfg.model : null;
  };
  if (live !== null) {
    return {
      baseUrl: live.config?.baseUrl ?? null,
      model: modelOf(live.config),
      apiKeyEnv: live.config?.apiKeyEnv ?? null,
    };
  }
  const recordConfig = record.config ?? {};
  const recordBaseUrl = typeof recordConfig.baseUrl === 'string' ? recordConfig.baseUrl : null;
  return {
    baseUrl: recordBaseUrl !== null && isReadableAddress(recordBaseUrl) ? recordBaseUrl : null,
    model: modelOf(recordConfig),
    apiKeyEnv: typeof recordConfig.apiKeyEnv === 'string' ? recordConfig.apiKeyEnv : null,
  };
}

/** The v5 result model for one run, built exactly the way the result page builds it. */
function v5ModelFor(runId) {
  const live = runs.get(runId) ?? null;
  const record = live === null ? readRunRecord(runId) : snapshotOf(live);
  if (record === null) return null;
  let report = null;
  if (typeof record.reportPath === 'string' && existsSync(record.reportPath)) {
    try {
      report = JSON.parse(readFileSync(record.reportPath, 'utf8'));
    } catch {
      report = null;
    }
  }
  const liveConfig = configViewFor(live, record);
  const model = buildV5Result({
    report,
    runState: record.state,
    config: liveConfig,
    reportPath: typeof record.reportPath === 'string' && record.reportPath !== '' ? shownRecordPath(record.reportPath) : null,
    protocols: protocolsForView(record, live),
  });
  return { live, record, model };
}

/**
 * A preview token binds POST /apply to the exact plan the operator was shown. The payload carries
 * the semantic fingerprint of that plan together with its route and target, signed with a
 * per-process secret so a client cannot edit it. POST rebuilds the plan from current state and
 * compares fingerprints: equal means the confirmed plan is still what would be written; unequal
 * means something relevant changed and nothing is written.
 */
const INIT_PLAN_SECRET = randomBytes(32);
const INIT_PLAN_TTL_MS = (() => {
  const raw = Number(process.env.GUI_INIT_PLAN_TTL_MS ?? '');
  return Number.isFinite(raw) && raw > 0 ? raw : 10 * 60 * 1000;
})();

function signInitPlanPayload(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', INIT_PLAN_SECRET).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function readInitPlanToken(token) {
  if (typeof token !== 'string' || token === '') return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1 || token.indexOf('.', dot + 1) !== -1) return null;
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = createHmac('sha256', INIT_PLAN_SECRET).update(body).digest('base64url');
  const given = Buffer.from(signature, 'utf8');
  const want = Buffer.from(expected, 'utf8');
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
    if (
      payload.v !== 1 ||
      typeof payload.runId !== 'string' ||
      typeof payload.route !== 'string' ||
      typeof payload.targetPath !== 'string' ||
      typeof payload.plan !== 'string' ||
      typeof payload.iat !== 'number'
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function issueInitPlanToken(runId, plan) {
  return signInitPlanPayload({
    v: 1,
    runId,
    route: `/init/${runId}/apply`,
    targetPath: plan.targetPath,
    plan: fingerprintCodexInitPlan(plan),
    iat: Date.now(),
  });
}

/**
 * Everything the init/verify routes need for one run. The address and model come from the live
 * in-memory config when there is one (a record on disk masks non-loopback hosts), so a real run
 * can be configured right after it finishes but a masked history record never can.
 */
function initContextFor(runId) {
  const ctx = v5ModelFor(runId);
  if (ctx === null) return { ok: false, error: '没有这次运行，磁盘上也没有它的记录。' };
  const { live, record, model } = ctx;
  const recordConfig = record.config ?? {};
  const baseUrl = live !== null ? (live.config?.baseUrl ?? null) : (typeof recordConfig.baseUrl === 'string' ? recordConfig.baseUrl : null);
  const modelName = live !== null ? (live.config?.model ?? null) : (typeof recordConfig.model === 'string' ? recordConfig.model : null);
  const keyEnv = (live !== null ? live.config?.apiKeyEnv : recordConfig.apiKeyEnv) ?? 'CODEX_COMPAT_API_KEY';
  if (!model.config.allowed || model.config.snippet === null) {
    const reason = model.config.reasonKey === null ? '' : ` ${t(model.config.reasonKey)}`;
    return { ok: false, error: `${t('result.config.notAvailable')}${reason}`.trim() };
  }
  if (typeof baseUrl !== 'string' || baseUrl === '' || typeof modelName !== 'string' || modelName === '') {
    return { ok: false, error: t('result.config.reasons.noSnapshot') };
  }
  const target = resolveCodexConfigPath();
  const read = readConfigFile(target.path);
  if (!read.ok) return { ok: false, error: read.error };
  const plan = planCodexInit(
    { baseUrl, model: modelName, keyEnv, verdictLevel: model.level ?? '' },
    target,
    read.text,
  );
  return { ok: true, target, plan };
}

function renderInitView(runId, extra = {}) {
  const ctx = initContextFor(runId);
  if (!ctx.ok) {
    return {
      ctxOk: false,
      planOk: false,
      token: null,
      page: renderV5InitPage({
        css: CSS,
        runId,
        targetDisplay: resolveCodexConfigPath().display,
        plan: { ok: false, error: ctx.error },
        planToken: null,
        applied: null,
        stale: false,
        verify: null,
        error: null,
      }),
    };
  }
  // A token is a confirmation handle for one preview: only a changed plan gets a write button,
  // so only a changed plan gets a token.
  const token = ctx.plan.ok && ctx.plan.changed ? issueInitPlanToken(runId, ctx.plan) : null;
  return {
    ctxOk: true,
    ctx,
    planOk: ctx.plan.ok,
    plan: ctx.plan,
    token,
    page: renderV5InitPage({
      css: CSS,
      runId,
      targetDisplay: ctx.target.display,
      plan: ctx.plan,
      planToken: token,
      applied: extra.applied ?? null,
      stale: extra.stale === true,
      verify: extra.verify ?? null,
      error: extra.error ?? null,
    }),
  };
}

/** Register a run for a config whose view already said `ready` and start it on the next tick. */
function enqueueRun(config) {
  const run = {
    id: config.runId,
    state: 'pending',
    mode: config.mode === 'real' ? 'real' : 'mock',
    // P0-2: `--only` carries a single scenario, so anything wider runs the full surface. The
    // denominator D02 shows has to be the surface that actually ran, not the boxes that were
    // ticked — a one-scenario choice is the only one the command line can express.
    selection: config.scenarios.length === 1 ? config.scenarios : ['a', 'b', 'c', 'd', 'e'],
    scenarioStatus: {},
    counts: { requests: null, maxRequests: null, timeouts: null, skipped: null },
    notes: [],
    reportPath: null,
    stopRequestedAt: null,
    cliExitCode: null,
    lastError: null,
    reportFailure: null,
    stderrTail: null,
    startedAt: null,
    endedAt: null,
    config: d01ConfigSnapshot(config),
    // P0-8: the literal never leaves this object; it is registered into the record's redactor
    // so nothing the record copies out of stderr can carry it.
    secretLiteral: typeof config.keyValue === 'string' ? config.keyValue : null,
    argsJson: JSON.stringify({ args: renderD01(config).view.args }),
    child: null,
    pid: null,
  };
  runs.set(run.id, run);
  note(run, '已加入执行队列。');
  run.protocols = idleProtocols();
  setTimeout(() => spawnRun(run), 0).unref();
  return run;
}

// ---------------------------------------------------------------------------
// 0.8: the setup wizard — one place for URL, key and model; the check reuses init's planner
// ---------------------------------------------------------------------------

const SETUP_DIR = join(REPORT_ROOT, 'setup');
const SETUP_CONFIG_FILE = join(SETUP_DIR, 'config.json');
/** The scratch config a verify attempt reads back; never the operator's own config.toml. */
const SETUP_VERIFY_TARGET = join(SETUP_DIR, 'verify-config.toml');

function readSetupConfigOnDisk() {
  try {
    if (!existsSync(SETUP_CONFIG_FILE)) return null;
    const parsed = JSON.parse(readFileSync(SETUP_CONFIG_FILE, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.configId !== 'string') return null;
    if (typeof parsed.baseUrl !== 'string' || typeof parsed.model !== 'string') return null;
    return {
      configId: parsed.configId,
      baseUrl: parsed.baseUrl,
      model: parsed.model,
      keyMask: typeof parsed.keyMask === 'string' ? parsed.keyMask : '',
      keyFingerprint: typeof parsed.keyFingerprint === 'string' ? parsed.keyFingerprint : '',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      lastAttemptId: typeof parsed.lastAttemptId === 'string' ? parsed.lastAttemptId : null,
    };
  } catch {
    return null;
  }
}

/** The saved configuration (identity only). The key value lives in `setupKey`, never here. */
let setupConfig = readSetupConfigOnDisk();
/** The key for `setupConfig`, memory only: after a restart the mask stays and the key is asked again. */
let setupKey = null;

function persistSetupConfig() {
  if (setupConfig === null) return;
  try {
    mkdirSync(SETUP_DIR, { recursive: true });
    writeJsonAtomic(SETUP_CONFIG_FILE, setupConfig);
  } catch {
    // A save that cannot reach disk shows up as a missing record on the next read; nothing else breaks.
  }
}

function hasUsableSavedKey() {
  return setupConfig !== null && setupKey !== null && setupConfig.keyFingerprint === keyFingerprintOf(setupKey);
}

/**
 * A1: the key saved for setupConfig is only reusable for the very same normalized target.
 * A different host name, port, scheme or base path is a different target and needs its own key.
 */
function savedKeyForTarget(baseUrl) {
  if (!hasUsableSavedKey()) return null;
  return sameSetupTarget(setupConfig.baseUrl, baseUrl) ? setupKey : null;
}

function setupRecords() {
  return listRuns().runs.filter((record) => record.kind === 'verify');
}

/** The first screen points at the wizard, with the current configuration's own state. */
function setupEntryFor() {
  const state = deriveSetupState(setupConfig, setupRecords());
  const hint =
    setupConfig === null
      ? '还没有保存的接入配置：点进去在同一处填写地址、Key 和模型，再发一条最小请求。'
      : state.word === 'unvalidated'
        ? '这份配置还没有验证结果；验证之后，结论只属于这份配置。'
        : state.word === 'running'
          ? '这份配置的验证正在进行中。'
          : state.word === 'passed'
            ? '这份配置已通过验证；改 URL、Key 或模型都会回到待验证。'
            : state.word === 'unknown'
              ? '这份配置的记录不足以支持可信结论：按「未知」处理，点进去可以重新验证。'
              : '这份配置的验证没有通过；点进去会带入当前配置重试。';
  return { word: state.word, label: state.label, hint };
}

function writeVerifyRecord(record) {
  try {
    const dir = runDirFor(record.runId);
    mkdirSync(dir, { recursive: true });
    writeJsonAtomic(join(dir, 'run.json'), record);
  } catch {
    // Nothing to tell the page from here: the state read reports the record as missing.
  }
}

function readVerifyRecord(runId) {
  const record = readRunRecord(runId);
  return record !== null && record.kind === 'verify' ? record : null;
}

function setupSourceOf(baseUrl) {
  const normalized = normalizeBaseUrlInput(baseUrl);
  return normalized.ok && normalized.loopback ? 'loopback-control' : 'remote-service';
}

function scrubFor(key) {
  const redactor = new Redactor();
  if (typeof key === 'string' && key !== '') redactor.addLiteral(key);
  return (value) => (typeof value === 'string' && value !== '' ? redactor.text(value) : value);
}

function renderSetupPage(extra = {}) {
  const records = setupRecords();
  const state = deriveSetupState(setupConfig, records);
  const hasRecord =
    setupConfig !== null && records.some((record) => configIdOfRecord(record.configId) === setupConfig.configId);
  const page = renderV5SetupPage({
    css: CSS,
    config: setupConfig,
    state,
    values: {
      baseUrl: extra.values?.baseUrl ?? setupConfig?.baseUrl ?? '',
      model: extra.values?.model ?? setupConfig?.model ?? '',
    },
    hasSavedKey: hasUsableSavedKey(),
    keyMask: setupConfig?.keyMask ?? null,
    errors: extra.errors,
    notice: extra.notice ?? null,
    hasRecord,
  });
  return { state, page, records };
}

/**
 * Validate and store the three fields. An empty key field keeps the saved key; a changed URL,
 * key or model changes the configuration id, so the previous result stays in history and the new
 * configuration starts at 待验证.
 */
function saveSetupFromBody(body) {
  const baseUrlInput = textOr(body.get('baseUrl'));
  const typedKeyInput = textOr(body.get('apiKey'));
  // A1: an empty key field with a different (but valid) address is a target change, not a
  // missing-key mistake; the message has to say which of the two it is.
  const targetChanged =
    (typedKeyInput ?? '') === '' &&
    setupConfig !== null &&
    hasUsableSavedKey() &&
    baseUrlInput !== null &&
    normalizeBaseUrlInput(baseUrlInput).ok &&
    !sameSetupTarget(baseUrlInput, setupConfig.baseUrl);
  const validated = validateSetupInput({
    baseUrl: baseUrlInput,
    model: textOr(body.get('model')),
    apiKey: typedKeyInput,
    // A1: an empty key field keeps the saved key only when the normalized target is the same one.
    hasSavedKey: savedKeyForTarget(baseUrlInput) !== null,
  });
  if (!validated.ok) {
    if (targetChanged && validated.errors.apiKey !== undefined) {
      return {
        ok: false,
        errors: { ...validated.errors, apiKey: '已保存的 Key 只属于原来的目标地址：换地址要重新填一次 Key 才能继续。' },
      };
    }
    return { ok: false, errors: validated.errors };
  }
  const key = validated.key ?? savedKeyForTarget(validated.baseUrl);
  if (key === null) {
    return {
      ok: false,
      errors: { apiKey: '已保存的 Key 只属于原来的目标地址：换地址要重新填一次 Key 才能继续。' },
    };
  }
  const built = buildSetupConfig({
    baseUrl: validated.baseUrl,
    model: validated.model,
    key,
    updatedAt: now(),
  });
  const sameConfig = setupConfig !== null && setupConfig.configId === built.configId;
  setupConfig = { ...built, lastAttemptId: sameConfig ? (setupConfig.lastAttemptId ?? null) : null };
  if (validated.key !== null) setupKey = validated.key;
  persistSetupConfig();
  return { ok: true, config: setupConfig, key };
}

/**
 * One verification attempt. The planner is `init`'s own (src/codex-config/init.ts), pointed at a
 * scratch config under the report root so the operator's real config.toml is never written by a
 * check; verifyCodexConfig then runs its minimal POST /responses.
 */
function startSetupVerify(config, key) {
  // A1: the key must be the one this configuration was saved with, and the address must be canonical.
  const target = config === null ? null : normalizeBaseUrlInput(config.baseUrl);
  if (
    config === null ||
    typeof key !== 'string' ||
    key === '' ||
    config.keyFingerprint !== keyFingerprintOf(key) ||
    target === null ||
    !target.ok ||
    target.value !== config.baseUrl
  ) {
    return null;
  }
  const attemptId = `v${randomUUID().replace(/-/g, '').slice(0, 7)}`;
  const record = {
    runId: attemptId,
    kind: 'verify',
    entry: 'wizard',
    state: 'running',
    mode: 'live',
    startedAt: now(),
    endedAt: null,
    configId: config.configId,
    ok: null,
    failureStage: null,
    headline: '正在验证当前配置',
    detail: null,
    verifyKind: null,
    status: null,
    model: config.model,
    keyMask: config.keyMask,
    keyFingerprint: config.keyFingerprint,
    source: setupSourceOf(config.baseUrl),
    baseUrl: config.baseUrl,
    config: { baseUrl: config.baseUrl, model: config.model, apiKeyEnv: GUI_KEY_ENV, keySource: 'value' },
    checks: checksWhileRunning(),
    error: null,
  };
  writeVerifyRecord(record);
  if (setupConfig !== null && setupConfig.configId === config.configId) {
    setupConfig = { ...setupConfig, lastAttemptId: attemptId };
    persistSetupConfig();
  }
  setTimeout(() => {
    void runSetupVerify(record, key);
  }, 0);
  return record;
}

async function runSetupVerify(record, key) {
  const scrub = scrubFor(key);
  const finish = (patch) => {
    const next = { ...record, ...patch, endedAt: now() };
    for (const field of ['headline', 'detail', 'error']) {
      if (typeof next[field] === 'string') next[field] = scrub(next[field]);
    }
    writeVerifyRecord(next);
    return next;
  };
  try {
    const plan = planCodexInit(
      { baseUrl: record.baseUrl, model: record.model, keyEnv: GUI_KEY_ENV, verdictLevel: '' },
      {
        path: SETUP_VERIFY_TARGET,
        display: 'setup/verify-config.toml（本次验证的临时配置，不会改你的 config.toml）',
        source: 'default',
      },
      null,
    );
    if (!plan.ok || typeof plan.newContent !== 'string') {
      const message = plan.ok ? '配置校验没有给出可写入的内容' : plan.error;
      finish({
        state: 'completed',
        ok: false,
        failureStage: '配置校验',
        headline: '验证没有开始：配置校验没通过',
        detail: message,
        verifyKind: 'config-invalid',
        status: null,
        checks: checksFromVerify({ ok: false, kind: 'config-invalid', requestSent: false, status: null, model: record.model, headline: '验证没有开始：配置校验没通过', detail: message }).checks,
      });
      return;
    }
    try {
      mkdirSync(SETUP_DIR, { recursive: true });
      writeTextAtomic(SETUP_VERIFY_TARGET, plan.newContent);
    } catch (error) {
      const message = `临时配置写不下去：${error instanceof Error ? error.message : String(error)}`;
      finish({
        state: 'completed',
        ok: false,
        failureStage: '配置校验',
        headline: '验证没有开始：配置校验没通过',
        detail: message,
        verifyKind: 'config-invalid',
        status: null,
        checks: checksFromVerify({ ok: false, kind: 'config-invalid', requestSent: false, status: null, model: record.model, headline: '验证没有开始：配置校验没通过', detail: message }).checks,
      });
      return;
    }
    const verify = await verifyCodexConfig({
      configPath: SETUP_VERIFY_TARGET,
      apiKey: key,
      env: { ...process.env, [GUI_KEY_ENV]: key },
      consent: true,
    });
    const outcome = {
      ok: verify.ok === true,
      kind: String(verify.kind),
      requestSent: verify.requestSent === true,
      status: typeof verify.status === 'number' ? verify.status : null,
      model: verify.model ?? record.model,
      headline: verify.headline,
      detail: verify.detail,
    };
    const checks = checksFromVerify(outcome);
    finish({
      state: 'completed',
      ok: outcome.ok,
      failureStage: checks.failureStage,
      headline: outcome.headline,
      detail: outcome.detail,
      verifyKind: outcome.kind,
      status: outcome.status,
      checks: checks.checks,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    finish({
      state: 'failed',
      ok: false,
      failureStage: '执行',
      headline: '验证中断：没有拿到结果',
      detail: message,
      verifyKind: 'exception',
      error: message,
      checks: checksAfterInterruption(),
    });
  }
}

function setupEvidenceFor(config) {
  return buildSetupEvidence({
    config,
    records: setupRecords(),
    generatedAt: now(),
  });
}

function renderVerifyPage(runId) {
  const record = readVerifyRecord(runId);
  if (record === null) return null;
  const configId = configIdOfRecord(record.configId);
  const isCurrent = setupConfig !== null && configId !== null && configId === setupConfig.configId;
  return renderVerifyRecordPage({
    css: CSS,
    record,
    configId,
    configModel: isCurrent ? setupConfig.model : (typeof record.model === 'string' ? record.model : null),
    configKeyMask: isCurrent ? setupConfig.keyMask : (typeof record.keyMask === 'string' ? record.keyMask : null),
    isCurrent,
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;

  try {
    if (!(await adminGuard(request, response, path))) return;
    if (request.method === 'GET' && path === '/') {
      // A prefill in the query string is parsed exactly like a submitted form, so the
      // page is addressable: a reviewer can open the same prechecked state in a browser,
      // and the run that follows uses the config this page displayed.
      const query = url.searchParams;
      const prefilled = ['mode', 'baseUrl', 'model', 'modelManual', 'apiKeyEnv', 'mockScenario', 'minLevel', 'maxRequests', 'timeoutMs', 'idleTimeoutMs', 'maxResponseBytes', 'scenarios', 'consent', 'runId'].some((key) => query.has(key));
      const config = prefilled ? parseForm(query.toString()) : defaults();
      const { page } = renderDetectV5(config);
      prechecks.set(config.runId, config);
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    if (request.method === 'POST' && path === '/') {
      const config = parseForm(await readBody(request));
      const { view, page } = renderDetectV5(config, { showErrors: true });
      prechecks.set(config.runId, config);
      if (url.searchParams.get('format') === 'json') {
        return send(
          response,
          200,
          'application/json; charset=utf-8',
          JSON.stringify({ runId: config.runId, ready: view.ready, blockers: view.blockers, args: view.args }, null, 2),
        );
      }
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    if (request.method === 'POST' && path === '/api/precheck') {
      const config = parseForm(await readBody(request));
      const { view } = renderD01(config);
      prechecks.set(config.runId, config);
      return send(
        response,
        200,
        'application/json; charset=utf-8',
        JSON.stringify({ runId: config.runId, ready: view.ready, blockers: view.blockers, args: view.args }, null, 2),
      );
    }

    if (request.method === 'POST' && path === '/api/models') {
      const body = new URLSearchParams(await readBody(request));
      // P0-1: the same consent rule as the run form. A page that has not been confirmed gets the
      // `url-policy` answer and the probe sends nothing, rather than probing the address anyway.
      const consent = body.get('consent') === 'on' || body.get('consent') === '1';
      const flags = allowFlagsFor(textOr(body.get('baseUrl')), consent);
      const lookup = await lookupModels({
        baseUrl: body.get('baseUrl'),
        apiKey: body.get('apiKey'),
        allowPrivate: flags.allowPrivate,
        allowRemote: flags.allowRemote,
      });
      // The page turns one class into one human line; the JSON carries the class, never the key.
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(lookup, null, 2));
    }

    if (request.method === 'POST' && path === '/run') {
      const body = new URLSearchParams(await readBody(request));
      const runId = textOr(body.get('runId'));
      const stored = runId === null ? undefined : prechecks.get(runId);
      const parsed = parseForm(body);
      // P0-2: the precheck button sits inside the run form, so this route serves both. A precheck
      // parses, stores and re-renders the same form — including every advanced field — and only
      // `action=run` continues towards a run, so the preview and the run cannot disagree.
      if (body.get('action') === 'precheck') {
        const { view, page } = renderDetectV5(parsed, { showErrors: true });
        prechecks.set(parsed.runId, parsed);
        if (body.get('wantHtml') === '0') {
          return send(
            response,
            200,
            'application/json; charset=utf-8',
            JSON.stringify({ runId: parsed.runId, ready: view.ready, blockers: view.blockers, args: view.args }, null, 2),
          );
        }
        return send(response, 200, 'text/html; charset=utf-8', page);
      }
      const carriesFields = ['baseUrl', 'apiKey', 'model', 'modelManual', 'mode', 'demoRun', 'consent', 'consentField'].some((key) => body.has(key));
      if (stored === undefined && !carriesFields) {
        return send(response, 409, 'text/plain; charset=utf-8', '没有对应的预检记录：请先回到新建检测页重新预检。\n');
      }
      const config = stored === undefined ? parsed : mergeMainFields(stored, parsed, body);
      if (typeof config.keyValue === 'string') secrets.set(config.runId, config.keyValue);
      else secrets.delete(config.runId);
      const existing = runs.get(config.runId);
      if (existing !== undefined && (existing.child !== null || existing.state === 'pending')) {
        return send(response, 409, 'text/plain; charset=utf-8', '这次预检已经启动过，而且还在运行：请回到新建检测页重新预检后再跑一次。\n');
      }
      const { view } = renderD01(config);
      if (!view.ready) {
        // The one-click route reaches here with a form that is not runnable yet: the page comes
        // back with the concrete blockers, which is the "human prompt plus remedy" the first
        // flow owes — and, crucially, nothing was sent anywhere.
        if (carriesFields && body.get('wantHtml') !== '0') {
          const { page } = renderDetectV5(config, { showErrors: true });
          return send(response, 400, 'text/html; charset=utf-8', page);
        }
        return send(response, 400, 'text/plain; charset=utf-8', `尚不能启动：${view.blockers.join('；')}\n`);
      }
      const run = enqueueRun(config);
      return redirect(response, `/run/${run.id}`);
    }

    const runMatch = /^\/run\/([A-Za-z0-9_-]+)$/.exec(path);
    if (request.method === 'GET' && runMatch) {
      const live = runs.get(runMatch[1]) ?? null;
      const record = live === null ? readRunRecord(runMatch[1]) : snapshotOf(live);
      if (record === null) {
        return send(response, 404, 'text/plain; charset=utf-8', '没有这次运行，磁盘上也没有它的记录。\n');
      }
      // R10-3 / §三.3: the run page names the report the same way the result page does — relative
      // to the report root — so the main area never prints an absolute path (the record keeps it).
      const shownRecord =
        typeof record.reportPath === 'string' && record.reportPath !== ''
          ? { ...record, reportPath: shownRecordPath(record.reportPath) }
          : record;
      const page = renderV5RunPage({
        css: CSS,
        runId: runMatch[1],
        state: v5RunState(shownRecord),
        steps: v5StepsForRecord(shownRecord),
        protocols: protocolRowsForRun(shownRecord, protocolsForView(shownRecord, live)),
        // A record read from disk has no live process to poll or to stop, so the page
        // must not offer either; the report link stays usable.
        pollPath: live === null ? '' : `/api/run/${runMatch[1]}`,
        stopPath: live === null ? '' : `/api/run/${runMatch[1]}/stop`,
        reportHref: `/report/${runMatch[1]}`,
        history: live === null,
        failure: typeof shownRecord.lastError === 'string' && shownRecord.lastError !== '' ? shownRecord.lastError : null,
      });
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    const apiRunMatch = /^\/api\/run\/([A-Za-z0-9_-]+)$/.exec(path);
    if (request.method === 'GET' && apiRunMatch) {
      const live = runs.get(apiRunMatch[1]) ?? null;
      const record = live === null ? readRunRecord(apiRunMatch[1]) : { ...snapshotOf(live), live: true };
      if (record === null) return send(response, 404, 'application/json; charset=utf-8', '{"error":"unknown run"}');
      return send(
        response,
        200,
        'application/json; charset=utf-8',
        JSON.stringify(
          { ...record, v5State: v5RunState(record), steps: v5StepsForRecord(record), protocols: protocolsForView(record, live) },
          null,
          2,
        ),
      );
    }

    const stopMatch = /^\/api\/run\/([A-Za-z0-9_-]+)\/stop$/.exec(path);
    if (request.method === 'POST' && stopMatch) {
      const run = runs.get(stopMatch[1]);
      if (!run) {
        const record = readRunRecord(stopMatch[1]);
        return record === null
          ? send(response, 404, 'text/plain; charset=utf-8', '没有这次运行。\n')
          : send(response, 409, 'text/plain; charset=utf-8', '这次运行已经结束（历史记录），不能停止。\n');
      }
      stopRun(run);
      return redirect(response, `/run/${run.id}`);
    }

    const verifyExportMatch = /^\/report\/([A-Za-z0-9_-]+)\/export\.(json|md)$/.exec(path);
    if (request.method === 'GET' && verifyExportMatch) {
      const record = readVerifyRecord(verifyExportMatch[1]);
      if (record === null) {
        return send(response, 404, 'text/plain; charset=utf-8', '没有这条接入验证记录。\n');
      }
      // The export is for this record, so it is built against the configuration the record was
      // produced under (kept in the record itself), not the configuration saved right now.
      const evidence = buildSetupEvidence({ config: configFromVerifyRecord(record), records: [record], generatedAt: now() });
      if (verifyExportMatch[2] === 'json') {
        return send(response, 200, 'application/json; charset=utf-8', `${JSON.stringify(evidence, null, 2)}\n`);
      }
      return send(
        response,
        200,
        'text/markdown; charset=utf-8',
        renderSetupEvidenceMarkdown(evidence, { configLabel: '所选配置', stateLabel: '状态' }),
      );
    }

    const reportMatch = /^\/report\/([A-Za-z0-9_-]+)$/.exec(path);
    if (request.method === 'GET' && reportMatch) {
      const verifyPage = renderVerifyPage(reportMatch[1]);
      if (verifyPage !== null) {
        return send(response, 200, 'text/html; charset=utf-8', verifyPage);
      }
      const live = runs.get(reportMatch[1]) ?? null;
      const record = live === null ? readRunRecord(reportMatch[1]) : snapshotOf(live);
      if (record === null || typeof record.reportPath !== 'string' || !existsSync(record.reportPath)) {
        return send(response, 404, 'text/plain; charset=utf-8', '这次运行还没有报告。\n');
      }
      const report = JSON.parse(readFileSync(record.reportPath, 'utf8'));
      const liveConfig = configViewFor(live, record);
      const probes = protocolsForView(record, live);
      const model = buildV5Result({
        report,
        runState: record.state,
        config: liveConfig,
        reportPath: shownRecordPath(record.reportPath),
        protocols: probes,
      });
      // 0.7.1 DEF-1: while a live probe is still running, the page keeps asking the run how it
      // went and reloads once the probes settle; a record read from disk never polls.
      const pending = live !== null && (probes.chat.status === 'running' || probes.messages.status === 'running');
      const page = renderV5ResultPage(model, {
        css: CSS,
        runId: reportMatch[1],
        pollPath: pending ? `/api/run/${reportMatch[1]}` : '',
      });
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    if (request.method === 'GET' && (path === '/history' || path === '/history/')) {
      return send(response, 200, 'text/html; charset=utf-8', renderV5HistoryPage(historyRowsFor(), { css: CSS }));
    }

    if (request.method === 'POST' && path === '/history/rerun') {
      const body = new URLSearchParams(await readBody(request));
      const oldId = textOr(body.get('runId'));
      const record = oldId === null ? null : readRunRecord(oldId);
      const cfg = record !== null && record.mode === 'mock' && record.config !== null ? record.config : null;
      if (record === null || cfg === null || typeof cfg.mockScenario !== 'string') {
        return send(response, 400, 'text/plain; charset=utf-8', '只有模拟记录可以一键重新验证；真实检测需要重新填写地址和 Key。\n');
      }
      const config = {
        ...defaults(),
        runId: randomUUID().slice(0, 8),
        mode: 'mock',
        scenarios: Array.isArray(cfg.scenarios) ? cfg.scenarios : [],
        mockScenario: cfg.mockScenario,
        maxRequests: cfg.limits?.maxRequests ?? null,
        timeoutMs: cfg.limits?.timeoutMs ?? null,
        idleTimeoutMs: cfg.limits?.idleTimeoutMs ?? null,
        maxResponseBytes: cfg.limits?.maxResponseBytes ?? null,
        minLevel: typeof cfg.minLevel === 'string' ? cfg.minLevel : null,
        modelManual: typeof cfg.modelManual === 'string' ? cfg.modelManual : null,
      };
      const { view } = renderD01(config);
      if (!view.ready) {
        return send(response, 400, 'text/plain; charset=utf-8', `尚不能启动：${view.blockers.join('；')}\n`);
      }
      const run = enqueueRun(config);
      return redirect(response, `/run/${run.id}`);
    }

    if (request.method === 'GET' && (path === '/history/export.json' || path === '/history/export.md')) {
      const report = buildHistoryReport(
        historyRowsFor().map((row) => row.entry),
        now(),
      );
      if (path.endsWith('.json')) {
        return send(response, 200, 'application/json; charset=utf-8', `${JSON.stringify(report, null, 2)}\n`);
      }
      return send(response, 200, 'text/markdown; charset=utf-8', renderHistoryReportMarkdown(report));
    }

    if (request.method === 'GET' && (path === '/setup' || path === '/setup/')) {
      return send(response, 200, 'text/html; charset=utf-8', renderSetupPage().page);
    }

    if (request.method === 'GET' && (path === '/setup/export.json' || path === '/setup/export.md')) {
      const evidence = setupEvidenceFor(setupConfig);
      if (path.endsWith('.json')) {
        return send(response, 200, 'application/json; charset=utf-8', `${JSON.stringify(evidence, null, 2)}\n`);
      }
      return send(response, 200, 'text/markdown; charset=utf-8', renderSetupEvidenceMarkdown(evidence));
    }

    if (request.method === 'GET' && path === '/api/setup') {
      const state = deriveSetupState(setupConfig, setupRecords());
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ state }, null, 2));
    }

    if (request.method === 'POST' && path === '/api/setup/models') {
      let payload = {};
      try {
        const raw = await readBody(request);
        payload = raw === '' ? {} : JSON.parse(raw);
      } catch {
        payload = {};
      }
      const normalized = normalizeBaseUrlInput(textOr(payload?.baseUrl) ?? setupConfig?.baseUrl ?? null);
      if (!normalized.ok) {
        return send(
          response,
          200,
          'application/json; charset=utf-8',
          JSON.stringify({ state: 'failed', models: [], reasonClass: 'url', reasonText: normalized.error }, null, 2),
        );
      }
      const typedKey = textOr(payload?.apiKey);
      // A1: never borrow the saved key for a target other than the one it was saved for.
      const key = typedKey ?? savedKeyForTarget(normalized.value);
      const flags = allowFlagsFor(normalized.value, true);
      const lookup = await lookupModels({
        baseUrl: normalized.value,
        apiKey: key,
        allowPrivate: flags.allowPrivate,
        allowRemote: flags.allowRemote,
      });
      return send(
        response,
        200,
        'application/json; charset=utf-8',
        JSON.stringify(
          {
            state: lookup.state,
            models: lookup.models ?? [],
            reasonClass: lookup.reasonClass ?? null,
            reasonText: lookup.reasonText ?? null,
          },
          null,
          2,
        ),
      );
    }

    if (request.method === 'POST' && (path === '/setup/save' || path === '/setup/verify')) {
      const body = new URLSearchParams(await readBody(request));
      const wantsVerify = path === '/setup/verify';
      if (body.get('useSaved') === '1') {
        // Retry with the configuration that is saved right now: a field the operator edited in the
        // form is not part of this path — 验证接入 saves the edited fields first and then verifies.
        if (setupConfig === null || !hasUsableSavedKey() || setupKey === null) {
          return send(
            response,
            200,
            'text/html; charset=utf-8',
            renderSetupPage({ notice: '这份配置的 Key 不在内存里了（服务重启过）：重新填写 Key 后再验证。' }).page,
          );
        }
        // A1: `useSaved` must not be mixed with fields that name a different target or key.
        const conflicting = ['baseUrl', 'model', 'apiKey'].some((field) => {
          const value = textOr(body.get(field));
          if (value === null) return false;
          if (field === 'apiKey') return keyFingerprintOf(value) !== setupConfig.keyFingerprint;
          if (field === 'model') return value !== setupConfig.model;
          return !sameSetupTarget(setupConfig.baseUrl, value);
        });
        if (conflicting) {
          return send(
            response,
            409,
            'text/html; charset=utf-8',
            renderSetupPage({ notice: '这次重试带了与已保存配置不同的地址、模型或 Key：要么只点重试，要么完整填写新配置。' }).page,
          );
        }
        if (startSetupVerify(setupConfig, setupKey) === null) {
          return send(
            response,
            400,
            'text/html; charset=utf-8',
            renderSetupPage({ notice: '已保存的 Key 与配置不匹配，不能用于这次验证：请重新填写 Key。' }).page,
          );
        }
        return redirect(response, '/setup');
      }
      const saved = saveSetupFromBody(body);
      if (!saved.ok) {
        return send(
          response,
          400,
          'text/html; charset=utf-8',
          renderSetupPage({
            errors: saved.errors,
            // The address is echoed back so the operator can correct it, but never with the part
            // that was just refused for being sensitive.
            values: { baseUrl: safeDisplayBaseUrl(textOr(body.get('baseUrl')) ?? ''), model: textOr(body.get('model')) ?? '' },
          }).page,
        );
      }
      if (wantsVerify && startSetupVerify(saved.config, saved.key) === null) {
        return send(
          response,
          400,
          'text/html; charset=utf-8',
          renderSetupPage({ notice: '配置与 Key 不匹配，不能开始验证：请重新检查后再试。' }).page,
        );
      }
      return redirect(response, '/setup');
    }

    const initMatch = /^\/init\/([A-Za-z0-9_-]+)$/.exec(path);
    if (request.method === 'GET' && initMatch) {
      const view = renderInitView(initMatch[1]);
      return send(response, view.ctxOk ? 200 : 404, 'text/html; charset=utf-8', view.page);
    }

    const initApplyMatch = /^\/init\/([A-Za-z0-9_-]+)\/apply$/.exec(path);
    if (request.method === 'POST' && initApplyMatch) {
      const runId = initApplyMatch[1];
      const body = new URLSearchParams(await readBody(request));
      const wantsJson = String(request.headers.accept ?? '').includes('application/json');
      const refuse = (status, code, message, view) => {
        response.setHeader('x-codex-compat-error', code);
        if (wantsJson) {
          return send(response, status, 'application/json; charset=utf-8', JSON.stringify({ ok: false, code, message }, null, 2));
        }
        return send(response, status, 'text/html; charset=utf-8', view?.page ?? `${message}\n`);
      };
      // A confirmation must name the preview it confirms. Without that handle the server cannot
      // tell which plan the operator saw, so it never rebuilds one and applies it on their behalf.
      const token = body.get('planToken');
      if (token === null || token.trim() === '') {
        const view = renderInitView(runId, { error: '这次提交没有带预览标识：请重新预览并确认差异后再写入。' });
        return refuse(view.ctxOk ? 400 : 404, view.ctxOk ? 'PLAN_TOKEN_MISSING' : 'NOT_FOUND', '缺少预览标识 planToken。', view);
      }
      const payload = readInitPlanToken(token.trim());
      if (payload === null) {
        const view = renderInitView(runId, { error: '预览标识无效或被改动过：请重新预览并确认差异后再写入。' });
        return refuse(view.ctxOk ? 400 : 404, view.ctxOk ? 'PLAN_TOKEN_INVALID' : 'NOT_FOUND', '预览标识无效。', view);
      }
      const currentTarget = resolveCodexConfigPath();
      if (payload.runId !== runId || payload.route !== `/init/${runId}/apply` || payload.targetPath !== currentTarget.path) {
        const view = renderInitView(runId, { error: '这份预览标识属于另一次运行或另一个目标文件，不能在这次提交里使用。' });
        return refuse(view.ctxOk ? 400 : 404, view.ctxOk ? 'PLAN_ROUTE_MISMATCH' : 'NOT_FOUND', '预览标识与这次提交不匹配。', view);
      }
      if (Date.now() - payload.iat > INIT_PLAN_TTL_MS) {
        const view = renderInitView(runId, { error: '这份预览已经过期：请重新预览并确认差异后再写入。' });
        return refuse(view.ctxOk ? 409 : 404, view.ctxOk ? 'PLAN_EXPIRED' : 'NOT_FOUND', '预览已过期。', view);
      }
      // Rebuild the plan from current state (P1). The confirmed plan (P0) is identified by the
      // fingerprint inside the signed token; it is never rebuilt and compared against itself.
      const view = renderInitView(runId);
      if (!view.ctxOk) return refuse(404, 'NOT_FOUND', '没有这次运行。', view);
      if (!view.planOk) {
        return refuse(409, 'STALE_PLAN', '当前状态已经无法生成配置计划。', renderInitView(runId, { stale: true }));
      }
      if (fingerprintCodexInitPlan(view.plan) !== payload.plan) {
        const refreshed = renderInitView(runId, { stale: true });
        return refuse(409, 'STALE_PLAN', '配置或运行在预览之后变了：这次没有写入。请重新预览再确认。', refreshed);
      }
      // P1 equals P0 on every field that decides the write, so applying P1 applies the confirmed
      // plan. This handler runs check and apply without yielding; a second request for the same
      // token resumes afterwards, rebuilds P1 against the new file and is refused as stale.
      const applied = applyCodexInit(view.plan);
      if (!applied.ok) {
        if (applied.stale === true) {
          const refreshed = renderInitView(runId, { stale: true });
          return refuse(409, 'STALE_PLAN', '配置文件在预览之后被别的程序修改了：这次没有写入。', refreshed);
        }
        const failed = renderInitView(runId, { error: applied.error });
        return refuse(500, 'APPLY_FAILED', applied.error, failed);
      }
      if (wantsJson) {
        return send(
          response,
          200,
          'application/json; charset=utf-8',
          JSON.stringify(
            { ok: true, code: 'APPLIED', wrote: applied.wrote, backupName: applied.backupName, adds: applied.adds, removes: applied.removes },
            null,
            2,
          ),
        );
      }
      const page = renderV5InitPage({
        css: CSS,
        runId,
        targetDisplay: view.ctx.target.display,
        plan: view.plan,
        planToken: null,
        applied: { wrote: applied.wrote, backupName: applied.backupName, adds: applied.adds, removes: applied.removes },
        stale: false,
        verify: null,
        error: null,
      });
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    const initVerifyMatch = /^\/init\/([A-Za-z0-9_-]+)\/verify$/.exec(path);
    if (request.method === 'POST' && initVerifyMatch) {
      const runId = initVerifyMatch[1];
      const body = new URLSearchParams(await readBody(request));
      const view = renderInitView(runId);
      if (!view.ctxOk) return send(response, 404, 'text/html; charset=utf-8', view.page);
      if (!view.planOk) return send(response, 400, 'text/html; charset=utf-8', view.page);
      const verify = await verifyCodexConfig({
        configPath: view.ctx.target.path,
        apiKey: textOr(body.get('apiKey')),
        env: process.env,
        consent: body.get('consent') === '1' || body.get('consent') === 'on',
      });
      const page = renderV5InitPage({
        css: CSS,
        runId,
        targetDisplay: view.ctx.target.display,
        plan: view.plan,
        planToken: view.token,
        applied: null,
        stale: false,
        verify,
        error: null,
      });
      return send(response, 200, 'text/html; charset=utf-8', page);
    }

    if (request.method === 'GET' && (path === '/my-api' || path === '/my-api/')) {
      return send(response, 200, 'text/html; charset=utf-8', renderV5EmptyPage('my-api', CSS));
    }

    if (request.method === 'GET' && (path === '/messages' || path === '/messages/')) {
      return send(response, 200, 'text/html; charset=utf-8', renderV5EmptyPage('messages', CSS));
    }

    if (request.method === 'GET' && (path === '/runs' || path === '/runs/')) {
      const { runs: list, unreadable } = listRuns();
      return send(response, 200, 'text/html; charset=utf-8', renderRunsPage(list, unreadable));
    }

    if (request.method === 'GET' && path === '/api/runs') {
      const { runs: list, unreadable } = listRuns();
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ unreadable, runs: list }, null, 2));
    }

    if (request.method === 'GET' && (path === '/d03' || path === '/d03/')) {
      const file = join(D03_PAGE_DIR, 'index.html');
      return existsSync(file)
        ? send(response, 200, 'text/html; charset=utf-8', readFileSync(file, 'utf8'))
        : send(response, 404, 'text/plain; charset=utf-8', '阶段1 页面尚未构建：先跑 npm run build:gui。\n');
    }

    if (request.method === 'GET' && (path === '/r02' || path === '/r02/')) {
      return send(response, 200, 'text/html; charset=utf-8', renderR02Page(buildR02View(workflowState), { css: CSS, homeHref: '/', opsPath: '/api/r02/op', live: true }));
    }

    if (request.method === 'GET' && (path === '/r03' || path === '/r03/')) {
      return send(response, 200, 'text/html; charset=utf-8', renderR03Page(buildR03View(workflowState), { css: CSS, homeHref: '/', opsPath: '/api/r02/op', live: true }));
    }

    if (request.method === 'POST' && path === '/api/r02/op') {
      const form = new URLSearchParams(await readBody(request));
      const op = form.get('op');
      if (op === 'preview') {
        workflowState = touchWorkflow(previewWorkflow(workflowState));
      } else if (op === 'edit') {
        workflowState = touchWorkflow(
          editPreviewWorkflow(
            workflowState,
            wholeNumberOrNull(form.get('frames')) ?? workflowState.frames.framedPreview,
            '手动调整了加框帧数',
          ),
        );
      } else if (op === 'confirm') {
        // A2: the UI disables 确认 while the privacy blockers are open, but the API used to
        // check only the stage, so a direct POST could confirm behind the UI's back. The
        // handler now asks the same view the page renders, and refuses when it is blocked.
        const view = buildR02View(workflowState);
        if (!view.confirmable) {
          workflowState = { ...workflowState, refused: `确认被拒绝：${view.confirmBlockers.join('；')}` };
          return send(response, 409, 'text/plain; charset=utf-8', `${workflowState.refused}\n`);
        } else if (workflowState.stage !== 'previewed') {
          workflowState = { ...workflowState, refused: '任务不在"等待确认"状态：确认被拒绝' };
          return send(response, 409, 'text/plain; charset=utf-8', `${workflowState.refused}\n`);
        } else {
          workflowState = {
            ...workflowState,
            stage: 'confirmed',
            refused: null,
            confirmation: {
              ...workflowState.confirmation,
              at: new Date().toISOString(),
              fingerprint: workflowState.confirmation.currentFingerprint,
              valid: true,
              note: '确认对应的就是当前内容（演示记录：真实外发链路的验收在阶段 5）',
            },
          };
        }
      } else if (op === 'cancel') {
        workflowState = touchWorkflow(cancelWorkflow(workflowState, '操作员取消'));
      } else {
        return send(response, 400, 'text/plain; charset=utf-8', '未知的操作。\n');
      }
      return redirect(response, op === 'cancel' ? '/r03' : '/r02');
    }

    if (request.method === 'GET' && (path === '/r06' || path === '/r06/')) {
      const fixture = JSON.parse(readFileSync(R06_EVIDENCE_FILE, 'utf8'));
      const view = buildR06View({ ...fixture, exportRunner: r06ExportRunner() });
      return send(
        response,
        200,
        'text/html; charset=utf-8',
        renderR06Page(view, { css: CSS, homeHref: '/', live: true }),
      );
    }

    if (request.method === 'POST' && path === '/api/r06/export') {
      const form = new URLSearchParams(await readBody(request));
      const runner = r06ExportRunner();
      if (form.get('confirm') !== 'on') {
        return send(response, 400, 'text/plain; charset=utf-8', '没有勾选确认：未执行导出。\n');
      }
      if (!runner.configured) {
        return send(response, 409, 'text/plain; charset=utf-8', '未配置导出执行端：拒绝执行，也不会报告成功。\n');
      }
      const format = (form.get('format') ?? '').trim();
      if (!['md', 'html', 'pdf', 'zip'].includes(format)) {
        return send(response, 400, 'text/plain; charset=utf-8', '未知的导出格式。\n');
      }
      const sample = process.env.REC2SOP_EXPORT_SAMPLE ?? '';
      const before = treeSize(sample);
      const outDir = reportPathArg(`r06-export-${randomUUID().slice(0, 8)}`);
      mkdirSync(outDir, { recursive: true });
      const outFile = join(outDir, `sop.${format}`);
      const result = await new Promise((resolvePromise) => {
        const child = spawn(process.env.REC2SOP_PYTHON ?? '', ['-m', 'rec2sop', 'export', '--format', format, '-o', outFile, sample], {
          cwd: process.env.REC2SOP_ROOT ?? REPO,
          windowsHide: true,
        });
        let stderrText = '';
        child.stdout.on('data', () => {
          // A4: the CLI prints a JSON line naming the file it wrote; the result page reads that
          // file itself, so stdout is not accumulated here.
        });
        child.stderr.on('data', (chunk) => {
          stderrText += chunk;
        });
        child.on('error', (error) => resolvePromise({ code: -1, stderrText: `${stderrText}${error.message}` }));
        child.on('close', (code) => resolvePromise({ code: code ?? -1, stderrText }));
      });
      const after = treeSize(sample);
      const exists = existsSync(outFile);
      const size = exists ? readFileSync(outFile).length : 0;
      const hash = exists ? sha256Of(outFile) : '未提供（没有产出文件）';
      const rows = [
        ['导出对象', 'sample SOP 目录（' + sample + '）'],
        ['格式与范围', `本次只导出 ${format} 一种格式`],
        ['导出后的处理', '写入下面的文件；源 SOP 目录不做改动（下面给出前后文件数与字节数）'],
      ];
      const body = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>导出结果 · codex-compat</title>
<style>${CSS}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>导出结果</h2>
    <p class="source-line">三行确认（提交前在导出确认页可见）：</p>
  </header>
  <section class="panel">
    <ol class="confirm-lines">${rows.map((row) => `<li><strong>${row[0]}</strong>：${row[1]}</li>`).join('')}</ol>
    <p class="note">执行端：${runner.display}</p>
    <p class="note">退出码：${result.code}${result.code === 0 ? '' : '（未成功：下面是 CLI 自己的输出，页面不做成功判断）'}</p>
    <p class="note">产出文件：${exists ? relative(REPO, outFile).replaceAll('\\\\', '/') : '未产出'}</p>
    <p class="note">大小：${exists ? size + ' B' : '未提供'}</p>
    <p class="note">sha256：${hash}</p>
    <p class="note">源 SOP 目录：导出前 ${before.files} 文件 / ${before.bytes} 字节 → 导出后 ${after.files} 文件 / ${after.bytes} 字节${before.files === after.files && before.bytes === after.bytes ? '（未改动）' : '（发生变化，请人工核对）'}</p>
    ${result.stderrText.trim() === '' ? '' : `<p class="note">CLI stderr：<span class="mono">${result.stderrText.trim().slice(0, 600)}</span></p>`}
    <div class="action-bar"><a class="link" href="/r06">回到导出确认</a><a class="link" href="/">回到新建检测</a></div>
  </section>
</div>
</body>
</html>
`;
      return send(response, 200, 'text/html; charset=utf-8', body);
    }

    if (request.method === 'GET' && (path === '/r04' || path === '/r04/')) {
      const r04Query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams;
      const session = currentR04(r04Query.get('sample'));
      const view = session.doc.view(new Date().toISOString());
      const samples = r04Samples().map((sample) => ({
        key: sample.key,
        label: sample.label,
        selected: sample.key === session.key,
      }));
      return send(
        response,
        200,
        'text/html; charset=utf-8',
        renderR04Page(view, { css: CSS, homeHref: '/', live: true, samples }),
      );
    }

    if (request.method === 'POST' && path === '/api/r04/op') {
      const form = new URLSearchParams(await readBody(request));
      const op = form.get('op');
      const session = currentR04(form.get('sample'));
      const position = wholeNumberOrNull(form.get('at'));
      if (op === 'add') {
        // A3: the page can add a step now, not only move and delete one. `R04StepInput` carries
        // the whole step shape — the model reads every field — so a new step is written out in
        // full, as 待核验 with no reasons, rather than left partially filled.
        const frameIndex = wholeNumberOrNull(form.get('frame'));
        const frameId = (form.get('frame_id') ?? '').trim();
        const timestampSeconds = numberOr(form.get('timestamp_s'));
        session.doc.addStep(
          {
            title: (form.get('title') ?? '').trim(),
            detail: (form.get('detail') ?? '').trim(),
            frameIndex,
            rawFrameIndex: frameIndex,
            click: (form.get('click') ?? '').trim() === '' ? null : (form.get('click') ?? '').trim(),
            timestampSeconds,
            evidence:
              frameIndex === null
                ? null
                : {
                    kind: 'keyframe',
                    frameIndex,
                    frameId: frameId === '' ? null : frameId,
                    timestampSeconds,
                    source: 'manual',
                    legacyFields: [],
                  },
            status: 'pending',
            statusReasons: [],
          },
          wholeNumberOrNull(form.get('at')) ?? undefined,
        );
      } else if (op === 'move') {
        session.doc.moveStep(wholeNumberOrNull(form.get('from')) ?? 0, wholeNumberOrNull(form.get('to')) ?? 0);
      } else if (op === 'delete') {
        session.doc.deleteStep(position ?? 0);
      } else if (op === 'undo') {
        session.doc.undo();
      } else if (op === 'redo') {
        session.doc.redo();
      } else if (op === 'edit') {
        session.doc.updateStep(position ?? 0, {
          title: form.get('title') ?? '',
          detail: form.get('detail') ?? '',
        });
      } else if (op === 'rebind') {
        const frameIndex = wholeNumberOrNull(form.get('frame'));
        const frameId = (form.get('frame_id') ?? '').trim();
        session.doc.rebindEvidence(
          position ?? 0,
          frameIndex === null && frameId === ''
            ? null
            : {
                kind: (form.get('kind') ?? 'keyframe').trim() === '' ? 'keyframe' : (form.get('kind') ?? 'keyframe').trim(),
                frameIndex,
                frameId: frameId === '' ? null : frameId,
                timestampSeconds: numberOr(form.get('timestamp_s')),
                source: (form.get('source') ?? 'scene').trim() === '' ? null : (form.get('source') ?? 'scene').trim(),
                legacyFields: [],
              },
        );
      } else {
        return send(response, 400, 'text/plain; charset=utf-8', '未知的编辑操作。\n');
      }
      return redirect(response, `/r04?sample=${session.key}`);
    }

    if (request.method === 'GET' && (path === '/projects' || path === '/projects/')) {
      const view = buildR01View({ ...readProjectsSnapshot(), now: new Date().toISOString() });
      return send(
        response,
        200,
        'text/html; charset=utf-8',
        renderR01Page(view, { css: CSS, homeHref: '/', live: true }),
      );
    }

    if (request.method === 'GET' && (path === '/d04' || path === '/d04/')) {
      const url = new URL(request.url ?? '/d04', 'http://127.0.0.1');
      const { entries, unreadable } = d04HistoryEntries();
      const latestPrecheck = [...prechecks.values()].at(-1) ?? null;
      const view = buildD04View({
        entries,
        currentConfig: latestPrecheck === null ? null : d01ConfigSnapshot(latestPrecheck),
        unreadableCount: unreadable,
        now: new Date().toISOString(),
      });
      const selected = selectedEntry(view, textOr(url.searchParams.get('run')));
      return send(
        response,
        200,
        'text/html; charset=utf-8',
        renderD04Page(view, { css: CSS, homeHref: '/', selected, live: true }),
      );
    }

    return send(response, 404, 'text/plain; charset=utf-8', '没有这个路径。\n');
  } catch (error) {
    return send(response, 500, 'text/plain; charset=utf-8', `${error instanceof Error ? error.message : String(error)}\n`);
  }
});

/**
 * M12: the port may already be taken. The documented behaviour is to keep going on a free
 * port and say so in words — a run that silently moved ports would be worse than one that
 * explains itself, and dying with EADDRINUSE would break "one command and a link".
 * `GUI_PORT=` still comes first: that is the machine-readable line callers parse.
 *
 * Both printing guards exist because of a measured Windows behaviour: when the requested
 * port is occupied, `listen(PORT)` reports the conflict through 'error' *and* the queued
 * listen callback still runs, so the announcement happened twice with the same port in it
 * (`node dist/gui/server.js --port 4599` while another process held 4599 printed the whole
 * block twice). The port block prints once; the "moved" sentence prints once, after it.
 */
let requestedPort = PORT;
let announced = false;
let moveExplained = false;

function started(movedFrom) {
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : requestedPort;
  activePort = port;
  if (!announced) {
    announced = true;
    process.stdout.write(`GUI_PORT=${port}\n`);
    process.stdout.write(`在本机浏览器打开：http://127.0.0.1:${port}/   （只绑定回环地址，按 Ctrl+C 退出）\n`);
    process.stdout.write(`GUI ready: http://127.0.0.1:${port}/  (reports in ${REPORT_ROOT})\n`);
  }
  if (movedFrom !== null && !moveExplained) {
    moveExplained = true;
    process.stdout.write(`端口 ${movedFrom} 已被占用，本次改用 ${port}（换端口只影响这一次会话）。\n`);
  }
}

server.on('error', (error) => {
  if (error !== null && typeof error === 'object' && error.code === 'EADDRINUSE' && requestedPort !== 0) {
    const taken = requestedPort;
    requestedPort = 0;
    server.listen(0, '127.0.0.1', () => started(taken));
    return;
  }
  process.stderr.write(`GUI 无法启动：${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

server.listen(PORT, '127.0.0.1', () => started(null));
