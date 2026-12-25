/**
 * 0.8: the setup model (configuration identity, verification checks, state derivation, evidence
 * export) and the two pages built from it. These are unit tests — no server, no browser — so the
 * wizard's own logic is held to the same vocabulary as the result page and the history page.
 */
import { describe, expect, it } from 'vitest';
import {
  CHECK_ORDER,
  buildSetupConfig,
  buildSetupEvidence,
  checkWord,
  checksAfterInterruption,
  checksFromRecord,
  checksFromVerify,
  checksWhileRunning,
  configFromVerifyRecord,
  configIdOf,
  deriveSetupState,
  emptyChecks,
  evidenceRecordView,
  failureStageOf,
  keyFingerprintOf,
  latestRecordFor,
  maskApiKey,
  normalizeBaseUrlInput,
  renderSetupEvidenceMarkdown,
  stateWord,
  validateSetupInput,
  type SetupConfig,
  type VerifyOutcome,
  type VerifyRecord,
} from '../src/gui/v5/setup.js';
import {
  renderV5SetupPage,
  renderVerifyRecordPage,
  verifyRecordLabel,
  verifyRecordTone,
} from '../src/gui/v5/render-setup.js';
import {
  buildHistoryEntries,
  buildHistoryReport,
  previousEntry,
  statusLabel,
} from '../src/gui/v5/history.js';
import { renderHistoryReportMarkdown, renderV5HistoryPage } from '../src/gui/v5/render-history.js';

const CONFIG: SetupConfig = buildSetupConfig({
  baseUrl: 'http://127.0.0.1:4123/v1',
  model: 'gpt-5-codex',
  key: 'sk-good-key-0001',
  updatedAt: '2026-12-25T01:00:00.000Z',
});

function verifyOutcome(overrides: Partial<VerifyOutcome> = {}): VerifyOutcome {
  return {
    ok: false,
    kind: 'ok',
    requestSent: true,
    status: 200,
    model: 'gpt-5-codex',
    headline: '最小调用成功',
    detail: '',
    ...overrides,
  };
}

function verifyRecord(overrides: Partial<VerifyRecord> = {}): VerifyRecord {
  return {
    runId: 'v0001',
    state: 'completed',
    startedAt: '2026-12-25T01:00:01.000Z',
    endedAt: '2026-12-25T01:00:02.000Z',
    configId: CONFIG.configId,
    ok: true,
    failureStage: null,
    headline: '接入通过：最小调用成功',
    detail: null,
    model: 'gpt-5-codex',
    keyMask: CONFIG.keyMask,
    source: 'loopback-control',
    ...overrides,
  };
}

/** The full check list a real passing verification stores — 通过 rests on these, not on `ok`. */
const PASSED_CHECKS: NonNullable<VerifyRecord['checks']> = [
  { id: 'config', status: 'passed', detail: 'ok' },
  { id: 'connect', status: 'passed', detail: null },
  { id: 'auth', status: 'passed', detail: 'HTTP 200' },
  { id: 'model', status: 'passed', detail: 'ok' },
];

describe('setup model: configuration identity', () => {
  it('masks keys and never reproduces their value', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('short')).toBe('••••••••');
    expect(maskApiKey('sk-good-key-0001')).toBe('sk-••••••••01');
    expect(maskApiKey('plain-key-abcdef')).toBe('••••••••ef');
    expect(maskApiKey('sk-test')).toBe('••••••••');
    expect(maskApiKey('sk-test-ok')).toBe('sk-••••••••ok');

    expect(keyFingerprintOf('sk-good-key-0001')).toMatch(/^[0-9a-f]{16}$/);
    expect(keyFingerprintOf('sk-good-key-0001')).not.toBe(keyFingerprintOf('sk-good-key-0002'));
    expect(keyFingerprintOf('sk-good-key-0001')).not.toContain('good');

    expect(CONFIG.keyMask).toBe('sk-••••••••01');
    expect(CONFIG.keyFingerprint).toBe(keyFingerprintOf('sk-good-key-0001'));
    expect(CONFIG.configId).toBe(configIdOf(CONFIG.baseUrl, CONFIG.model, CONFIG.keyFingerprint));
    expect(CONFIG.configId).toMatch(/^cfg-[0-9a-f]{8}$/);
    expect(CONFIG.lastAttemptId).toBeNull();
    // a different key is a different configuration
    expect(
      buildSetupConfig({ baseUrl: CONFIG.baseUrl, model: CONFIG.model, key: 'sk-good-key-0002', updatedAt: '2026-12-25T01:00:00.000Z' }).configId,
    ).not.toBe(CONFIG.configId);
    expect(JSON.stringify(CONFIG)).not.toContain('sk-good-key-0001');
  });

  it('normalizes the address and flags loopback without judging it', () => {
    expect(normalizeBaseUrlInput('')).toEqual({ ok: false, error: '请填写 API 地址（http:// 或 https:// 开头）。' });
    expect(normalizeBaseUrlInput(null).ok).toBe(false);
    expect(normalizeBaseUrlInput('not a url').ok).toBe(false);
    expect(normalizeBaseUrlInput('ftp://host/v1')).toEqual({ ok: false, error: '地址只支持 http:// 或 https://。' });
    expect(normalizeBaseUrlInput('http://user:pass@host/v1').ok).toBe(false);

    expect(normalizeBaseUrlInput('  http://127.0.0.1:4123/v1/  ')).toEqual({
      ok: true,
      value: 'http://127.0.0.1:4123/v1',
      loopback: true,
    });
    expect(normalizeBaseUrlInput('https://example.com/v1')).toEqual({
      ok: true,
      value: 'https://example.com/v1',
      loopback: false,
    });
    expect(normalizeBaseUrlInput('http://localhost:1/v1?x=1').ok).toBe(false);
    const queryCredential = normalizeBaseUrlInput('http://localhost:1/v1?api_key=sk-query-secret');
    expect(queryCredential.ok).toBe(false);
    if (queryCredential.ok) throw new Error('unreachable');
    expect(queryCredential.error).not.toContain('sk-query-secret');
    expect(normalizeBaseUrlInput('http://localhost:1/v1#frag').ok).toBe(false);
    expect(normalizeBaseUrlInput('http://[::1]:4123/v1')).toEqual({ ok: true, value: 'http://[::1]:4123/v1', loopback: true });
    expect(normalizeBaseUrlInput('http://127.5.5.5/v1').ok).toBe(true);
    expect(normalizeBaseUrlInput('http://0.0.0.0:1/v1').ok).toBe(true);
  });

  it('validates the three fields: an empty key keeps the saved key only when there is one', () => {
    const noKey = validateSetupInput({
      baseUrl: '',
      model: '',
      apiKey: '',
      hasSavedKey: false,
    });
    expect(noKey.ok).toBe(false);
    if (noKey.ok) throw new Error('unreachable');
    expect(Object.keys(noKey.errors).sort()).toEqual(['apiKey', 'baseUrl', 'model']);

    const withSaved = validateSetupInput({
      baseUrl: 'http://127.0.0.1:4123/v1/',
      model: '  gpt-5-codex ',
      apiKey: '   ',
      hasSavedKey: true,
    });
    expect(withSaved).toEqual({
      ok: true,
      baseUrl: 'http://127.0.0.1:4123/v1',
      model: 'gpt-5-codex',
      loopback: true,
      key: null,
    });

    const newKey = validateSetupInput({
      baseUrl: 'https://example.com/v1',
      model: 'gpt-5-codex',
      apiKey: ' sk-good-key-0001 ',
      hasSavedKey: false,
    });
    expect(newKey.ok).toBe(true);
    if (!newKey.ok) throw new Error('unreachable');
    expect(newKey.key).toBe('sk-good-key-0001');
    expect(newKey.loopback).toBe(false);

    expect(validateSetupInput({ baseUrl: 'https://e.com/v1', model: 'a\nb', apiKey: 'k', hasSavedKey: true }).ok).toBe(false);
    const blankKey = validateSetupInput({ baseUrl: 'https://e.com/v1', model: 'm', apiKey: 'sk has space', hasSavedKey: true });
    expect(blankKey.ok).toBe(false);
    if (!blankKey.ok) expect(blankKey.errors.apiKey ?? '').toContain('空白字符');
    expect(validateSetupInput({ baseUrl: 'https://e.com/v1', model: 'm', apiKey: null, hasSavedKey: true }).ok).toBe(true);
  });
});

