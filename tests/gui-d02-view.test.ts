/**
 * D02's honesty rules, taken from the frozen matrix: six states with distinct
 * meanings, a missing counter that is never a zero, an unselected scenario that
 * is never a failure, and a "stop" whose wording does not promise more than the
 * execution side delivers.
 */
import { describe, expect, it } from 'vitest';
import { buildD02View, type D02RunSnapshot } from '../src/gui/d02-view.js';

function snapshot(overrides: Partial<D02RunSnapshot> = {}): D02RunSnapshot {
  return {
    runId: 'run01',
    state: 'running',
    mode: 'mock',
    startedAt: '2026-12-20T04:00:00.000Z',
    endedAt: null,
    selection: ['a', 'b'],
    scenarioStatus: {},
    counts: { requests: null, maxRequests: 8, timeouts: null, skipped: null },
    notes: [],
    reportPath: null,
    stopRequestedAt: null,
    resumedFrom: null,
    cliExitCode: null,
    lastError: null,
    ...overrides,
  };
}

describe('D02 state wording', () => {
  it('separates "stopping" from "stopped" and promises nothing about in-flight work', () => {
    const stopping = buildD02View(snapshot({ state: 'stopping', stopRequestedAt: '2026-12-20T04:00:05.000Z' }));
    expect(stopping.stateLabel).toBe('正在停止');
    expect(stopping.stateNote).toContain('不承诺在途请求');
    expect(stopping.stopEffective).toBe(false);
    expect(stopping.stopNote).toContain('尚未生效');

    const stopped = buildD02View(snapshot({ state: 'stopped', stopRequestedAt: '2026-12-20T04:00:05.000Z' }));
    expect(stopped.stateLabel).toBe('已取消');
    expect(stopped.stateNote).toContain('不计入通过');
    expect(stopped.stopEffective).toBe(true);
    expect(stopped.stopNote).toContain('停止已生效');
    // Cancelled before any report existed: the page says so instead of leaving a half result.
    expect(stopped.cancelNote).toContain('无判定');
  });

  it('does not read a cancelled run with a partial report as a verdict', () => {
    const partial = buildD02View(
      snapshot({ state: 'stopped', reportPath: '/tmp/run01/codex-compat-report.json', stopRequestedAt: '2026-12-20T04:00:05.000Z' }),
    );
    expect(partial.cancelNote).toContain('只覆盖取消前已经跑到的部分');
    expect(partial.cancelNote).not.toContain('无判定');
  });

  it('never lets "completed" read as "passed"', () => {
    const done = buildD02View(snapshot({ state: 'completed', cliExitCode: 1 }));
    expect(done.stateLabel).toBe('已完成');
    expect(done.stateNote).toContain('不代表检测通过');
    expect(done.exitCodeNote).toContain('判定低于 --min-level');
  });

  it('shows a missing counter as missing, never as zero', () => {
    const view = buildD02View(snapshot());
    const requests = view.counts.find((entry) => entry.label === '已用请求');
    expect(requests?.missing).toBe(true);
    expect(requests?.value).toBe('未提供');
    expect(view.counts.map((entry) => entry.value)).not.toContain('0');
  });

  it('never turns an unselected scenario into a failure', () => {
    const view = buildD02View(snapshot({ selection: ['a'], scenarioStatus: { a: 'done' } }));
    const b = view.scenarioRows.find((row) => row.id === 'b');
    expect(b?.status).toBe('not-selected');
    expect(b?.statusLabel).toBe('未选择');
    expect(b?.note).toContain('不计入分母');
    expect(view.denominatorNote).toContain('1 个场景');
    expect(view.denominatorNote).toContain('a');
  });

  it('offers "reopen" and "run again" but not a tricked-out "continue"', () => {
    const view = buildD02View(snapshot({ state: 'stopped' }));
    const resume = view.recoveryOptions.find((option) => option.key === 'resume');
    expect(resume?.available).toBe(false);
    expect(resume?.note).toContain('不提供');
    expect(view.recoveryOptions.some((option) => option.label.includes('继续检测'))).toBe(false);
    expect(view.resumeNote).toContain('不承诺断点续跑');
  });

  it('freezes the three counting conventions on the page', () => {
    const view = buildD02View(snapshot());
    expect(view.countsSemantics.join(' ')).toContain('计入一次');
    expect(view.countsSemantics.join(' ')).toContain('硬上限');
  });

  it('marks a page whose execution side stopped answering', () => {
    const view = buildD02View(snapshot(), { connected: false });
    expect(view.disconnected).toBe(true);
  });

  it('offers stopping only while a run can still be stopped', () => {
    expect(buildD02View(snapshot({ state: 'pending' })).canStop).toBe(true);
    expect(buildD02View(snapshot({ state: 'running' })).canStop).toBe(true);
    expect(buildD02View(snapshot({ state: 'stopped' })).canStop).toBe(false);
    expect(buildD02View(snapshot({ state: 'completed' })).canStop).toBe(false);
  });
});
