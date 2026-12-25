/**
 * C pack of the 0.8.1 trust work order — one evidence interpretation shared by every surface.
 *
 * Covers C01–C22 of the work order: which records may read as a trusted pass, what a missing,
 * duplicated or malformed check list reads as, and how an isolated record's own result is kept
 * apart from any configuration state.
 */
import { describe, expect, it } from 'vitest';
import {
  assessVerifyRecord,
  buildSetupEvidence,
  checksFromRecord,
  configFromVerifyRecord,
  configIdOfRecord,
  deriveSetupState,
  evidenceRecordView,
  recordHasChecks,
  renderSetupEvidenceMarkdown,
  verifyResultWord,
  type SetupConfig,
  type VerifyRecord,
} from '../src/gui/v5/setup.js';
import { renderVerifyRecordPage } from '../src/gui/v5/render-setup.js';
import { buildHistoryEntries } from '../src/gui/v5/history.js';

const NOW = '2026-12-25T12:00:00.000Z';
const BASE = 'https://gateway.example/v1';
const MODEL = 'gpt-5-codex';
const FP = 'fp-cccccccc';
const CID = 'cfg-cccccccc';

function makeConfig(overrides: Partial<SetupConfig> = {}): SetupConfig {
  return {
    configId: CID,
    baseUrl: BASE,
    model: MODEL,
    keyMask: 'sk-••••1234',
    keyFingerprint: FP,
    updatedAt: NOW,
    lastAttemptId: null,
    ...overrides,
  };
}

function checks(
  statuses: { config?: string; connect?: string; auth?: string; model?: string } = {},
): Array<{ id: string; status: string; detail?: string | null }> {
  return [
    { id: 'config', status: statuses.config ?? 'passed' },
    { id: 'connect', status: statuses.connect ?? 'passed' },
    { id: 'auth', status: statuses.auth ?? 'passed' },
    { id: 'model', status: statuses.model ?? 'passed' },
  ];
}

function makeRecord(overrides: Partial<VerifyRecord> = {}): VerifyRecord {
  return {
    runId: 'run-c',
    state: 'completed',
    startedAt: '2026-12-25T11:00:00.000Z',
    endedAt: '2026-12-25T11:00:05.000Z',
    configId: CID,
    ok: true,
    failureStage: null,
    headline: '接入通过：最小调用成功',
    detail: null,
    verifyKind: 'setup',
    status: 200,
    model: MODEL,
    keyMask: 'sk-••••1234',
    baseUrl: BASE,
    keyFingerprint: FP,
    checks: checks(),
    ...overrides,
  };
}