describe('setup model: verification checks', () => {
  it('maps each failure kind to a stage', () => {
    expect(failureStageOf('ok')).toBeNull();
    expect(failureStageOf('no-consent')).toBe('配置校验');
    expect(failureStageOf('config-invalid')).toBe('配置校验');
    expect(failureStageOf('network')).toBe('连通');
    expect(failureStageOf('redirect')).toBe('连通');
    expect(failureStageOf('auth')).toBe('认证');
    expect(failureStageOf('bad-request')).toBe('模型');
    expect(failureStageOf('not-found')).toBe('模型');
    expect(failureStageOf('bad-shape')).toBe('模型');
    expect(failureStageOf('quota')).toBe('服务');
    expect(failureStageOf('rate-limit')).toBe('服务');
    expect(failureStageOf('server')).toBe('服务');
    expect(failureStageOf('http')).toBe('服务');
    expect(failureStageOf('bad-json')).toBe('服务');
    expect(failureStageOf('something-new')).toBe('服务');
  });

  it('turns a successful minimal call into four passed checks', () => {
    const { checks, failureStage } = checksFromVerify(verifyOutcome());
    expect(failureStage).toBeNull();
    expect(checks.map((check) => check.id)).toEqual(CHECK_ORDER);
    expect(checks.every((check) => check.status === 'passed')).toBe(true);
    expect(checks[1]?.detail).toBe('端点已回应（HTTP 200）。');
    expect(checks[2]?.detail).toBe('密钥未被拒绝（HTTP 200）。');
    expect(checks[3]?.detail).toBe('模型 gpt-5-codex 接受了最小调用。');

    const bare = checksFromVerify(verifyOutcome({ status: null, model: null, detail: '  ' }));
    expect(bare.checks[1]?.detail).toBe('端点已回应。');
    expect(bare.checks[2]?.detail).toBe('密钥未被拒绝。');
    expect(bare.checks[3]?.detail).toBe('最小调用成功。');
  });

  it('leaves checks that were never reached 待验证, never 通过', () => {
    const statusOf = (outcome: VerifyOutcome): string[] =>
      checksFromVerify(outcome).checks.map((check) => check.status);

    const configFail = checksFromVerify(verifyOutcome({ ok: false, kind: 'config-invalid', status: null, detail: 'bad config' }));
    expect(configFail.failureStage).toBe('配置校验');
    expect(statusOf(verifyOutcome({ ok: false, kind: 'config-invalid', status: null, detail: 'bad config' }))).toEqual([
      'failed',
      'unvalidated',
      'unvalidated',
      'unvalidated',
    ]);
    expect(configFail.checks[0]?.detail).toBe('bad config');

    expect(statusOf(verifyOutcome({ ok: false, kind: 'network', status: null, headline: 'unreachable' }))).toEqual([
      'passed',
      'failed',
      'unvalidated',
      'unvalidated',
    ]);
    expect(checksFromVerify(verifyOutcome({ ok: false, kind: 'auth', status: 401, detail: 'bad key' })).failureStage).toBe('认证');
    expect(statusOf(verifyOutcome({ ok: false, kind: 'auth', status: 401, detail: 'bad key' }))).toEqual([
      'passed',
      'passed',
      'failed',
      'unvalidated',
    ]);
    expect(statusOf(verifyOutcome({ ok: false, kind: 'bad-request', status: 400, detail: 'no model' }))).toEqual([
      'passed',
      'passed',
      'passed',
      'failed',
    ]);
    expect(checksFromVerify(verifyOutcome({ ok: false, kind: 'bad-request', status: 400 })).failureStage).toBe('模型');
    const service = checksFromVerify(verifyOutcome({ ok: false, kind: 'server', status: 503, detail: 'busy' }));
    expect(service.failureStage).toBe('服务');
    expect(service.checks.map((check) => check.status)).toEqual(['passed', 'passed', 'passed', 'unvalidated']);
    expect(service.checks[3]?.detail).toBe('服务端未返回可判定模型的结果。');

    const unknownKind = checksFromVerify(verifyOutcome({ ok: false, kind: 'mystery', status: null, detail: 'why' }));
    expect(unknownKind.failureStage).toBe('服务');
    expect(unknownKind.checks.map((check) => check.status)).toEqual(['passed', 'failed', 'unvalidated', 'unvalidated']);
    expect(unknownKind.checks[1]?.detail).toBe('why');

    // headline is used when there is no detail
    expect(checksFromVerify(verifyOutcome({ ok: false, kind: 'auth', headline: 'key rejected' })).checks[2]?.detail).toBe('key rejected');
    expect(failureStageOf('ok')).toBeNull();
  });

  it('empty, interrupted and running check lists carry honest words', () => {
    expect(emptyChecks().every((check) => check.status === 'unvalidated' && check.word === '待验证')).toBe(true);
    expect(emptyChecks('unknown').every((check) => check.word === '未知')).toBe(true);
    const interrupted = checksAfterInterruption();
    expect(interrupted[0]).toMatchObject({ id: 'config', status: 'passed' });
    expect(interrupted.slice(1).every((check) => check.status === 'unknown')).toBe(true);
    const running = checksWhileRunning();
    expect(running[1]).toMatchObject({ id: 'connect', status: 'running', word: '验证中' });
    expect(running[2]?.status).toBe('unvalidated');
    expect(checkWord('passed')).toBe('通过');
    expect(stateWord('running')).toBe('验证中');
  });

  it('rebuilds checks from a stored record and marks what is missing 未知', () => {
    expect(checksFromRecord(null).every((check) => check.word === '待验证')).toBe(true);
    expect(checksFromRecord({ runId: 'x', state: 'completed', startedAt: null, endedAt: null, configId: null, ok: true, failureStage: null, headline: null, detail: null }).every((check) => check.word === '未知')).toBe(true);

    const rebuilt = checksFromRecord(
      verifyRecord({
        checks: [
          { id: 'config', status: 'passed', detail: 'ok' },
          { id: 'auth', status: 'failed', detail: '' },
          { id: 'model', status: 'nonsense', detail: 'x' },
        ],
      }),
    );
    expect(rebuilt.map((check) => check.status)).toEqual(['passed', 'unknown', 'failed', 'unknown']);
    expect(rebuilt[0]?.detail).toBe('ok');
    expect(rebuilt[1]?.detail).toBeNull();
    expect(rebuilt.map((check) => check.word)).toEqual(['通过', '未知', '失败', '未知']);
  });
});

