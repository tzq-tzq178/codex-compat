/**
 * 0.7.1 repair order (J1/J2/J3): the result page states an access conclusion a reader can act on.
 *
 * Four conclusions are possible — 原生兼容 / 兼容层接入成功 / 有限兼容 / 失败或无法确认 — plus
 * 检测中 while a probe is still running. The original protocol verdict is never rewritten: a run
 * whose native checks failed and whose converted path talked still reports 协议检测未通过, and the
 * access conclusion says 兼容层接入成功 next to it, with the native and the converted row split and
 * the fallback marked as actually used.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { V5ProtocolProbe } from '../src/gui/v5/protocol-probe.js';
import { buildV5Result } from '../src/gui/v5/result.js';
import { renderV5ResultPage } from '../src/gui/v5/render.js';

const CSS = readFileSync('src/gui/shared/v5.css', 'utf8');
const PASS_REPORT = JSON.parse(readFileSync('examples/verdicts/pass/report.json', 'utf8')) as Record<string, unknown>;
const FAIL_REPORT = JSON.parse(readFileSync('examples/verdicts/fail-no-tools/report.json', 'utf8')) as Record<string, unknown>;

function liveReport(report: Record<string, unknown>): Record<string, unknown> {
  const verdict = { ...((report.verdict as Record<string, unknown>) ?? {}) };
  verdict.source = 'live';
  verdict.level = 'RESPONSES-COMPATIBLE';
  verdict.incomplete = false;
  return { ...report, verdict };
}

function mockReport(report: Record<string, unknown>): Record<string, unknown> {
  const verdict = { ...((report.verdict as Record<string, unknown>) ?? {}) };
  verdict.source = 'mock';
  return { ...report, verdict };
}

function probe(overrides: Partial<V5ProtocolProbe> = {}): V5ProtocolProbe {
  return { status: 'passed', httpStatus: 200, detail: 'HTTP 200，收到文本回复。', responseModel: 'gpt-test', durationMs: 12, ...overrides };
}

describe('result model: the access conclusion (J1/J2)', () => {
  it('a live run whose native checks pass is 原生兼容, with no fallback used', () => {
    const model = buildV5Result({
      report: liveReport(PASS_REPORT),
      protocols: { chat: probe(), messages: probe() },
    });
    // The original verdict is unchanged.
    expect(model.verdictKind).toBe('protocol-pass');
    expect(model.headline).toBe('协议检测通过');
    expect(model.access.kind).toBe('native');
    expect(model.access.label).toBe('原生兼容');
    expect(model.access.native.id).toBe('responses');
    expect(model.access.native.status).toBe('passed');
    expect(model.access.conversion.id).toBe('chat');
    expect(model.access.conversion.status).toBe('passed');
    expect(model.access.fallback.used).toBe(false);
    expect(model.access.fallback.costs).toEqual([]);
  });

  it('native checks failed but the converted path talked: 兼容层接入成功, original verdict kept', () => {
    const model = buildV5Result({
      report: liveReport(FAIL_REPORT),
      protocols: {
        chat: probe(),
        messages: probe({ status: 'failed', httpStatus: 404, detail: 'HTTP 404：not found', responseModel: null }),
      },
    });
    expect(model.verdictKind).toBe('protocol-fail');
    expect(model.headline).toBe('协议检测未通过');
    expect(model.access.kind).toBe('converted');
    expect(model.access.label).toBe('兼容层接入成功');
    expect(model.access.native.status).toBe('failed');
    expect(model.access.conversion.id).toBe('chat');
    expect(model.access.conversion.status).toBe('passed');
    expect(model.access.fallback.used).toBe(true);
    expect(model.access.fallback.method).toContain('兼容层');
    expect(model.access.fallback.costs.length).toBeGreaterThanOrEqual(2);
    expect(model.access.fallback.costs.join(' ')).toContain('历史');
  });

  it('a limited native verdict is 有限兼容; no fallback is claimed as used', () => {
    const limited = liveReport(PASS_REPORT);
    const verdict = { ...((limited.verdict as Record<string, unknown>) ?? {}) };
    verdict.incomplete = true;
    const model = buildV5Result({
      report: { ...limited, verdict },
      protocols: { chat: probe({ status: 'failed', httpStatus: 404, detail: 'HTTP 404' }), messages: probe({ status: 'failed' }) },
    });
    expect(model.verdictKind).toBe('limited');
    expect(model.access.kind).toBe('limited');
    expect(model.access.label).toBe('有限兼容');
    expect(model.access.fallback.used).toBe(false);
  });

  it('native failed and converted failed is 失败或无法确认; a demo never claims a confirmation', () => {
    const failed = buildV5Result({
      report: liveReport(FAIL_REPORT),
      protocols: { chat: probe({ status: 'failed', httpStatus: 401, detail: 'HTTP 401' }), messages: probe({ status: 'failed' }) },
    });
    expect(failed.access.kind).toBe('unconfirmed');
    expect(failed.access.label).toBe('失败或无法确认');

    const demo = buildV5Result({ report: mockReport(PASS_REPORT) });
    expect(demo.demo).toBe(true);
    expect(demo.verdictKind).toBe('protocol-pass');
    expect(demo.access.kind).toBe('unconfirmed');
    expect(demo.access.label).toBe('失败或无法确认');
    expect(demo.access.fallback.used).toBe(false);
  });

  it('probes still running read 检测中, and a pending run does too', () => {
    const running = buildV5Result({
      report: liveReport(FAIL_REPORT),
      protocols: {
        chat: probe({ status: 'running', httpStatus: null, detail: '正在发出最小文本请求…', responseModel: null }),
        messages: probe({ status: 'running', httpStatus: null, detail: '正在发出最小文本请求…', responseModel: null }),
      },
    });
    expect(running.access.kind).toBe('checking');
    expect(running.access.label).toBe('检测中');

    const pending = buildV5Result({
      report: null,
      runState: 'running',
      protocols: {
        chat: probe({ status: 'running', httpStatus: null, detail: '正在发出最小文本请求…', responseModel: null }),
        messages: probe({ status: 'running', httpStatus: null, detail: '正在发出最小文本请求…', responseModel: null }),
      },
    });
    expect(pending.access.kind).toBe('checking');
    expect(pending.access.label).toBe('检测中');
  });

  it('a native pass waits for a probe still running, then reads native (DEF-1)', () => {
    const during = buildV5Result({
      report: liveReport(PASS_REPORT),
      protocols: { chat: probe({ status: 'running', httpStatus: null, responseModel: null }), messages: probe({ status: 'not-run' }) },
    });
    expect(during.access.kind).toBe('checking');
    expect(during.access.label).toBe('检测中');
    expect(during.pending).toBe(true);
    // The original verdict is never rewritten while waiting.
    expect(during.verdictKind).toBe('protocol-pass');

    const after = buildV5Result({
      report: liveReport(PASS_REPORT),
      protocols: { chat: probe({ status: 'passed', httpStatus: 200, responseModel: 'gpt-5-codex' }), messages: probe({ status: 'not-run' }) },
    });
    expect(after.access.kind).toBe('native');
    expect(after.access.label).toBe('原生兼容');
    expect(after.pending).toBe(false);
  });
});

describe('render: the access conclusion is a first-class panel (J2/J3)', () => {
  it('a converted conclusion names both rows and marks the fallback as used', () => {
    const model = buildV5Result({
      report: liveReport(FAIL_REPORT),
      protocols: { chat: probe(), messages: probe({ status: 'failed', httpStatus: 404, detail: 'HTTP 404' }) },
    });
    const page = renderV5ResultPage(model, { css: CSS });
    const panel = page.slice(page.indexOf('id="access"'), page.indexOf('id="protocols"'));
    expect(panel.length).toBeGreaterThan(0);
    expect(panel).toContain('兼容层接入成功');
    expect(panel).toContain('原生 Responses');
    expect(panel).toContain('转换接入（Chat Completions）');
    expect(panel).toContain('data-fallback="used"');
    expect(panel).toContain('本次使用了兜底');
    expect(panel).toContain('不保存会话');
    // The panel sits before the protocol table, not inside the evidence fold.
    expect(page.indexOf('id="access"')).toBeLessThan(page.indexOf('id="protocols"'));
  });

  it('a native or unconfirmed conclusion says no fallback was used', () => {
    const native = buildV5Result({
      report: liveReport(PASS_REPORT),
      protocols: { chat: probe(), messages: probe() },
    });
    const page = renderV5ResultPage(native, { css: CSS });
    expect(page).toContain('data-fallback="unused"');
    expect(page).toContain('本次没有使用兜底');
  });

  it('the page polls the run while a probe is still running, and stops when it is not', () => {
    const running = buildV5Result({
      report: liveReport(FAIL_REPORT),
      protocols: {
        chat: probe({ status: 'running', httpStatus: null, detail: '正在发出最小文本请求…', responseModel: null }),
        messages: probe({ status: 'running', httpStatus: null, detail: '正在发出最小文本请求…', responseModel: null }),
      },
    });
    const polling = renderV5ResultPage(running, { css: CSS, pollPath: '/api/run/r1' });
    expect(polling).toContain('id="resultPoll"');
    expect(polling).toContain("fetch('/api/run/r1'");
    expect(polling).toContain('自动刷新');

    const settled = buildV5Result({
      report: liveReport(FAIL_REPORT),
      protocols: { chat: probe(), messages: probe({ status: 'failed' }) },
    });
    const noPoll = renderV5ResultPage(settled, { css: CSS, pollPath: '/api/run/r1' });
    expect(noPoll).not.toContain('id="resultPoll"');
  });
});