describe('C01–C06: what may read as a trusted pass', () => {
  it('C01: four passed checks on a completed ok record read as a trusted pass', () => {
    const record = makeRecord();
    expect(recordHasChecks(record)).toBe(true);
    const assessment = assessVerifyRecord(record);
    expect(assessment.resultWord).toBe('通过');
    expect(assessment.issues).toEqual([]);
    expect(assessment.checks.map((c) => c.status)).toEqual(['passed', 'passed', 'passed', 'passed']);
  });

  it('C02: a missing or empty check list never reads as a pass', () => {
    for (const checksValue of [undefined, [] as VerifyRecord['checks']]) {
      const record = makeRecord({ checks: checksValue });
      expect(recordHasChecks(record)).toBe(false);
      const assessment = assessVerifyRecord(record);
      expect(assessment.resultWord).toBe('未知');
      expect(assessment.issues.some((i) => i.includes('缺少'))).toBe(true);
      expect(assessment.checks.every((c) => c.status === 'unknown')).toBe(true);
    }
  });

  it('C03: only one check, or any missing check, never reads as a pass', () => {
    const one = makeRecord({ checks: [{ id: 'config', status: 'passed' }] });
    expect(assessVerifyRecord(one).resultWord).toBe('未知');
    expect(assessVerifyRecord(one).issues.some((i) => i.includes('缺少'))).toBe(true);

    const three = makeRecord({ checks: checks().slice(0, 3) });
    expect(assessVerifyRecord(three).resultWord).toBe('未知');
    expect(recordHasChecks(three)).toBe(false);
  });

  it('C04: ok:true cannot override explicit failed evidence', () => {
    const record = makeRecord({ checks: checks({ auth: 'failed' }) });
    const assessment = assessVerifyRecord(record);
    expect(assessment.resultWord).toBe('失败');
    expect(assessment.issues.some((i) => i.includes('失败'))).toBe(true);
    expect(assessment.checks.find((c) => c.id === 'auth')?.status).toBe('failed');
  });

  it('C05: four unknown checks never read as a pass even when ok:true', () => {
    const record = makeRecord({
      checks: checks({ config: 'unknown', connect: 'unknown', auth: 'unknown', model: 'unknown' }),
    });
    expect(assessVerifyRecord(record).resultWord).toBe('未知');
  });

  it('C06: duplicate or unknown check ids never read as a pass', () => {
    const duplicate = makeRecord({
      checks: [
        { id: 'config', status: 'passed' },
        { id: 'config', status: 'passed' },
        { id: 'connect', status: 'passed' },
        { id: 'auth', status: 'passed' },
      ],
    });
    expect(recordHasChecks(duplicate)).toBe(false);
    const dupAssessment = assessVerifyRecord(duplicate);
    expect(dupAssessment.resultWord).toBe('未知');
    expect(dupAssessment.issues.some((i) => i.includes('重复'))).toBe(true);

    const unknownId = makeRecord({
      checks: [...checks(), { id: 'mystery', status: 'passed' }],
    });
    expect(recordHasChecks(unknownId)).toBe(false);
    expect(assessVerifyRecord(unknownId).resultWord).toBe('未知');
  });
});

describe('C07–C09: malformed records, unfinished records and real failures', () => {
  it('C07: null, wrong-typed or odd array elements never throw and never pass', () => {
    const bad = [
      { checks: null as unknown as VerifyRecord['checks'] },
      { checks: 'nope' as unknown as VerifyRecord['checks'] },
      { checks: { length: 4 } as unknown as VerifyRecord['checks'] },
      { checks: [null, 42, 'x', { id: 'config' }] as unknown as VerifyRecord['checks'] },
      // A record that is itself malformed beyond its type.
      null as unknown as VerifyRecord,
      { checks: [{ id: 7, status: 'passed' }] } as unknown as VerifyRecord,
    ] as unknown as Array<VerifyRecord | null>;
    for (const record of bad) {
      expect(() => recordHasChecks(record)).not.toThrow();
      expect(() => checksFromRecord(record)).not.toThrow();
      expect(() => assessVerifyRecord(record)).not.toThrow();
      expect(() => configIdOfRecord((record as unknown as { configId?: unknown })?.configId)).not.toThrow();
      const result = assessVerifyRecord(record);
      expect(result.resultWord).not.toBe('通过');
      expect(result.checks).toHaveLength(4);
    }
  });

  it('C08: a running or interrupted record reports 未完成 and never a pass', () => {
    const running = makeRecord({ state: 'running', ok: null, endedAt: null, checks: undefined });
    expect(verifyResultWord(running)).toBe('未完成');
    expect(deriveSetupState(makeConfig(), [running]).label).toBe('验证中');

    const interrupted = makeRecord({
      state: 'failed',
      ok: null,
      headline: null,
      checks: checks({ connect: 'unknown' }),
    });
    expect(verifyResultWord(interrupted)).toBe('未完成');
    const state = deriveSetupState(makeConfig(), [interrupted]);
    expect(state.label).toBe('失败');
    expect(state.headline).toContain('中断');
  });

  it('C09: an explicit historical failure keeps reading as a failure', () => {
    const failed = makeRecord({
      ok: false,
      failureStage: '认证',
      headline: '接入失败：上游返回 HTTP 401',
      checks: checks({ auth: 'failed' }),
    });
    const assessment = assessVerifyRecord(failed);
    expect(assessment.resultWord).toBe('失败');
    expect(assessment.checks.find((c) => c.id === 'auth')?.status).toBe('failed');
    expect(deriveSetupState(makeConfig(), [failed]).label).toBe('失败');
    expect(evidenceRecordView(failed).resultWord).toBe('失败');
  });
});

