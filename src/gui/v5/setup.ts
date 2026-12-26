/**
 * 0.8: the setup wizard's data model — one saved configuration (address, model, key
 * fingerprint) and one verification record per attempt.
 *
 * The five words are shared by the conclusion block, the history page, the evidence export
 * and the acceptance matrix, so none of them decides a state on its own:
 *   待验证 unvalidated — this configuration has no verification result yet
 *   验证中 running     — a verification was started and is still in flight
 *   通过   passed      — the check actually ran and succeeded
 *   失败   failed      — the check actually ran and failed
 *   未知   unknown     — a history record is missing the evidence this item would need; a
 *                       record that only self-reports `ok: true` without its checks is 未知
 *                       too, never 通过
 *
 * Nothing here touches the network or the disk, and the key value never enters the model:
 * only its mask and a one-way fingerprint are kept.
 */
import { createHash } from 'node:crypto';

export type SetupStatusWord = 'unvalidated' | 'running' | 'passed' | 'failed' | 'unknown';
export type CheckStatusWord = 'passed' | 'failed' | 'unvalidated' | 'unknown' | 'running';
export type SetupCheckId = 'config' | 'connect' | 'auth' | 'model';

export const CHECK_LABELS: Record<SetupCheckId, string> = {
  config: '配置校验',
  connect: '连通',
  auth: '认证',
  model: '模型',
};

export const CHECK_ORDER: SetupCheckId[] = ['config', 'connect', 'auth', 'model'];

const CHECK_WORDS: Record<CheckStatusWord, string> = {
  passed: '通过',
  failed: '失败',
  unvalidated: '待验证',
  unknown: '未知',
  running: '验证中',
};

const STATE_WORDS: Record<SetupStatusWord, string> = {
  unvalidated: '待验证',
  running: '验证中',
  passed: '通过',
  failed: '失败',
  unknown: '未知',
};

export function checkWord(status: CheckStatusWord): string {
  return CHECK_WORDS[status];
}

export function stateWord(word: SetupStatusWord): string {
  return STATE_WORDS[word];
}

/** The saved configuration. The key value itself is never part of this object. */
export interface SetupConfig {
  configId: string;
  baseUrl: string;
  model: string;
  keyMask: string;
  keyFingerprint: string;
  updatedAt: string | null;
  lastAttemptId: string | null;
}

export interface SetupCheck {
  id: SetupCheckId;
  label: string;
  status: CheckStatusWord;
  word: string;
  detail: string | null;
}

/** The subset of a stored verification record this module reads. Unknown fields are tolerated. */
export interface VerifyRecord {
  runId: string;
  state: string;
  startedAt: string | null;
  endedAt: string | null;
  configId: string | null;
  ok: boolean | null;
  failureStage: string | null;
  headline: string | null;
  detail: string | null;
  verifyKind?: string | null;
  status?: number | null;
  model?: string | null;
  keyMask?: string | null;
  /** The configuration identity the record was written under; older records may lack these. */
  baseUrl?: string | null;
  keyFingerprint?: string | null;
  config?: { baseUrl?: string | null; model?: string | null } | null;
  source?: string | null;
  error?: string | null;
  entry?: string | null;
  checks?: Array<{ id: string; status: string; detail?: string | null }>;
}

export interface SetupState {
  word: SetupStatusWord;
  /** 待验证 / 验证中 / 通过 / 失败 */
  label: string;
  headline: string;
  detail: string | null;
  failureStage: string | null;
  checks: SetupCheck[];
  attemptId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  progress: string | null;
  /** What the first screen offers: enter the wizard, retry, wait, or nothing (a result exists). */
  primary: 'wizard' | 'retry' | 'wait' | 'result';
  primaryLabel: string;
}

// ---------------------------------------------------------------------------
// configuration identity
// ---------------------------------------------------------------------------

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.length < 8) return '••••••••';
  const prefix = trimmed.startsWith('sk-') ? 'sk-' : '';
  return `${prefix}••••••••${trimmed.slice(-2)}`;
}

/** One-way fingerprint of a key: enough to tell two keys apart, never enough to recover one. */
export function keyFingerprintOf(key: string): string {
  return createHash('sha256').update(`codex-compat-gui-key-v1\u0000${key}`).digest('hex').slice(0, 16);
}

export function configIdOf(baseUrl: string, model: string, keyFingerprint: string): string {
  const digest = createHash('sha256').update(`${baseUrl}\u0000${model}\u0000${keyFingerprint}`).digest('hex');
  return `cfg-${digest.slice(0, 8)}`;
}