describe('setup model: state derivation from the current configuration only', () => {
  it('picks the newest record of that configuration and ignores the rest', () => {
    const other = verifyRecord({ runId: 'other', configId: 'cfg-00000000', startedAt: '2026-12-25T09:00:00.000Z' });
    const older = verifyRecord({ runId: 'older', startedAt: '2026-12-25T01:00:00.000Z' });
    const newer = verifyRecord({ runId: 'newer', startedAt: '2026-12-25T02:00:00.000Z', ok: false, state: 'completed' });
    expect(latestRecordFor(CONFIG, [])).toBeNull();
    expect(latestRecordFor(CONFIG, [other])).toBeNull();
    expect(latestRecordFor(CONFIG, [older, other, newer])?.runId).toBe('newer');
  });

  it('derives 待验证 / 验证中 / 通过 / 失败 for the saved configuration', () => {
    const noConfig = deriveSetupState(null, []);
    expect(noConfig).toMatchObject({ word: 'unvalidated', label: '待验证', primary: 'wizard' });
    expect(noConfig.checks.every((check) => check.status === 'unvalidated')).toBe(true);

    const noRecord = deriveSetupState(CONFIG, []);
    expect(noRecord).toMatchObject({ word: 'unvalidated', label: '待验证', primary: 'wizard', primaryLabel: '验证接入' });

    const running = deriveSetupState(CONFIG, [verifyRecord({ state: 'running', ok: null, startedAt: '2026-12-25T02:00:00.000Z' })]);
    expect(running).toMatchObject({ word: 'running', label: '验证中', primary: 'wait', attemptId: 'v0001' });
    expect(running.progress ?? '').toContain('POST /responses');
    expect(running.checks[1]?.status).toBe('running');

    const passed = deriveSetupState(CONFIG, [verifyRecord({ checks: PASSED_CHECKS })]);
    expect(passed).toMatchObject({ word: 'passed', label: '通过', primary: 'result', failureStage: null });
    expect(passed.checks.every((check) => check.status === 'passed')).toBe(true);

    // OBS-1: a record that self-reports ok:true but stores no checks has no evidence — 未知.
    const missingChecks = deriveSetupState(CONFIG, [verifyRecord({ checks: undefined })]);
    expect(missingChecks).toMatchObject({ word: 'unknown', label: '未知', primary: 'result' });
    expect(missingChecks.checks.every((check) => check.status === 'unknown')).toBe(true);
    expect(missingChecks.headline).toContain('缺少检查项');

    const failed = deriveSetupState(CONFIG, [
      verifyRecord({ ok: false, failureStage: '认证', headline: '认证失败', detail: 'HTTP 401' }),
    ]);
    expect(failed).toMatchObject({ word: 'failed', label: '失败', primary: 'retry', failureStage: '认证' });
    // OBS-5 (R2-C): a failed record's self-reported success title is not the current conclusion.
    expect(failed.headline).toBe('接入验证：失败');
    expect(failed.detail).toBe('HTTP 401');

    const interrupted = deriveSetupState(CONFIG, [
      verifyRecord({ state: 'failed', ok: null, headline: null, detail: null, error: 'process died', failureStage: null }),
    ]);
    expect(interrupted).toMatchObject({ word: 'failed', label: '失败', failureStage: '执行', detail: 'process died' });
    expect(interrupted.headline).toBe('验证中断：没有拿到结果');

    // another configuration's result never moves this one
    const foreign = deriveSetupState(CONFIG, [verifyRecord({ runId: 'other', configId: 'cfg-00000000' })]);
    expect(foreign.word).toBe('unvalidated');
    expect(foreign.attemptId).toBeNull();
  });
});