describe('C10: every surface reads the same conclusion', () => {
  it('keeps the assessment, record view, setup state, page and history in step', () => {
    for (const record of [
      makeRecord(),
      makeRecord({ checks: [{ id: 'config', status: 'passed' }] }),
      makeRecord({ checks: checks({ model: 'failed' }) }),
    ]) {
      const assessment = assessVerifyRecord(record);
      const word = assessment.resultWord;
      expect(verifyResultWord(record)).toBe(word);
      expect(evidenceRecordView(record).resultWord).toBe(word);

      const evidence = buildSetupEvidence({ config: makeConfig(), records: [record], generatedAt: NOW });
      expect(evidence.records[0]?.resultWord).toBe(word);
      const markdown = renderSetupEvidenceMarkdown(evidence);
      expect(markdown).toContain(word);

      const page = renderVerifyRecordPage({
        css: '',
        record,
        configId: CID,
        configModel: MODEL,
        configKeyMask: 'sk-••••1234',
        isCurrent: true,
      });
      expect(page).toContain(word === '通过' ? '通过' : word);

      const [entry] = buildHistoryEntries([
        { record: { ...record, kind: 'verify' } as unknown as Record<string, unknown>, report: null },
      ]);
      const expectedStatus = word === '通过' ? '通过' : word === '失败' ? '失败' : '未知';
      expect(entry?.statusWord).toBe(expectedStatus);
    }
  });
});