export interface NormalizedBaseUrl {
  ok: true;
  value: string;
  /** True when the host is a loopback address — used to label the evidence source, not a verdict. */
  loopback: boolean;
}

export interface BaseUrlError {
  ok: false;
  error: string;
}

/**
 * An address safe to show or write into an export: credentials, query string and fragment are
 * dropped. Records written by older builds may still carry them; those records are kept as they
 * are on disk, but nothing that leaves the tool prints the sensitive part again.
 */
export function safeDisplayBaseUrl(raw: string | null | undefined): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value === '') return '';
  try {
    const parsed = new URL(value);
    if (parsed.username === '' && parsed.password === '' && parsed.search === '' && parsed.hash === '') return value;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return (value.split(/[?#]/)[0] ?? value).replace(/^[^/@]*@/, '').replace(/\/+$/, '');
  }
}

/** The address as the wizard stores it: trimmed, no credentials, no trailing slash. */
export function normalizeBaseUrlInput(raw: string | null | undefined): NormalizedBaseUrl | BaseUrlError {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed === '') return { ok: false, error: '请填写 API 地址（http:// 或 https:// 开头）。' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '地址不是合法的 URL：请写成 http://主机:端口/路径 的形式。' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '地址只支持 http:// 或 https://。' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: '地址里带有用户名或密码：把凭据从地址里去掉，改填在 Key 一栏。' };
  }
  if (parsed.search !== '' || parsed.hash !== '' || /[?#]/.test(trimmed)) {
    return { ok: false, error: '地址不能带查询串（?…）或片段（#…）：请只写到接口的基础路径（例如 https://网关.example/v1）。' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const loopback =
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host.startsWith('127.');
  const value = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  return { ok: true, value: value.endsWith('/') ? value.slice(0, -1) : value, loopback };
}

/**
 * The identity a saved key is bound to: scheme, host as written, effective port and base path.
 * A trailing slash is the only thing normalization drops, so `http://h:8/v1/` and
 * `http://h:8/v1` are the same target, while another host name, another port, another
 * scheme or another base path never is.
 */
export interface SetupTargetIdentity {
  value: string;
  origin: string;
  hostname: string;
  port: string;
  scheme: 'http' | 'https';
  basePath: string;
}

export function setupTargetIdentity(raw: string | null | undefined): SetupTargetIdentity | null {
  const normalized = normalizeBaseUrlInput(raw);
  if (!normalized.ok) return null;
  const parsed = new URL(normalized.value);
  return {
    value: normalized.value,
    origin: parsed.origin,
    hostname: parsed.hostname,
    port: parsed.port,
    scheme: parsed.protocol === 'https:' ? 'https' : 'http',
    basePath: parsed.pathname,
  };
}

/** True only when both addresses are valid and normalize to the very same target. */
export function sameSetupTarget(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = setupTargetIdentity(a);
  const right = setupTargetIdentity(b);
  return left !== null && right !== null && left.value === right.value;
}

export interface SetupFormInput {
  baseUrl: string | null | undefined;
  model: string | null | undefined;
  apiKey: string | null | undefined;
  /** Whether a key value is held for the saved configuration (kept in memory only). */
  hasSavedKey: boolean;
}

export interface SetupFormErrors {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export type SetupFormResult =
  | { ok: true; baseUrl: string; model: string; loopback: boolean; key: string | null }
  | { ok: false; errors: SetupFormErrors };

/**
 * Validate the three fields. An empty key field means "keep the saved key" and is only an
 * error when there is no saved key to keep — the masked placeholder is never an input value.
 */
export function validateSetupInput(input: SetupFormInput): SetupFormResult {
  const errors: SetupFormErrors = {};
  const url = normalizeBaseUrlInput(input.baseUrl);
  if (!url.ok) errors.baseUrl = url.error;
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (model === '') errors.model = '请填写模型名：可以点「读取模型列表」选择，也可以直接手填。';
  else if (model.includes('\n') || model.includes('\r')) errors.model = '模型名里不能有换行。';
  const typedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  let key: string | null = null;
  if (typedKey !== '') {
    if (/\s/.test(typedKey)) errors.apiKey = 'Key 里不能有空白字符：请检查是否复制多了空格或换行。';
    else key = typedKey;
  } else if (!input.hasSavedKey) {
    errors.apiKey = '请填写 API Key：第一次保存时需要它，之后留空表示保留已保存的 Key。';
  }
  if (!url.ok || Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, baseUrl: url.value, model, loopback: url.loopback, key };
}

/** Build the record-to-save identity. The key value is consumed here and nowhere else. */
export function buildSetupConfig(input: {
  baseUrl: string;
  model: string;
  key: string;
  updatedAt: string;
}): SetupConfig {
  const keyFingerprint = keyFingerprintOf(input.key);
  return {
    configId: configIdOf(input.baseUrl, input.model, keyFingerprint),
    baseUrl: input.baseUrl,
    model: input.model,
    keyMask: maskApiKey(input.key),
    keyFingerprint,
    updatedAt: input.updatedAt,
    lastAttemptId: null,
  };
}

// ---------------------------------------------------------------------------
// verification outcome → checks
// ---------------------------------------------------------------------------

const STAGE_BY_KIND: Record<string, string> = {
  'no-consent': '配置校验',
  'config-missing': '配置校验',
  'config-invalid': '配置校验',
  'key-missing': '配置校验',
  network: '连通',
  redirect: '连通',
  auth: '认证',
  'not-found': '模型',
  'bad-request': '模型',
  'bad-shape': '模型',
  quota: '服务',
  'rate-limit': '服务',
  server: '服务',
  http: '服务',
  'bad-json': '服务',
};

const MODEL_FAILED_KINDS = new Set(['not-found', 'bad-request', 'bad-shape']);
const SERVICE_KINDS = new Set(['quota', 'rate-limit', 'server', 'http', 'bad-json']);
const CONFIG_KINDS = new Set(['no-consent', 'config-missing', 'config-invalid', 'key-missing']);
const CONNECT_KINDS = new Set(['network', 'redirect']);

export interface VerifyOutcome {
  ok: boolean;
  kind: string;
  requestSent: boolean;
  status: number | null;
  model: string | null;
  headline: string;
  detail: string;
}

export interface VerifyChecks {
  checks: SetupCheck[];
  failureStage: string | null;
}

function makeCheck(id: SetupCheckId, status: CheckStatusWord, detail: string | null): SetupCheck {
  return { id, label: CHECK_LABELS[id], status, word: CHECK_WORDS[status], detail };
}

/** The stage a failed minimal call stopped at, as the evidence reports it. */
export function failureStageOf(kind: string): string | null {
  if (kind === 'ok') return null;
  return STAGE_BY_KIND[kind] ?? '服务';
}

/**
 * Turn the minimal-call outcome (the same `verifyCodexConfig` init uses) into the four checks.
 * Items the call never reached stay 待验证 — the word for "no evidence yet", never 通过.
 */
export function checksFromVerify(verify: VerifyOutcome): VerifyChecks {
  const kind = verify.kind;
  const statusText = verify.status === null ? '' : `HTTP ${String(verify.status)}`;
  const detail = verify.detail.trim() === '' ? null : verify.detail.trim();
  if (verify.ok || kind === 'ok') {
    return {
      failureStage: null,
      checks: [
        makeCheck('config', 'passed', '配置可生成并被读回（model、base_url、wire_api 都有效）。'),
        makeCheck('connect', 'passed', statusText === '' ? '端点已回应。' : `端点已回应（${statusText}）。`),
        makeCheck('auth', 'passed', statusText === '' ? '密钥未被拒绝。' : `密钥未被拒绝（${statusText}）。`),
        makeCheck(
          'model',
          'passed',
          verify.model === null ? '最小调用成功。' : `模型 ${verify.model} 接受了最小调用。`,
        ),
      ],
    };
  }
  if (CONFIG_KINDS.has(kind)) {
    return {
      failureStage: '配置校验',
      checks: [
        makeCheck('config', 'failed', detail ?? verify.headline),
        makeCheck('connect', 'unvalidated', null),
        makeCheck('auth', 'unvalidated', null),
        makeCheck('model', 'unvalidated', null),
      ],
    };
  }
  if (CONNECT_KINDS.has(kind)) {
    return {
      failureStage: '连通',
      checks: [
        makeCheck('config', 'passed', '配置可生成并被读回。'),
        makeCheck('connect', 'failed', detail ?? verify.headline),
        makeCheck('auth', 'unvalidated', null),
        makeCheck('model', 'unvalidated', null),
      ],
    };
  }
  if (kind === 'auth') {
    return {
      failureStage: '认证',
      checks: [
        makeCheck('config', 'passed', '配置可生成并被读回。'),
        makeCheck('connect', 'passed', statusText === '' ? '端点已回应。' : `端点已回应（${statusText}）。`),
        makeCheck('auth', 'failed', detail ?? verify.headline),
        makeCheck('model', 'unvalidated', null),
      ],
    };
  }
  if (MODEL_FAILED_KINDS.has(kind)) {
    return {
      failureStage: '模型',
      checks: [
        makeCheck('config', 'passed', '配置可生成并被读回。'),
        makeCheck('connect', 'passed', statusText === '' ? '端点已回应。' : `端点已回应（${statusText}）。`),
        makeCheck('auth', 'passed', statusText === '' ? '密钥未被拒绝。' : `密钥未被拒绝（${statusText}）。`),
        makeCheck('model', 'failed', detail ?? verify.headline),
      ],
    };
  }
  if (SERVICE_KINDS.has(kind)) {
    return {
      failureStage: '服务',
      checks: [
        makeCheck('config', 'passed', '配置可生成并被读回。'),
        makeCheck('connect', 'passed', statusText === '' ? '端点已回应。' : `端点已回应（${statusText}）。`),
        makeCheck('auth', 'passed', statusText === '' ? '密钥未被拒绝。' : `密钥未被拒绝（${statusText}）。`),
        makeCheck('model', 'unvalidated', '服务端未返回可判定模型的结果。'),
      ],
    };
  }
  return {
    failureStage: '服务',
    checks: [
      makeCheck('config', 'passed', '配置可生成并被读回。'),
      makeCheck('connect', 'failed', detail ?? verify.headline),
      makeCheck('auth', 'unvalidated', null),
      makeCheck('model', 'unvalidated', null),
    ],
  };
}

/** Checks before anything ran, or for a record that carries no check list. */
export function emptyChecks(word: CheckStatusWord = 'unvalidated'): SetupCheck[] {
  return CHECK_ORDER.map((id) => makeCheck(id, word, null));
}

/**
 * A verification that was cut off after the configuration passed but before anything came back:
 * the checks after 配置校验 have no evidence at all, so they read 未知 rather than 失败.
 */
export function checksAfterInterruption(): SetupCheck[] {
  return CHECK_ORDER.map((id, index) =>
    index === 0 ? makeCheck('config', 'passed', '配置可生成并被读回。') : makeCheck(id, 'unknown', null),
  );
}

/** The check list while the minimal call is in flight — also what the running record stores. */
export function checksWhileRunning(): SetupCheck[] {
  return CHECK_ORDER.map((id, index) => {
    if (index === 0) return makeCheck('config', 'passed', '配置可生成并被读回。');
    if (index === 1) return makeCheck('connect', 'running', '正在发送一条最小请求…');
    return makeCheck(id, 'unvalidated', null);
  });
}

const CHECK_STATUSES: CheckStatusWord[] = ['passed', 'failed', 'unvalidated', 'unknown', 'running'];

function rawCheckRows(record: VerifyRecord | null): unknown[] | null {
  if (record === null) return null;
  const raw: unknown = (record as { checks?: unknown }).checks;
  return Array.isArray(raw) ? raw : null;
}

/**
 * Whether a stored record carries the evidence a 通过 conclusion rests on: the completed state is
 * checked separately — this only looks at the stored check list. It must be exactly the four
 * checks in CHECK_ORDER, each once, each with a status this build understands. A record that only
 * self-reports `ok: true`, or that repeats a row or carries a row nobody can read, has no evidence
 * to show, so every surface that reads it — current state, record page, history, export — does not
 * call it 通过.
 */
export function recordHasChecks(record: VerifyRecord | null): boolean {
  const rows = rawCheckRows(record);
  if (rows === null || rows.length !== CHECK_ORDER.length) return false;
  const seen = new Set<string>();
  for (const row of rows) {
    if (row === null || typeof row !== 'object') return false;
    const id = (row as { id?: unknown }).id;
    const status = (row as { status?: unknown }).status;
    if (typeof id !== 'string' || !(CHECK_ORDER as string[]).includes(id)) return false;
    if (seen.has(id)) return false;
    if (typeof status !== 'string' || !CHECK_STATUSES.includes(status as CheckStatusWord)) return false;
    seen.add(id);
  }
  return CHECK_ORDER.every((id) => seen.has(id));
}

/**
 * Rebuild the check list from the stored record shape, filling missing items with 未知.
 * A row whose id repeats is not guessed at: every copy of it reads 未知.
 */
export function checksFromRecord(record: VerifyRecord | null): SetupCheck[] {
  if (record === null) return emptyChecks('unvalidated');
  const raw: unknown = (record as { checks?: unknown }).checks;
  if (!Array.isArray(raw)) return emptyChecks('unknown');
  const rows = raw.filter(
    (item): item is { id?: unknown; status?: unknown; detail?: unknown } => item !== null && typeof item === 'object',
  );
  return CHECK_ORDER.map((id) => {
    const matches = rows.filter((item) => item.id === id);
    if (matches.length === 0) return makeCheck(id, 'unknown', null);
    if (matches.length > 1) return makeCheck(id, 'unknown', `记录里这一项重复了 ${matches.length} 次，不能确认结果。`);
    const row = matches[0]!;
    const status: CheckStatusWord =
      typeof row.status === 'string' && CHECK_STATUSES.includes(row.status as CheckStatusWord)
        ? (row.status as CheckStatusWord)
        : 'unknown';
    return makeCheck(id, status, typeof row.detail === 'string' && row.detail !== '' ? row.detail : null);
  });
}

export type VerifyResultWord = '通过' | '失败' | '未知' | '未完成';

export interface VerifyAssessment {
  resultWord: VerifyResultWord;
  /** True only when the record is completed and its four stored checks are complete and all passed. */
  trustedPass: boolean;
  checks: SetupCheck[];
  /** Why the record cannot support a trusted 通过; empty for a clean pass. */
  issues: string[];
}

function evidenceIssues(record: VerifyRecord, checks: SetupCheck[]): string[] {
  const issues: string[] = [];
  const rows = rawCheckRows(record);
  if (rows === null) {
    issues.push('记录缺少检查项');
  } else if (rows.length === 0) {
    issues.push('记录缺少检查项');
  } else {
    const ids: string[] = [];
    let malformed = false;
    for (const row of rows) {
      if (row === null || typeof row !== 'object' || typeof (row as { id?: unknown }).id !== 'string') {
        malformed = true;
        continue;
      }
      ids.push((row as { id: string }).id);
    }
    const unknownIds = [...new Set(ids.filter((id) => !(CHECK_ORDER as string[]).includes(id)))];
    if (unknownIds.length > 0) issues.push(`记录里有无法识别的检查项：${unknownIds.join('、')}`);
    const missing = CHECK_ORDER.filter((id) => !ids.includes(id));
    if (missing.length > 0) issues.push(`记录缺少检查项：${missing.join('、')}`);
    const duplicated = CHECK_ORDER.filter((id) => ids.filter((item) => item === id).length > 1);
    if (duplicated.length > 0) issues.push(`记录里的检查项重复：${duplicated.join('、')}`);
    if (malformed) issues.push('记录里有读不出来的检查项');
  }
  const complete = recordHasChecks(record);
  const allPassed = complete && checks.every((check) => check.status === 'passed');
  if (record.ok === true && checks.some((check) => check.status === 'failed')) {
    issues.push('自报通过，但检查项里有失败');
  } else if (record.ok === true && !allPassed) {
    issues.push('自报通过，但四项检查没有全部通过');
  }
  if (record.ok === false && allPassed) issues.push('自报失败，但四项检查都通过');
  if (typeof record.ok !== 'boolean') {
    issues.push(
      record.ok === undefined || record.ok === null
        ? '记录缺少总体结果（ok）'
        : '记录的总体结果不是布尔值（ok 必须严格为 true 或 false）',
    );
  }
  return issues;
}

/**
 * The single reading of a stored verification record, shared by the setup page, the record page,
 * the history row and both exports. A 通过 needs the completed state and a complete, consistent,
 * unambiguous four-check list whose checks all passed; an explicit failed row wins over a
 * self-reported ok:true; anything short of that is 未知 rather than 通过.
 */
export function assessVerifyRecord(record: VerifyRecord | null): VerifyAssessment {
  if (record === null) {
    return { resultWord: '未知', trustedPass: false, checks: emptyChecks('unknown'), issues: ['没有记录'] };
  }
  const checks = checksFromRecord(record);
  if (record.state !== 'completed') {
    return { resultWord: '未完成', trustedPass: false, checks, issues: [] };
  }
  const issues = evidenceIssues(record, checks);
  const anyFailed = checks.some((check) => check.status === 'failed');
  const complete = recordHasChecks(record);
  const allPassed = complete && checks.every((check) => check.status === 'passed');
  let resultWord: VerifyResultWord;
  if (anyFailed) resultWord = '失败';
  else if (record.ok === false) resultWord = allPassed ? '未知' : '失败';
  else if (record.ok === true && allPassed) resultWord = '通过';
  else resultWord = '未知';
  return { resultWord, trustedPass: resultWord === '通过', checks, issues };
}

// ---------------------------------------------------------------------------
// state derivation
// ---------------------------------------------------------------------------

function timeOf(record: VerifyRecord): string {
  return record.startedAt ?? '';
}

/** The newest verification record that belongs to this configuration. */
export function latestRecordFor(config: SetupConfig, records: VerifyRecord[]): VerifyRecord | null {
  // A history directory can contain a record that is not an object at all; one bad file must not
  // break the derivation or be read as an attempt for this configuration.
  const mine = records.filter(
    (record) => record !== null && typeof record === 'object' && configIdOfRecord(record.configId) === config.configId,
  );
  if (mine.length === 0) return null;
  mine.sort((left, right) => timeOf(right).localeCompare(timeOf(left)));
  return mine[0] ?? null;
}

/**
 * The state of the current configuration, read only from records that carry its id.
 * A record of another configuration (or a late response for it) can never move this state.
 */
export function deriveSetupState(config: SetupConfig | null, records: VerifyRecord[]): SetupState {
  if (config === null) {
    return {
      word: 'unvalidated',
      label: '待验证',
      headline: '还没有保存的接入配置',
      detail: '在同一处填写地址、Key 和模型名，然后点「验证接入」。',
      failureStage: null,
      checks: emptyChecks('unvalidated'),
      attemptId: null,
      startedAt: null,
      endedAt: null,
      progress: null,
      primary: 'wizard',
      primaryLabel: '进入接入向导',
    };
  }
  const latest = latestRecordFor(config, records);
  if (latest === null) {
    return {
      word: 'unvalidated',
      label: '待验证',
      headline: '当前配置还没有验证结果',
      detail: '点「验证接入」发一条最小请求；验证通过后，结论只属于这份配置。',
      failureStage: null,
      checks: emptyChecks('unvalidated'),
      attemptId: null,
      startedAt: null,
      endedAt: null,
      progress: null,
      primary: 'wizard',
      primaryLabel: '验证接入',
    };
  }
  const base = {
    attemptId: latest.runId,
    startedAt: latest.startedAt,
    endedAt: latest.endedAt,
    checks: checksFromRecord(latest),
  };
  if (latest.state === 'running' || latest.state === 'pending') {
    const checks = checksWhileRunning();
    return {
      ...base,
      checks,
      word: 'running',
      label: '验证中',
      headline: '正在验证当前配置',
      detail: null,
      failureStage: null,
      progress: '已读取配置，正在发送一条最小请求（POST /responses）…',
      primary: 'wait',
      primaryLabel: '查看进度',
    };
  }
  const assessment = assessVerifyRecord(latest);
  if (assessment.resultWord === '通过') {
    return {
      ...base,
      checks: assessment.checks,
      word: 'passed',
      label: '通过',
      headline: verifyHeadline(latest, assessment),
      detail: latest.detail,
      failureStage: null,
      progress: null,
      primary: 'result',
      primaryLabel: '查看本次结果',
    };
  }
  if (assessment.resultWord === '未知') {
    const missingChecks = assessment.issues.some((issue) => issue.startsWith('记录缺少检查项'));
    const missingResult = assessment.issues.some((issue) => issue.startsWith('记录缺少总体结果'));
    return {
      ...base,
      checks: assessment.checks,
      word: 'unknown',
      label: '未知',
      headline: missingChecks
        ? '记录缺少检查项：结论按「未知」处理'
        : missingResult
          ? '记录缺少总体结果：结论按「未知」处理'
          : '记录的证据对不上：结论按「未知」处理',
      detail: missingChecks
        ? '这份记录自报通过，但没有留下逐项检查的结果，所以不按「通过」展示。可以重新验证一次。'
        : missingResult
          ? '这份记录没有留下可信的总体结果，所以不按「通过」展示。可以重新验证一次。'
          : '这份记录自报的结果和存下的检查项对不上，所以不按「通过」展示。可以重新验证一次。',
      failureStage: null,
      progress: null,
      primary: 'result',
      primaryLabel: '查看本次结果',
    };
  }
  const interrupted = latest.state !== 'completed';
  const rawDetail = latest.detail ?? (interrupted ? (latest.error ?? null) : null);
  return {
    ...base,
    word: 'failed',
    label: '失败',
    headline: verifyHeadline(latest, assessment),
    // OBS-5: a record that did not report failure itself may still carry self-reported success
    // text; mark it as the record's own wording so it cannot read as the current conclusion.
    detail: rawDetail === null || latest.ok === false || interrupted ? rawDetail : `记录原文：${rawDetail}`,
    failureStage: latest.failureStage ?? (interrupted ? '执行' : '服务'),
    progress: null,
    primary: 'retry',
    primaryLabel: '带当前配置重试',
  };
}

// ---------------------------------------------------------------------------
// evidence export (shared by the page, the history row and the acceptance record)
// ---------------------------------------------------------------------------

export interface EvidenceRecordView {
  id: string;
  entry: 'wizard';
  configId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  state: string;
  ok: boolean | null;
  failureStage: string | null;
  headline: string | null;
  checks: SetupCheck[];
  source: 'loopback-control' | 'remote-service' | 'unknown';
  model: string | null;
  keyMask: string | null;
  verifyKind: string | null;
  httpStatus: number | null;
  /** The word this record reads as everywhere (history, result page, export): a completed record
   * that reports ok without a check list is 未知, never 通过. */
  resultWord: '通过' | '失败' | '未知' | '未完成';
}

/** The single place that turns a verify record into its user-facing result word. */
export function verifyResultWord(record: VerifyRecord): VerifyResultWord {
  return assessVerifyRecord(record).resultWord;
}

/**
 * The heading every surface (setup state, record page, history row, evidence view) shows for a
 * record. A record's own self-reported headline is only shown when the reading is a trusted 通过;
 * for 失败 or 未知 the raw headline could say "最小调用成功" and mislead, so it is replaced by a
 * neutral conclusion line.
 */
export function verifyHeadline(record: VerifyRecord, assessment: VerifyAssessment = assessVerifyRecord(record)): string {
  if (record.state === 'running' || record.state === 'pending') return '正在验证当前配置';
  if (record.state === 'completed') {
    if (assessment.resultWord === '通过') return record.headline ?? '接入通过：最小调用成功';
    if (assessment.resultWord === '失败') return '接入验证：失败';
    return '接入验证：未知';
  }
  return assessment.checks.some((check) => check.status === 'failed') ? '接入验证：失败' : '验证中断：没有拿到结果';
}

/**
 * A configuration identity a record can actually be tied to. Missing, blank, whitespace-padded,
 * numeric or object values carry no trusted association, so they read as null here instead of
 * being compared loosely against the saved configuration.
 */
export function configIdOfRecord(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value === '' || value.trim() === '' || value !== value.trim()) return null;
  if (/\s/.test(value)) return null;
  return value;
}

export function evidenceRecordView(record: VerifyRecord): EvidenceRecordView {
  const source =
    record.source === 'loopback-control' || record.source === 'remote-service' ? record.source : 'unknown';
  return {
    id: record.runId,
    entry: 'wizard',
    configId: configIdOfRecord(record.configId),
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    state: record.state,
    ok: record.ok === true ? true : record.ok === false ? false : null,
    failureStage: record.failureStage,
    headline: verifyHeadline(record),
    checks: checksFromRecord(record),
    source,
    model: record.model ?? null,
    keyMask: record.keyMask ?? null,
    verifyKind: record.verifyKind ?? null,
    httpStatus: typeof record.status === 'number' ? record.status : null,
    resultWord: verifyResultWord(record),
  };
}

export interface SetupEvidence {
  schema: 'codex-compat-setup-evidence/1';
  generatedAt: string;
  config: {
    configId: string;
    baseUrl: string;
    model: string;
    keyMask: string;
    keyFingerprint: string;
    updatedAt: string | null;
  } | null;
  state: { word: SetupStatusWord; label: string };
  records: EvidenceRecordView[];
  missing: string[];
}

/**
 * The configuration a verify record was produced under, rebuilt from the record's own fields.
 * A record persists its configuration identity (configId, address, model, mask, fingerprint) when
 * it is written, so an export of a record whose configuration is no longer the saved one still
 * shows the configuration that record belongs to — never the current setup in its place.
 * Fields the record did not keep stay empty strings.
 */
export function configFromVerifyRecord(record: VerifyRecord): SetupConfig | null {
  const configId = configIdOfRecord(record.configId);
  if (configId === null) return null;
  const baseUrl =
    typeof record.baseUrl === 'string' && record.baseUrl.length > 0
      ? record.baseUrl
      : typeof record.config?.baseUrl === 'string'
        ? record.config.baseUrl
        : '';
  const model =
    typeof record.model === 'string' && record.model.length > 0
      ? record.model
      : typeof record.config?.model === 'string'
        ? record.config.model
        : '';
  return {
    configId,
    baseUrl: safeDisplayBaseUrl(baseUrl),
    model,
    keyMask: typeof record.keyMask === 'string' ? record.keyMask : '',
    keyFingerprint: typeof record.keyFingerprint === 'string' ? record.keyFingerprint : '',
    updatedAt: null,
    lastAttemptId: null,
  };
}

export function buildSetupEvidence(input: {
  config: SetupConfig | null;
  records: VerifyRecord[];
  generatedAt: string;
}): SetupEvidence {
  const order = CHECK_ORDER.join(',');
  const records = input.records
    .filter((record) => {
      if (record === null || typeof record !== 'object') return false;
      const id = configIdOfRecord(record.configId);
      return input.config !== null ? id === input.config.configId : id === null;
    })
    .slice()
    .sort((left, right) => (right.startedAt ?? '').localeCompare(left.startedAt ?? ''))
    .map((record) => evidenceRecordView(record));
  // An export with no trusted configuration association (a record whose configId is missing or
  // unusable) has no configuration state to report: the top-level state says exactly that, while
  // every record still shows its own result, so the two sections cannot read as contradicting.
  const state =
    input.config === null && records.length > 0
      ? { word: 'unknown' as SetupStatusWord, label: '无可信配置关联' }
      : deriveSetupState(input.config, input.records);
  const missing: string[] = [];
  if (input.config === null) missing.push('config');
  if (records.length === 0) missing.push('records');
  else {
    for (const record of records) {
      for (const check of record.checks) {
        if (check.status === 'unknown') missing.push(`${record.id}:${check.id}`);
      }
    }
  }
  return {
    schema: 'codex-compat-setup-evidence/1',
    generatedAt: input.generatedAt,
    config:
      input.config === null
        ? null
        : {
            configId: input.config.configId,
            baseUrl: safeDisplayBaseUrl(input.config.baseUrl),
            model: input.config.model,
            keyMask: input.config.keyMask,
            keyFingerprint: input.config.keyFingerprint,
            updatedAt: input.config.updatedAt,
          },
    state: { word: state.word, label: state.label },
    records,
    missing: missing.length === 0 ? [] : [`checks(${order})`, ...missing],
  };
}

export function renderSetupEvidenceMarkdown(
  evidence: SetupEvidence,
  /**
   * The record export builds its evidence against the configuration the selected record belongs
   * to, which need not be the saved one; those labels stay out of the way of a reader comparing
   * the export with a record page instead of with the setup page.
   */
  options: { configLabel?: string; stateLabel?: string } = {},
): string {
  const lines: string[] = [];
  lines.push('# codex-compat 接入证据');
  lines.push('');
  lines.push(`- 生成时间：${evidence.generatedAt}`);
  lines.push(`- ${options.configLabel ?? '当前配置'}：${evidence.config === null ? '（无）' : evidence.config.configId}`);
  if (evidence.config !== null) {
    if (evidence.config.baseUrl !== '') lines.push(`- 地址：${evidence.config.baseUrl}`);
    if (evidence.config.model !== '') lines.push(`- 模型：${evidence.config.model}`);
    if (evidence.config.keyMask !== '') lines.push(`- Key：${evidence.config.keyMask}（仅掩码，明文不入导出）`);
  }
  lines.push(`- ${options.stateLabel ?? '当前状态'}：${evidence.state.label}`);
  lines.push('');
  if (evidence.records.length === 0) {
    lines.push('还没有属于这份配置的验证记录。');
  } else {
    for (const record of evidence.records) {
      lines.push(`## ${record.id} · ${record.configId ?? '（无配置）'}`);
      lines.push('');
      lines.push(`- 时间：${record.startedAt ?? '未知'} → ${record.endedAt ?? '未知'}`);
      lines.push(`- 入口：接入向导（复用 init 的最小调用）`);
      lines.push(`- 结果：${record.resultWord}`);
      if (record.headline !== null && record.headline !== '') {
        lines.push(`- 结论：${record.headline.replace(/\s+/g, ' ')}`);
      }
      if (record.failureStage !== null) lines.push(`- 失败阶段：${record.failureStage}`);
      lines.push(`- 结果来源：${record.source}`);
      lines.push(`- 模型：${record.model ?? '未知'} · Key：${record.keyMask ?? '未知'} · HTTP：${record.httpStatus ?? '—'}`);
      lines.push('');
      lines.push('| 检查项 | 状态 | 说明 |');
      lines.push('| --- | --- | --- |');
      for (const check of record.checks) {
        lines.push(`| ${check.label} | ${check.word} | ${(check.detail ?? '').replace(/\|/g, '\\|')} |`);
      }
      lines.push('');
    }
  }
  if (evidence.missing.length > 0) lines.push(`缺失字段：${evidence.missing.join('、')}`);
  return `${lines.join('\n')}\n`;
}