describe('setup model: evidence export', () => {
  it('builds a masked evidence pack for the current configuration', () => {
    const record = verifyRecord({
      failureStage: '认证',
      ok: false,
      headline: '认证失败',
      verifyKind: 'auth',
      status: 401,
      checks: [
        { id: 'config', status: 'passed', detail: 'ok' },
        { id: 'connect', status: 'passed', detail: null },
        { id: 'auth', status: 'failed', detail: 'HTTP 401' },
        { id: 'model', status: 'unvalidated', detail: null },
      ],
    });
    const foreign = verifyRecord({ runId: 'other', configId: 'cfg-00000000' });
    const evidence = buildSetupEvidence({ config: CONFIG, records: [record, foreign], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(evidence.schema).toBe('codex-compat-setup-evidence/1');
    expect(evidence.config).toEqual({
      configId: CONFIG.configId,
      baseUrl: CONFIG.baseUrl,
      model: CONFIG.model,
      keyMask: CONFIG.keyMask,
      keyFingerprint: CONFIG.keyFingerprint,
      updatedAt: CONFIG.updatedAt,
    });
    expect(evidence.state).toEqual({ word: 'failed', label: '失败' });
    expect(evidence.records.map((item) => item.id)).toEqual(['v0001']);
    expect(evidence.records[0]).toMatchObject({
      entry: 'wizard',
      configId: CONFIG.configId,
      ok: false,
      failureStage: '认证',
      source: 'loopback-control',
      model: 'gpt-5-codex',
      keyMask: 'sk-••••••••01',
      verifyKind: 'auth',
      httpStatus: 401,
    });
    expect(evidence.records[0]?.checks.map((check) => check.status)).toEqual(['passed', 'passed', 'failed', 'unvalidated']);
    expect(evidence.missing).toEqual([]);
    expect(JSON.stringify(evidence)).not.toContain('sk-good-key-0001');

    const markdown = renderSetupEvidenceMarkdown(evidence);
    expect(markdown).toContain('# codex-compat 接入证据');
    expect(markdown).toContain(`- 当前配置：${CONFIG.configId}`);
    expect(markdown).toContain('- 当前状态：失败');
    expect(markdown).toContain('- 失败阶段：认证');
    expect(markdown).toContain('- 结果来源：loopback-control');
    expect(markdown).toContain('- 模型：gpt-5-codex · Key：sk-••••••••01 · HTTP：401');
    expect(markdown).toContain('| 认证 | 失败 | HTTP 401 |');
    expect(markdown).toContain('| 模型 | 待验证 |  |');
    expect(markdown).not.toContain('缺失字段');
    expect(markdown).not.toContain('sk-good-key-0001');
  });

  it('handles no configuration, no records and missing fields honestly', () => {
    const empty = buildSetupEvidence({ config: null, records: [], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(empty.config).toBeNull();
    expect(empty.state).toEqual({ word: 'unvalidated', label: '待验证' });
    expect(empty.records).toEqual([]);
    expect(empty.missing).toEqual(['checks(config,connect,auth,model)', 'config', 'records']);
    const emptyMarkdown = renderSetupEvidenceMarkdown(empty);
    expect(emptyMarkdown).toContain('- 当前配置：（无）');
    expect(emptyMarkdown).toContain('还没有属于这份配置的验证记录。');
    expect(emptyMarkdown).not.toContain('- 地址：');

    const unknownChecks = verifyRecord({ checks: [{ id: 'config', status: 'unknown', detail: '| pipe' }] });
    const partial = buildSetupEvidence({ config: CONFIG, records: [unknownChecks], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(partial.missing).toEqual([
      'checks(config,connect,auth,model)',
      'v0001:config',
      'v0001:connect',
      'v0001:auth',
      'v0001:model',
    ]);
    expect(renderSetupEvidenceMarkdown(partial)).toContain('| 配置校验 | 未知 | \\| pipe |');

    const view = evidenceRecordView(verifyRecord({ ok: null, source: 'nowhere', status: null, checks: [] }));
    expect(view).toMatchObject({ ok: null, source: 'unknown', httpStatus: null, verifyKind: null });
    expect(view.checks.every((check) => check.status === 'unknown')).toBe(true);
    expect(evidenceRecordView(verifyRecord({ source: 'remote-service' })).source).toBe('remote-service');
    expect(evidenceRecordView(verifyRecord({ ok: false, checks: undefined })).ok).toBe(false);

    // OBS-1 in the export: the markdown result word follows the same rule as the page and history.
    const okNoChecks = buildSetupEvidence({ config: CONFIG, records: [verifyRecord({ checks: undefined })], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(evidenceRecordView(verifyRecord({ checks: undefined })).resultWord).toBe('未知');
    expect(renderSetupEvidenceMarkdown(okNoChecks)).toContain('- 结果：未知');
    expect(renderSetupEvidenceMarkdown(okNoChecks)).not.toContain('- 结果：通过');
    const okWithChecks = buildSetupEvidence({ config: CONFIG, records: [verifyRecord({ checks: PASSED_CHECKS })], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(evidenceRecordView(verifyRecord({ checks: PASSED_CHECKS })).resultWord).toBe('通过');
    expect(renderSetupEvidenceMarkdown(okWithChecks)).toContain('- 结果：通过');
  });

  it('rebuilds a record export against the record own configuration, not the saved one', () => {
    const record = verifyRecord({
      runId: 'v-older',
      configId: 'cfg-older',
      baseUrl: 'http://127.0.0.1:4999/v1',
      keyFingerprint: '0123456789abcdef',
      checks: PASSED_CHECKS,
    });
    const rebuilt = configFromVerifyRecord(record);
    expect(rebuilt).toMatchObject({
      configId: 'cfg-older',
      baseUrl: 'http://127.0.0.1:4999/v1',
      model: 'gpt-5-codex',
      keyMask: CONFIG.keyMask,
      keyFingerprint: '0123456789abcdef',
    });
    const evidence = buildSetupEvidence({ config: rebuilt, records: [record], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(evidence.config?.configId).toBe('cfg-older');
    expect(evidence.records.map((item) => item.id)).toEqual(['v-older']);
    expect(evidence.missing).toEqual([]);
    expect(renderSetupEvidenceMarkdown(evidence, { configLabel: '所选配置', stateLabel: '状态' })).toContain(
      '- 所选配置：cfg-older',
    );

    // A record written before the address and fingerprint were kept falls back to its `config`
    // block and leaves the fields it never had empty rather than borrowing the saved config.
    const legacy = verifyRecord({
      configId: 'cfg-legacy',
      model: undefined,
      keyMask: undefined,
      config: { baseUrl: 'https://masked.example/v1', model: 'gpt-legacy' },
      checks: PASSED_CHECKS,
    });
    expect(configFromVerifyRecord(legacy)).toMatchObject({
      configId: 'cfg-legacy',
      baseUrl: 'https://masked.example/v1',
      model: 'gpt-legacy',
      keyMask: '',
      keyFingerprint: '',
    });
    const legacyEvidence = buildSetupEvidence({
      config: configFromVerifyRecord(legacy),
      records: [legacy],
      generatedAt: '2026-12-25T02:00:00.000Z',
    });
    expect(legacyEvidence.config?.configId).toBe('cfg-legacy');
    expect(legacyEvidence.records.map((item) => item.id)).toEqual(['v0001']);
    const legacyMarkdown = renderSetupEvidenceMarkdown(legacyEvidence, { configLabel: '所选配置', stateLabel: '状态' });
    expect(legacyMarkdown).toContain('- 所选配置：cfg-legacy');
    expect(legacyMarkdown).toContain('- 地址：https://masked.example/v1');
    expect(legacyMarkdown).not.toContain('- Key：');

    // A record with no configuration association keeps its own entry in an export of that record.
    const orphan = verifyRecord({ configId: null, checks: PASSED_CHECKS });
    expect(configFromVerifyRecord(orphan)).toBeNull();
    const orphanEvidence = buildSetupEvidence({ config: null, records: [orphan], generatedAt: '2026-12-25T02:00:00.000Z' });
    expect(orphanEvidence.config).toBeNull();
    expect(orphanEvidence.records.map((item) => item.id)).toEqual(['v0001']);
    expect(orphanEvidence.missing).toContain('config');
    expect(orphanEvidence.missing).not.toContain('records');
  });
});

describe('setup pages', () => {
  it('renders the wizard with the three fields, errors, state and actions', () => {
    const state = deriveSetupState(CONFIG, [verifyRecord({ checks: PASSED_CHECKS })]);
    const html = renderV5SetupPage({
      css: 'body{}',
      config: CONFIG,
      state,
      values: { baseUrl: CONFIG.baseUrl, model: CONFIG.model },
      hasSavedKey: true,
      keyMask: CONFIG.keyMask,
      notice: '已保存',
      errors: { baseUrl: 'bad url', model: 'bad model', apiKey: 'bad key' },
      hasRecord: true,
    });
    expect(html).toContain('id="setupBaseUrl"');
    expect(html).toContain('id="setupApiKey"');
    expect(html).toContain('id="setupModel"');
    expect(html).toContain('id="setupForm"');
    expect(html).toContain('id="setupSave"');
    expect(html).toContain('id="setupVerify"');
    expect(html).toContain('data-setup-state="passed"');
    expect(html).toContain('id="setupStateWord">通过<');
    expect(html).toContain('id="setupErrors"');
    expect(html).toContain('bad url');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('id="setupNotice"');
    expect(html).toContain('已保存');
    expect(html).toContain('id="setupResultLink"');
    expect(html).toContain('id="setupHistoryLink"');
    expect(html).toContain('href="/setup/export.json"');
    expect(html).toContain('href="/setup/export.md"');
    expect(html).toContain('id="setupFetchModels"');
    expect(html).toContain('id="setupModelList"');
    expect(html).toContain('id="setupModelStatus"');
    // OBS-2: the server answers an empty list with state 'empty'; the page handles it, not only 'ok'.
    expect(html).toContain(String.raw`data.state === 'empty' || data.state === 'ok'`);
    expect(html).toContain('列表是空的：直接手填模型名，照样可以验证。');
    expect(html).not.toContain('id="setupPoll"');
    expect(html).not.toContain('sk-good-key-0001');
    expect(html).toContain('留空 = 保留已保存的 Key（sk-••••••••01）');
    expect(html).toContain('bad model');
    expect(html).toContain('bad key');
  });

  it('renders the running, failed and unvalidated states with their own actions', () => {
    const runningState = deriveSetupState(CONFIG, [verifyRecord({ state: 'running', ok: null })]);
    const running = renderV5SetupPage({
      css: '',
      config: CONFIG,
      state: runningState,
      values: { baseUrl: '', model: '' },
      hasSavedKey: false,
      keyMask: null,
    });
    expect(running).toContain('data-setup-state="running"');
    expect(running).toContain('id="setupPoll"');
    expect(running).toContain('data-attempt="v0001"');
    expect(running).toContain('id="setupRunningLink"');
    expect(running).toContain('id="setupProgress"');
    expect(running).toContain('id="setupPollStatus"');
    expect(running).toContain('sk-…（只在这个页面里用，不写盘）');

    const failedState = deriveSetupState(CONFIG, [verifyRecord({ ok: false, failureStage: '认证', detail: 'HTTP 401' })]);
    const failed = renderV5SetupPage({
      css: '',
      config: CONFIG,
      state: failedState,
      values: { baseUrl: CONFIG.baseUrl, model: CONFIG.model },
      hasSavedKey: true,
      keyMask: CONFIG.keyMask,
    });
    expect(failed).toContain('data-setup-state="failed"');
    expect(failed).toContain('id="setupFailureStage"');
    expect(failed).toContain('失败阶段：<strong>认证</strong>');
    expect(failed).toContain('id="setupRetryForm"');
    expect(failed).toContain('id="setupRetry"');
    expect(failed).toContain('id="setupEditLink"');
    expect(failed).toContain('id="setupStateDetail"');
    expect(failed).not.toContain('id="setupErrors"');
    expect(failed).not.toContain('id="setupNotice"');
    expect(failed).not.toContain('id="setupPoll"');
    expect(failed).not.toContain('id="setupResultLink"');

    const fresh = renderV5SetupPage({
      css: '',
      config: null,
      state: deriveSetupState(null, []),
      values: { baseUrl: '', model: '' },
      hasSavedKey: false,
      keyMask: null,
    });
    expect(fresh).toContain('data-setup-state="unvalidated"');
    expect(fresh).toContain('保存一份配置并至少验证一次之后');
    expect(fresh).not.toContain('id="setupConfigMeta"');
    expect(fresh).not.toContain('id="setupExportJson"');
    expect(fresh).not.toContain('id="setupRetry"');
    expect(fresh).toContain('id="setupStateDetail"');
    expect(fresh).toContain('在同一处填写地址、Key 和模型名，然后点「验证接入」。');
    expect(fresh).not.toContain('id="setupFailureStage"');
    expect(fresh).not.toContain('id="setupRunningLink"');
    expect(fresh).toContain('id="setupHistoryLink"');

    // a state with no attempt (though passed/failed normally carries one) falls back to history only
    const oddState = { ...deriveSetupState(CONFIG, [verifyRecord({ checks: PASSED_CHECKS })]), attemptId: null };
    const odd = renderV5SetupPage({
      css: '',
      config: CONFIG,
      state: oddState,
      values: { baseUrl: '', model: '' },
      hasSavedKey: true,
      keyMask: CONFIG.keyMask,
    });
    expect(odd).not.toContain('id="setupResultLink"');
    expect(odd).toContain('保存于 2026-12-25 01:00:00.000Z');
    expect(odd).toContain('data-config-id="' + CONFIG.configId + '"');
  });

  it('renders a verification record page with its label, checks and exports', () => {
    const record = verifyRecord({
      ok: false,
      failureStage: '模型',
      detail: 'HTTP 400',
      headline: '模型失败',
      model: null,
      keyMask: null,
      source: 'remote-service',
      checks: [
        { id: 'config', status: 'passed', detail: 'ok' },
        { id: 'connect', status: 'passed' },
        { id: 'auth', status: 'passed' },
        { id: 'model', status: 'failed', detail: 'bad model' },
      ],
    });
    expect(verifyRecordLabel(record)).toBe('失败');
    expect(verifyRecordTone(record)).toBe('bad');
    const html = renderVerifyRecordPage({
      css: '',
      record,
      configId: 'cfg-12345678',
      configModel: 'gpt-5-codex',
      configKeyMask: 'sk-••••••••01',
      isCurrent: false,
    });
    expect(html).toContain('data-verify-state="bad"');
    expect(html).toContain('data-verify-label="失败"');
    expect(html).toContain('id="verifyFailureStage"');
    expect(html).toContain('失败阶段：<strong>模型</strong>');
    expect(html).toContain('id="verifyChecks"');
    expect(html).toContain('模型 gpt-5-codex');
    expect(html).toContain('Key sk-••••••••01');
    expect(html).toContain('来源：远端服务');
    expect(html).toContain('href="/setup"');
    expect(html).toContain('回到接入向导（当前配置）');
    expect(html).toContain('href="/report/v0001/export.json"');
    expect(html).toContain('href="/report/v0001/export.md"');
    expect(html).toContain('href="/history"');
    expect(html).toContain('id="verifyLabel">失败<');
    expect(html).not.toContain('setTimeout(function () { window.location.reload(); }');

    const running = renderVerifyRecordPage({
      css: '',
      record: verifyRecord({ state: 'running', ok: null, headline: null, detail: null, failureStage: null, source: null, model: null, keyMask: null }),
      configId: null,
      configModel: null,
      configKeyMask: null,
      isCurrent: true,
    });
    expect(running).toContain('data-verify-state="running"');
    expect(running).toContain('id="verifyLabel">验证中<');
    expect(running).toContain('正在验证当前配置');
    expect(running).toContain('（无配置关联）');
    expect(running).toContain('模型 未知');
    expect(running).toContain('Key 未知');
    expect(running).toContain('来源：未知');
    expect(running).toContain('回到接入向导<');
    expect(running).toContain('setTimeout(function () { window.location.reload(); }, 1200);');

    expect(verifyRecordLabel(verifyRecord({ state: 'running', ok: null }))).toBe('验证中');
    expect(verifyRecordLabel(verifyRecord({ state: 'completed', ok: true, checks: PASSED_CHECKS }))).toBe('通过');
    expect(verifyRecordLabel(verifyRecord({ state: 'completed', ok: true, checks: undefined }))).toBe('未知');
    expect(verifyRecordLabel(verifyRecord({ state: 'completed', ok: false }))).toBe('失败');
    expect(verifyRecordLabel(verifyRecord({ state: 'failed', ok: null, checks: undefined }))).toBe('未知');
    expect(verifyRecordLabel(verifyRecord({ state: 'failed', ok: null, checks: [{ id: 'auth', status: 'failed' }] }))).toBe('失败');
    expect(verifyRecordTone(verifyRecord({ state: 'pending' }))).toBe('running');
    expect(verifyRecordTone(verifyRecord({ state: 'completed', ok: true, checks: PASSED_CHECKS }))).toBe('ok');
    expect(verifyRecordTone(verifyRecord({ state: 'completed', ok: true, checks: undefined }))).toBe('unknown');
    expect(verifyRecordTone(verifyRecord({ state: 'failed', ok: null }))).toBe('unknown');
    expect(verifyRecordTone(verifyRecord({ ok: false }))).toBe('bad');

    // OBS-1 on the record page: a legacy record with ok:true but no checks reads 未知 and says why.
    const legacy = renderVerifyRecordPage({
      css: '',
      record: verifyRecord({ state: 'completed', ok: true, checks: undefined }),
      configId: 'cfg-12345678',
      configModel: 'gpt-5-codex',
      configKeyMask: 'sk-••••••••01',
      isCurrent: false,
    });
    expect(legacy).toContain('data-verify-state="unknown"');
    expect(legacy).toContain('data-verify-label="未知"');
    expect(legacy).toContain('id="verifyMissingNote"');
    expect(legacy).toContain('这份记录缺少检查项：结论按「未知」处理，不按记录自报的 ok 字段补判。');
    expect(legacy).not.toContain('id="verifyLabel">通过<');
  });
});

describe('history: verification records, missing fields and the report export', () => {
  it('builds verify entries, missing fields and comparison-group exclusion', () => {
    const entries = buildHistoryEntries([
      {
        record: {
          runId: 'legacy-run',
          state: 'completed',
          mode: 'mock',
          startedAt: '2026-12-24T01:00:00.000Z',
          config: { baseUrl: 'http://127.0.0.1:1/v1', model: 'm' },
        },
        report: null,
      },
      {
        record: {
          runId: 'v-ok',
          kind: 'verify',
          state: 'completed',
          ok: true,
          startedAt: '2026-12-25T01:00:00.000Z',
          configId: 'cfg-aaaaaaaa',
          model: 'gpt-5-codex',
          baseUrl: 'https://hidden.example/v1?key=1',
          checks: [
            { id: 'config', status: 'passed' },
            { id: 'connect', status: 'passed' },
            { id: 'auth', status: 'passed' },
            { id: 'model', status: 'passed' },
          ],
        },
        report: null,
      },
      {
        record: { runId: 'v-running', kind: 'verify', state: 'running', ok: null, startedAt: '2026-12-25T02:00:00.000Z' },
        report: null,
      },
      {
        record: { runId: 'v-failed', kind: 'verify', state: 'completed', ok: false, failureStage: '认证', startedAt: '2026-12-25T03:00:00.000Z' },
        report: null,
      },
      {
        record: { runId: 'v-unknown', kind: 'verify', state: 'stopped', ok: null, startedAt: '2026-12-25T04:00:00.000Z' },
        report: null,
      },
      { record: { state: 'completed' }, report: null },
      { record: 'not-a-record' as unknown as Record<string, unknown>, report: null },
    ]);

    expect(entries.map((entry) => entry.runId)).toEqual(['v-unknown', 'v-failed', 'v-running', 'v-ok', 'legacy-run']);
    const ok = entries.find((entry) => entry.runId === 'v-ok');
    expect(ok).toMatchObject({
      kind: 'verify',
      verdictKind: 'verify-passed',
      statusWord: '通过',
      configId: 'cfg-aaaaaaaa',
      endpointDisplay: 'https://hidden.example/v1',
      mode: 'real',
      hasReport: false,
      result: null,
      checks: expect.any(Array),
    });
    expect(ok?.missingFields).toEqual([]);
    expect(ok?.checks?.[0]).toMatchObject({ id: 'config', status: 'passed' });

    const running = entries.find((entry) => entry.runId === 'v-running');
    expect(running).toMatchObject({ verdictKind: 'verify-running', statusWord: '验证中', configId: null });
    expect(running?.missingFields).toEqual(['配置关联', '检查项']);
    expect(running?.headline).toBe('接入验证：验证中');

    const failed = entries.find((entry) => entry.runId === 'v-failed');
    expect(failed).toMatchObject({ verdictKind: 'verify-failed', statusWord: '失败', failureStage: '认证' });

    const unknown = entries.find((entry) => entry.runId === 'v-unknown');
    expect(unknown).toMatchObject({ verdictKind: 'verify-unknown', statusWord: '未知' });
    expect(unknown?.checks?.every((check) => check.status === 'unknown')).toBe(true);

    const legacy = entries.find((entry) => entry.runId === 'legacy-run');
    expect(legacy?.missingFields).toEqual(['配置关联']);
    expect(legacy?.checks).toBeNull();
    expect(legacy?.headline).toBe('报告文件缺失或无法读取');
    expect(previousEntry(entries, 0)?.runId).toBe('v-failed');
    expect(previousEntry(entries, 4)).toBeNull();
    expect(previousEntry(entries, 99)).toBeNull();
  });

  it('renders verify rows, missing notes and the markdown history report', () => {
    const entries = buildHistoryEntries([
      {
        record: {
          runId: 'v-ok',
          kind: 'verify',
          state: 'completed',
          ok: true,
          startedAt: '2026-12-25T01:00:00.000Z',
          configId: 'cfg-aaaaaaaa',
          model: 'gpt-5-codex',
          baseUrl: 'https://hidden.example/v1',
          trigger: 'wizard',
          checks: [
            { id: 'config', status: 'passed', detail: 'ok' },
            { id: 'connect', status: 'passed', detail: null },
            { id: 'auth', status: 'passed', detail: '' },
            { id: 'model', status: 'passed', detail: 'fine' },
          ],
        },
        report: null,
      },
      {
        record: { runId: 'v-no-checks', kind: 'verify', state: 'failed', ok: null, startedAt: '2026-12-24T01:00:00.000Z', failureStage: '服务' },
        report: null,
      },
    ]);
    const page = renderV5HistoryPage(
      entries.map((entry) => ({ entry, previous: null, comparison: null })),
      { css: '' },
    );
    expect(page).toContain('data-run="v-ok"');
    expect(page).toContain('data-kind="verify"');
    expect(page).toContain('接入验证');
    expect(page).toContain('data-rerun-verify="v-ok"');
    expect(page).toContain('去接入向导重新验证');
    expect(page).toContain('id="historyExport"');
    expect(page).toContain('/history/export.json');
    expect(page).toContain('/history/export.md');
    expect(page).toContain('data-check="config" data-status="passed"');
    expect(page).toContain('这份记录缺少：配置关联、检查项（按「未知」处理，不用其它记录补猜）。');
    expect(page).toContain('data-missing="配置关联,检查项"');
    expect(page).toContain('data-run="v-no-checks"');
    expect(page).toContain('data-check="config" data-status="unknown"');
    expect(page).toContain('接入验证：未知');
    expect(page).toContain('失败阶段：服务');
    expect(page).toContain('配置 cfg-aaaaaaaa');

    const emptyPage = renderV5HistoryPage([], { css: '' });
    expect(emptyPage).toContain('id="historyEmpty"');
    expect(emptyPage).not.toContain('id="historyList"');

    const report = buildHistoryReport(entries, '2026-12-25T05:00:00.000Z');
    expect(report.schema).toBe('codex-compat-history-report/1');
    expect(report.rows[0]).toMatchObject({ id: 'v-ok', kind: 'verify', entry: 'wizard', status: '通过', configId: 'cfg-aaaaaaaa' });
    expect(report.rows[0]?.checks?.length).toBe(4);
    expect(report.rows[1]?.missingFields).toEqual(['配置关联', '检查项']);
    expect(report.rows[1]?.status).toBe('未知');

    const markdown = renderHistoryReportMarkdown(report);
    expect(markdown).toContain('# codex-compat 历史报告');
    expect(markdown).toContain('- 记录数：2');
    expect(markdown).toContain('| v-ok | 接入验证 | wizard |');
    expect(markdown).toContain('| v-no-checks | 接入验证 | wizard |');
    expect(markdown).toContain('配置校验=通过；连通=通过；认证=通过；模型=通过');
    expect(markdown).toContain('配置关联、检查项');
    expect(markdown).toContain('本报告不含 API Key、请求头或响应正文。');

    const bareReport = renderHistoryReportMarkdown({
      schema: 'codex-compat-history-report/1',
      generatedAt: '2026-12-25T05:00:00.000Z',
      rows: [
        {
          id: 'run-bare',
          kind: 'run',
          entry: 'detect',
          startedAt: null,
          endedAt: null,
          state: 'completed',
          configId: null,
          status: null,
          verdictKind: 'protocol-pass',
          failureStage: null,
          checks: null,
          missingFields: [],
          headline: 'head|line',
        },
      ],
    });
    expect(bareReport).toContain('（无检查项记录）');
    expect(bareReport).toContain('报告运行');
    expect(bareReport).toContain('| run-bare | 报告运行 | detect | 未知 | protocol-pass | — | 无 |');
    expect(bareReport).toContain('head\\|line');

    expect(statusLabel('pass')).toBe('通过');
    expect(statusLabel('fail')).toBe('失败');
    expect(statusLabel('warn')).toBe('警告');
    expect(statusLabel('skip')).toBe('未测');
    expect(statusLabel('absent')).toBe('上次没有');
    expect(statusLabel('weird')).toBe('weird');

    const verifyOnly = renderV5HistoryPage(
      [{ entry: entries[0]!, previous: entries[1]!, comparison: null }],
      { css: '' },
    );
    expect(verifyOnly).toContain('data-run="v-ok"');
    expect(verifyOnly).not.toContain('上次的报告不可读');
  });

  it('keeps an ok:true verify record without checks at 未知 in history and the report (OBS-1)', () => {
    const entries = buildHistoryEntries([
      {
        record: {
          runId: 'v-legacy-ok',
          kind: 'verify',
          state: 'completed',
          ok: true,
          startedAt: '2026-12-25T01:00:00.000Z',
          configId: 'cfg-aaaaaaaa',
          model: 'gpt-5-codex',
        },
        report: null,
      },
    ]);
    const entry = entries.find((item) => item.runId === 'v-legacy-ok');
    expect(entry).toMatchObject({ verdictKind: 'verify-unknown', statusWord: '未知' });
    expect(entry?.missingFields).toEqual(['检查项']);
    expect(entry?.checks?.every((check) => check.status === 'unknown')).toBe(true);

    const page = renderV5HistoryPage(entries.map((item) => ({ entry: item, previous: null, comparison: null })), { css: '' });
    expect(page).toContain('data-verdict="verify-unknown"');
    expect(page).toContain('接入验证：未知');
    expect(page).not.toContain('data-verdict="verify-passed"');

    const report = buildHistoryReport(entries, '2026-12-25T05:00:00.000Z');
    expect(report.rows[0]).toMatchObject({ id: 'v-legacy-ok', status: '未知', missingFields: ['检查项'] });
  });
});