describe('C11–C20: configuration association and isolated records', () => {
  it('C11: a normally associated record keeps its own configuration and result', () => {
    const record = makeRecord();
    expect(configIdOfRecord(record.configId)).toBe(CID);
    const view = evidenceRecordView(record);
    expect(view.configId).toBe(CID);
    expect(view.resultWord).toBe('通过');

    const derived = configFromVerifyRecord(record);
    expect(derived?.configId).toBe(CID);
    expect(derived?.baseUrl).toBe(BASE);
    expect(derived?.model).toBe(MODEL);
  });

  it('C12–C16: missing, null, empty, whitespace or non-string identities are untrusted', () => {
    for (const value of [undefined, null, '', '   ', 42, { id: 1 }, true]) {
      expect(configIdOfRecord(value)).toBeNull();
    }
    expect(configIdOfRecord(CID)).toBe(CID);

    for (const configId of [null, '', '   ', 42 as unknown as string]) {
      const record = makeRecord({ configId });
      expect(configIdOfRecord(record.configId)).toBeNull();
      expect(configFromVerifyRecord(record)).toBeNull();
      const view = evidenceRecordView(record);
      expect(view.configId).toBeNull();
    }
  });

  it('C13–C15: an isolated record is never dropped from a single-record evidence export', () => {
    for (const configId of [null, '', '   ', 42 as unknown as string]) {
      const record = makeRecord({ configId, ok: false, checks: checks({ auth: 'failed' }), failureStage: '认证' });
      const evidence = buildSetupEvidence({ config: null, records: [record], generatedAt: NOW });
      expect(evidence.records).toHaveLength(1);
      expect(evidence.records[0]?.resultWord).toBe('失败');
      expect(evidence.config).toBeNull();
      expect(evidence.state).toMatchObject({ word: 'unknown', label: '无可信配置关联' });
    }
  });

  it('C17: an older configuration record binds to itself, not to the current saved config', () => {
    const older = makeRecord({
      configId: 'cfg-older',
      baseUrl: 'https://older.example/v1',
      model: 'older-model',
      keyFingerprint: 'fp-older',
      keyMask: 'sk-••••0000',
    });
    const derived = configFromVerifyRecord(older);
    expect(derived).toMatchObject({ configId: 'cfg-older', baseUrl: 'https://older.example/v1', model: 'older-model' });

    const evidence = buildSetupEvidence({ config: derived, records: [older], generatedAt: NOW });
    expect(evidence.config?.configId).toBe('cfg-older');
    expect(evidence.config?.baseUrl).toBe('https://older.example/v1');
    expect(evidence.state.label).toBe('通过');
  });

  it('C18–C19: an isolated record keeps its own failure or unknown result; the current config is untouched', () => {
    const current = makeConfig({ configId: 'cfg-current', lastAttemptId: 'run-current' });
    const isolatedFailed = makeRecord({ runId: 'iso-fail', configId: null, ok: false, checks: checks({ auth: 'failed' }) });
    const isolatedUnknown = makeRecord({ runId: 'iso-unknown', configId: null, checks: undefined, ok: true });

    // The isolated records cannot touch the status derived for the current configuration.
    const state = deriveSetupState(current, [isolatedFailed, isolatedUnknown]);
    expect(state.label).toBe('待验证');

    // They still show their own result when viewed on their own.
    expect(evidenceRecordView(isolatedFailed).resultWord).toBe('失败');
    expect(evidenceRecordView(isolatedUnknown).resultWord).toBe('未知');
  });

  it('C18–C19: JSON and Markdown exports of an isolated record agree', () => {
    const record = makeRecord({ configId: null, ok: false, checks: checks({ auth: 'failed' }) });
    const evidence = buildSetupEvidence({ config: null, records: [record], generatedAt: NOW });
    const json = JSON.stringify(evidence);
    const markdown = renderSetupEvidenceMarkdown(evidence, { configLabel: '记录所属配置', stateLabel: '配置关联' });

    expect(json).toContain('无可信配置关联');
    expect(json).toContain('失败');
    expect(json).not.toContain('待验证');
    expect(markdown).toContain('无可信配置关联');
    expect(markdown).toContain('失败');
    expect(markdown).not.toContain('待验证');
    expect(markdown).toContain('（无）');
  });

  it('C20: an abnormal record never pollutes the current configuration derivation', () => {
    const current = makeConfig();
    const wellFormed = makeRecord({ runId: 'good-run', configId: CID });
    const abnormal = [
      makeRecord({ runId: 'bad-1', configId: '' }),
      makeRecord({ runId: 'bad-2', configId: '   ' }),
      makeRecord({ runId: 'bad-3', configId: 42 as unknown as string }),
      makeRecord({ runId: 'bad-4', configId: null }),
      null as unknown as VerifyRecord,
      { runId: 'bad-5', configId: CID, checks: 'nope' } as unknown as VerifyRecord,
    ];
    const state = deriveSetupState(current, [...abnormal, wellFormed]);
    expect(state.label).toBe('通过');
    expect(state.attemptId).toBe('good-run');
  });

  it('C21: the newest attempt wins and records are scoped to their configuration', () => {
    const current = makeConfig();
    const older = makeRecord({ runId: 'run-1', startedAt: '2026-12-25T10:00:00.000Z', checks: checks({ auth: 'failed' }), ok: false });
    const newer = makeRecord({ runId: 'run-2', startedAt: '2026-12-25T11:00:00.000Z' });
    const otherConfig = makeRecord({ runId: 'run-other', configId: 'cfg-other', startedAt: '2026-12-25T11:30:00.000Z', checks: checks({ model: 'failed' }), ok: false });

    const state = deriveSetupState(current, [older, newer, otherConfig]);
    expect(state.label).toBe('通过');
    expect(state.attemptId).toBe('run-2');
  });
});

describe('C22: the earlier acceptance cases stay protected', () => {
  it('keeps the old one-check record unknown and the four-check record passed', () => {
    const full = makeRecord();
    const sparse = makeRecord({ runId: 'legacy', configId: null, checks: [{ id: 'config', status: 'passed' }] });
    expect(assessVerifyRecord(full).resultWord).toBe('通过');
    expect(assessVerifyRecord(sparse).resultWord).toBe('未知');
    expect(recordHasChecks(sparse)).toBe(false);
  });

  it('never repeats a stored "接入通过" headline of an untrusted record next to the 未知 label', () => {
    const sparse = makeRecord({
      runId: 'legacy-headline',
      configId: null,
      checks: [{ id: 'config', status: 'passed' }],
      headline: '接入通过：最小调用成功',
    });
    const page = renderVerifyRecordPage({
      css: '',
      record: sparse,
      configId: null,
      configModel: null,
      configKeyMask: null,
      isCurrent: false,
    });
    expect(page).toContain('接入验证：未知');
    expect(page).not.toContain('接入通过');
    const [entry] = buildHistoryEntries([
      { record: { ...sparse, kind: 'verify' } as unknown as Record<string, unknown>, report: null },
    ]);
    expect(entry?.headline).toBe('接入验证：未知');
    expect(entry?.statusWord).toBe('未知');
  });
});

