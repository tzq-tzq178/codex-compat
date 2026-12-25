/**
 * CC-081-TRUST-CLOSE-01 package B1 (F01): the minimal verification call only reports success
 * when the 2xx body is real, complete Responses evidence. A failed status, an error object, an
 * empty output, a Chat-shaped body or an answer that stopped at the token cap must not become a
 * 通过 row in the avatar's four-check table.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyCodexInit, planCodexInit, type CodexConfigLocation } from '../src/codex-config/init.js';
import { verifyCodexConfig, type CodexVerifyResult } from '../src/codex-config/verify.js';
import { checksFromVerify, deriveSetupState, verifyResultWord } from '../src/gui/v5/setup.js';
import type { VerifyRecord } from '../src/gui/v5/setup.js';

const INPUT = {
  baseUrl: 'http://127.0.0.1:8790/v1',
  model: 'gpt-5-codex',
  keyEnv: 'MY_GATEWAY_KEY',
  verdictLevel: 'RESPONSES-COMPATIBLE',
};

function targetIn(dir: string): CodexConfigLocation {
  return { path: join(dir, 'config.toml'), display: '$CODEX_HOME/config.toml', source: 'codex-home' };
}

function writtenConfig(dir: string): string {
  const target = targetIn(dir);
  const plan = planCodexInit(INPUT, target, null);
  if (!plan.ok) throw new Error(plan.error);
  const applied = applyCodexInit(plan);
  if (!applied.ok) throw new Error(applied.error);
  return target.path;
}

const KEY = 'sk-test-secret-verify-0001';

async function verifyBody(body: unknown, options: { status?: number; rawText?: string } = {}): Promise<CodexVerifyResult> {
  const dir = mkdtempSync(join(tmpdir(), 'cc-trust-b-'));
  try {
    const configPath = writtenConfig(dir);
    return await verifyCodexConfig({
      configPath,
      apiKey: KEY,
      env: {},
      consent: true,
      fetchImpl: (async () =>
        new Response(options.rawText ?? JSON.stringify(body), { status: options.status ?? 200 })) as typeof fetch,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function textBody(text: string): Record<string, unknown> {
  return {
    id: 'resp_1',
    object: 'response',
    status: 'completed',
    output: [
      {
        id: 'msg_1',
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
  };
}

function recordFromResult(result: CodexVerifyResult): VerifyRecord {
  const checks = checksFromVerify({ ...result, kind: result.kind });
  return {
    runId: 'v-b',
    state: 'completed',
    startedAt: '2026-12-25T01:00:01.000Z',
    endedAt: '2026-12-25T01:00:02.000Z',
    configId: 'cfg-b',
    ok: result.ok,
    failureStage: checks.failureStage,
    headline: result.headline,
    detail: result.detail,
    model: result.model,
    keyMask: 'sk-…0001',
    source: 'loopback-control',
    checks: checks.checks,
  };
}

describe('B01-B02: real and simplified Responses bodies still pass', () => {
  it('B01: a complete Responses text body passes', async () => {
    const result = await verifyBody(textBody('pong'));
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('ok');
    expect(result.reply).toBe('pong');
  });

  it('B02: the already-supported simplified output_text body passes', async () => {
    const result = await verifyBody({ output_text: 'pong' });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('ok');
  });
});

describe('B03-B08: failed, error, empty and foreign shapes never pass', () => {
  it('B03: HTTP 200 + status failed', async () => {
    const result = await verifyBody({ status: 'failed', output_text: 'pong' });
    expect(result.ok).toBe(false);
    expect(result.kind).toBe('bad-shape');
    expect(result.headline).toContain('failed');
  });

  it('B03b: HTTP 200 + status cancelled/canceled', async () => {
    expect((await verifyBody({ status: 'cancelled', output_text: 'pong' })).ok).toBe(false);
    expect((await verifyBody({ status: 'canceled', output_text: 'pong' })).ok).toBe(false);
  });

  it('B04: HTTP 200 + error object carrying output fields', async () => {
    const result = await verifyBody({ error: { message: 'boom' }, output_text: 'pong' });
    expect(result.ok).toBe(false);
    expect(result.headline).toContain('错误');
  });

  it('B04b: error object echoed key is redacted from the headline/detail', async () => {
    const result = await verifyBody({ error: { message: `bad key ${KEY}` } });
    expect(result.ok).toBe(false);
    expect(result.detail).not.toContain(KEY);
    expect(result.headline).not.toContain(KEY);
  });

  it('B05: output:[] is not a complete success', async () => {
    const result = await verifyBody({ status: 'completed', output: [] });
    expect(result.ok).toBe(false);
    expect(result.kind).toBe('bad-shape');
  });

  it('B06: empty string or whitespace-only text is not success', async () => {
    expect((await verifyBody({ output_text: '' })).ok).toBe(false);
    expect((await verifyBody({ output_text: '   \n\t ' })).ok).toBe(false);
    expect((await verifyBody(textBody(''))).ok).toBe(false);
  });

  it('B07: choices:[] does not pass', async () => {
    const result = await verifyBody({ choices: [] });
    expect(result.ok).toBe(false);
    expect(result.kind).toBe('bad-shape');
  });

  it('B08: a Chat-shaped body on the Responses path is not native success', async () => {
    const result = await verifyBody({ choices: [{ index: 0, message: { role: 'assistant', content: 'pong' } }] });
    expect(result.ok).toBe(false);
    expect(result.headline).toContain('Chat');
  });
});

describe('B09-B10: partial completion, malformed bodies and the 16-token cap', () => {
  it('B09: incomplete at the output token cap keeps the partial reply and does not claim success', async () => {
    const result = await verifyBody({
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [{ id: 'msg_1', type: 'message', content: [{ type: 'output_text', text: 'po' }] }],
    });
    expect(result.ok).toBe(false);
    expect(result.kind).toBe('bad-shape');
    expect(result.headline).toContain('部分');
    expect(result.reply).toBe('po');
    expect(result.detail).toContain('max_output_tokens');
  });

  it('B09b: incomplete with content_filter keeps the reason and does not claim success', async () => {
    const result = await verifyBody({
      status: 'incomplete',
      incomplete_details: { reason: 'content_filter' },
      output_text: 'p',
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('content_filter');
  });

  it('B10: a 2xx non-JSON body fails as bad-json', async () => {
    const result = await verifyBody(null, { rawText: '<html>login</html>' });
    expect(result.ok).toBe(false);
    expect(result.kind).toBe('bad-json');
  });

  it('B10b: a 2xx JSON scalar or array fails as bad-shape', async () => {
    expect((await verifyBody(null, { rawText: '42' })).kind).toBe('bad-shape');
    expect((await verifyBody(null, { rawText: '[]' })).kind).toBe('bad-shape');
  });
});

describe('B11-B12: failures keep their stage and never become four passed rows', () => {
  it('B11: auth, model and network failures keep their own kind', async () => {
    expect((await verifyBody({ error: { message: 'bad key' } }, { status: 401 })).kind).toBe('auth');
    expect((await verifyBody({ error: { message: 'no model' } }, { status: 404 })).kind).toBe('not-found');
    const dir = mkdtempSync(join(tmpdir(), 'cc-trust-b-net-'));
    try {
      const configPath = writtenConfig(dir);
      const result = await verifyCodexConfig({
        configPath,
        apiKey: KEY,
        env: {},
        consent: true,
        fetchImpl: (async () => {
          throw new TypeError('fetch failed');
        }) as typeof fetch,
      });
      expect(result.kind).toBe('network');
      expect(result.ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('B12: a failed minimal call becomes a failed model row, not four passed rows', async () => {
    const result = await verifyBody({ status: 'failed', output_text: 'pong' });
    const checks = checksFromVerify({ ...result, kind: result.kind });
    const model = checks.checks.find((check) => check.id === 'model');
    expect(model?.status).toBe('failed');
    expect(checks.checks.filter((check) => check.status === 'passed')).toHaveLength(3);
    expect(checks.failureStage).toBe('模型');
  });

  it('B12b: the derived state of a completed failed record is 失败 even with ok:true-like fields elsewhere', async () => {
    const result = await verifyBody({ status: 'failed', output_text: 'pong' });
    const record = recordFromResult(result);
    expect(verifyResultWord(record)).toBe('失败');
    const config = {
      configId: 'cfg-b',
      baseUrl: 'http://127.0.0.1:8790/v1',
      model: 'gpt-5-codex',
      keyMask: 'sk-…0001',
      keyFingerprint: 'fp',
      updatedAt: null,
      lastAttemptId: null,
    };
    const state = deriveSetupState(config, [record]);
    expect(state.label).toBe('失败');
  });
});