describe('R2-C: strict boolean results and neutral conclusions (OBS-5)', () => {
  it('never trusts ok:null, missing, "true" or 1 as a pass', () => {
    const variants: Array<[string, Partial<VerifyRecord>]> = [
      ['null', { ok: null }],
      ['missing', { ok: undefined }],
      ['string', { ok: 'true' as unknown as boolean }],
      ['number', { ok: 1 as unknown as boolean }],
    ];
    for (const [name, overrides] of variants) {
      const record = makeRecord({ runId: `r-${name}`, ...overrides });
      const assessment = assessVerifyRecord(record);
      expect(assessment.resultWord, name).toBe('未知');
      expect(assessment.trustedPass, name).toBe(false);
      expect(assessment.issues.join(' '), name).toContain('总体结果');
      expect(verifyResultWord(record), name).toBe('未知');
      expect(evidenceRecordView(record).resultWord, name).toBe('未知');

      const state = deriveSetupState(makeConfig(), [record]);
      expect(state.word, name).toBe('unknown');
      expect(state.label, name).toBe('未知');
      expect(state.headline, name).not.toBe('最小调用成功（HTTP 200）');

      const page = renderVerifyRecordPage({
        css: '',
        record,
        configId: CID,
        configModel: MODEL,
        configKeyMask: null,
        isCurrent: true,
      });
      expect(page, name).toContain('接入验证：未知');
      const evidence = buildSetupEvidence({ config: makeConfig(), records: [record], generatedAt: NOW });
      const md = renderSetupEvidenceMarkdown(evidence);
      expect(md, name).toContain('- 当前状态：未知');
      expect(md, name).toContain('- 结果：未知');
    }
  });

  it('reads ok:false with all four checks passed as a conflict, not a pass', () => {
    const conflict = makeRecord({ runId: 'r-conflict', ok: false });
    expect(assessVerifyRecord(conflict).resultWord).toBe('未知');
    expect(assessVerifyRecord(conflict).trustedPass).toBe(false);
    expect(assessVerifyRecord(conflict).issues.join(' ')).toContain('自报失败');
  });

  it('shows a failure or unknown conclusion instead of the record self-reported success title', () => {
    const contradiction = makeRecord({
      runId: 'r-ok-true-authfailed',
      ok: true,
      checks: checks({ auth: 'failed' }),
      headline: '最小调用成功（HTTP 200）',
      detail: '最小调用成功（HTTP 200）',
    });
    expect(assessVerifyRecord(contradiction).resultWord).toBe('失败');
    const state = deriveSetupState(makeConfig(), [contradiction]);
    expect(state.word).toBe('failed');
    expect(state.headline).toBe('接入验证：失败');
    expect(state.detail).toContain('记录原文');

    const page = renderVerifyRecordPage({
      css: '',
      record: contradiction,
      configId: CID,
      configModel: MODEL,
      configKeyMask: null,
      isCurrent: true,
    });
    const h1 = page.match(/<h1 class="result-headline" id="verifyHeadline">([\s\S]*?)<\/h1>/)?.[1] ?? '';
    expect(h1).toBe('接入验证：失败');
    expect(page).toContain('记录原文：最小调用成功');

    const [entry] = buildHistoryEntries([
      { record: { ...contradiction, kind: 'verify' } as unknown as Record<string, unknown>, report: null },
    ]);
    expect(entry?.statusWord).toBe('失败');
    expect(entry?.headline).not.toContain('最小调用成功');

    const evidence = buildSetupEvidence({ config: makeConfig(), records: [contradiction], generatedAt: NOW });
    const md = renderSetupEvidenceMarkdown(evidence);
    expect(md).toContain('- 当前状态：失败');
    expect(md).toContain('- 结论：接入验证：失败');
  });
});
