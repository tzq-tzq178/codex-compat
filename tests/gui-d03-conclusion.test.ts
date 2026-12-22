/**
 * The result page owes a reader one sentence they can act on: can I use this, can I not, or
 * did the run simply not find out. It also owes them the difference between "the gateway is
 * having an operational problem" (no balance, no quota, upstream down, model unknown) and
 * "this endpoint does not speak the dialect" — two different facts that used to arrive as the
 * same NOT-READY, and a warning that must stay visible when a passing run carries one.
 *
 * Every case below runs a committed report or a mutation of one, so the wording is pinned to
 * reports that exist rather than to invented fixtures.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildD03View, type D03View } from '../src/gui/d03-view.js';
import { renderD03Page } from '../src/gui/d03/render.js';

const sample = (name: string): string => readFileSync(new URL(`../gui/d03/samples/${name}`, import.meta.url), 'utf8');
const PASS = 'example-pass.report.json';
const FAIL_NO_TOOLS = 'example-fail-no-tools.report.json';

type Report = Record<string, unknown>;

function parse(raw: string): Report {
  return JSON.parse(raw) as Report;
}

/** The first failing assertion row, which is what a numbered case mutates. */
function firstFailure(report: Report): Record<string, unknown> {
  const rows = (report.assertions ?? []) as Array<Record<string, unknown>>;
  const row = rows.find((entry) => entry.status === 'fail');
  expect(row).toBeDefined();
  return row as Record<string, unknown>;
}

function verdict(report: Report): Record<string, unknown> {
  return report.verdict as Record<string, unknown>;
}

function conclude(report: Report): D03View['conclusion'] {
  return buildD03View(JSON.stringify(report)).conclusion;
}

describe('the three-class conclusion', () => {
  it('reads a complete passing run as usable, and keeps the warnings visible', () => {
    const c = conclude(parse(sample(PASS)));
    expect(c.kind).toBe('usable');
    expect(c.headline).toContain('能用');
    expect(c.headline).toContain('RESPONSES-COMPATIBLE');
    // The bundled sample is the fake endpoint, so the sentence must not read as a real finding.
    expect(c.demo).toBe(true);
    expect(c.headline).toContain('模拟');
    expect(c.warning).not.toBeNull();
    expect(c.warning).toContain('4');
  });

  it('reads a complete failing run as unusable, without blaming the report', () => {
    /*
     * Completeness is set here rather than inherited from the file. The committed copy of this
     * sample was generated before `examples/verdicts/fail-no-tools/report.json` started reporting
     * the keyless-run fix (`scope: partial`, `incomplete: true`), so this case used to be complete
     * by accident — it was testing a stale copy. SAYING so keeps the case about what its name
     * claims; the partial version of the same report is pinned in the P0-6 block below.
     */
    const report = parse(sample(FAIL_NO_TOOLS));
    verdict(report).scope = 'complete';
    verdict(report).incomplete = false;
    const c = conclude(report);
    expect(c.kind).toBe('unusable');
    expect(c.headline).toContain('不能用');
    expect(c.headline).toContain('NOT-READY');
    expect([...c.operational, ...c.protocol].length).toBeGreaterThan(0);
  });

  it('separates an operational refusal from a protocol incompatibility', () => {
    const operational = parse(sample(FAIL_NO_TOOLS));
    firstFailure(operational).httpStatus = '402';
    const c = conclude(operational);
    expect(c.operational.join(' ')).toContain('余额');
    expect(c.protocol.join(' ')).not.toContain(firstFailure(operational).id as string);

    const protocol = parse(sample(FAIL_NO_TOOLS));
    firstFailure(protocol).httpStatus = '200';
    const p = conclude(protocol);
    expect(p.protocol.join(' ')).toContain('协议');
    expect(p.operational.join(' ')).not.toContain(firstFailure(protocol).id as string);
  });

  it('leads with the model advice when the endpoint reports an unknown model', () => {
    const report = parse(sample(FAIL_NO_TOOLS));
    const row = firstFailure(report);
    row.httpStatus = '404';
    row.fixId = 'F-MODEL-ROUTING';
    const c = conclude(report);
    expect(c.operational.join(' ')).toContain('换模型');
    expect(c.operational.join(' ')).toContain('/v1/models');
    expect(c.next).toContain('换模型');
    expect(c.next).not.toContain('base URL');
  });

  it('says the run did not find out when it was incomplete, and names what was not measured', () => {
    const report = parse(sample(PASS));
    verdict(report).incomplete = true;
    const c = conclude(report);
    expect(c.kind).toBe('not-measured');
    expect(c.headline).toContain('没测完');
    expect(c.notMeasured.length).toBeGreaterThan(0);
  });

  it('says there is no conclusion at all when the report carries no level', () => {
    const report = parse(sample(PASS));
    delete verdict(report).level;
    const c = conclude(report);
    expect(c.kind).toBe('not-measured');
    expect(c.headline).toContain('没有判定');
  });

  it('keeps a connection-layer failure out of the protocol list', () => {
    const report = parse(sample(FAIL_NO_TOOLS));
    verdict(report).failureLayer = 'connection';
    const c = conclude(report);
    expect(c.operational.join(' ')).toContain('连接层');
    expect(c.protocol.join(' ')).not.toContain('协议');
  });
});

describe('P0-6: the next step follows the cause, not the address', () => {
  const withStatus = (status: string): D03View['conclusion'] => {
    const report = parse(sample(FAIL_NO_TOOLS));
    firstFailure(report).httpStatus = status;
    delete firstFailure(report).fixId;
    return conclude(report);
  };

  it('sends a 402 reader to their balance, and never to the base path', () => {
    const c = withStatus('402');
    expect(c.operational.join(' ')).toContain('余额');
    expect(c.next).toContain('充值');
    // The clause under test is "no route advice": naming the address to say it should not change
    // is fine, telling the reader to rewrite a path is not.
    expect(c.next).not.toMatch(/改地址|换地址|base URL|base path|路由/);
  });

  it('sends a 503 reader to wait, because an upstream outage is not a configuration defect', () => {
    const c = withStatus('503');
    expect(c.operational.join(' ')).toContain('故障');
    expect(c.next).toContain('稍后重跑');
    expect(c.next).not.toMatch(/改地址|换地址|base URL|base path|路由/);
  });

  it('leads a 404 reader with the model, and only then mentions the address', () => {
    const c = withStatus('404');
    expect(c.next).toContain('先换模型');
    expect(c.next).toContain('/v1/models');
    const addressAt = c.next.indexOf('地址');
    expect(addressAt).toBeGreaterThan(c.next.indexOf('换模型'));
  });

  it('does not fall back to an operational sentence when a protocol defect is present', () => {
    const c = withStatus('200');
    expect(c.protocol.length).toBeGreaterThan(0);
    expect(c.operational).toHaveLength(0);
    expect(c.next).not.toContain('充值');
    expect(c.next).not.toContain('地址不用改');
  });
});

describe('R12-3 (second visual-gate round): an unfinished run is classified by what was measured', () => {
  /**
   * Measured against a real stub: a gateway that refuses 402 / 404 / 503 to every scenario leaves
   * the run partial (`incomplete: true`, `scope: partial`) with every recorded row carrying the
   * status. The frozen acceptance table (work order §二 R12-3) splits the outcomes into four
   * classes: an operational refusal is its own class — the report is about the endpoint or the
   * account, not about a gap in coverage — and 「真未测完」 now means one thing only: the run
   * stopped early with no critical failure recorded against it. Before this round both an
   * operational refusal and a protocol failure rendered as `not-measured tone-skip`.
   */
  const unfinishedWithStatus = (status: string): D03View['conclusion'] => {
    const report = parse(sample(FAIL_NO_TOOLS));
    for (const row of (report.assertions ?? []) as Array<Record<string, unknown>>) {
      if (row.status === 'fail') {
        row.httpStatus = status;
        delete row.fixId;
      }
    }
    verdict(report).incomplete = true;
    verdict(report).scope = 'partial';
    return conclude(report);
  };

  const FINISH_FIRST = '先把这次没测完的部分跑完';

  it('reads an unfinished 402 as an operational refusal, with the caveat behind the advice', () => {
    const c = unfinishedWithStatus('402');
    expect(c.kind).toBe('operational');
    expect(c.headline).toContain('402');
    expect(c.headline).toContain('卡在端点或账号侧');
    expect(c.next).toContain('充值');
    expect(c.next).toContain(FINISH_FIRST);
    // The advice is the first step; the unfinished part is the caveat behind it.
    expect(c.next.indexOf('充值')).toBeLessThan(c.next.indexOf(FINISH_FIRST));
  });

  it('leads an unfinished 404 with the model, and an unfinished 503 with a later retry', () => {
    const notFound = unfinishedWithStatus('404');
    expect(notFound.kind).toBe('operational');
    expect(notFound.next).toContain('先换模型');
    expect(notFound.next).toContain('/v1/models');
    expect(notFound.next.indexOf('换模型')).toBeLessThan(notFound.next.indexOf(FINISH_FIRST));
    const outage = unfinishedWithStatus('503');
    expect(outage.next).toContain('稍后重跑');
    expect(outage.next.indexOf('稍后重跑')).toBeLessThan(outage.next.indexOf(FINISH_FIRST));
  });

  it('reads a partial run with a critical protocol failure as a protocol verdict, not as a gap', () => {
    const report = parse(sample(FAIL_NO_TOOLS));
    verdict(report).incomplete = true;
    verdict(report).scope = 'partial';
    const c = conclude(report);
    // The freeze is explicit: 「真未测完」 means the run stopped early *and* nothing critical was
    // recorded against it. A critical protocol failure is a verdict even when the run is partial.
    expect(c.kind).toBe('unusable');
    expect(c.operational).toHaveLength(0);
    expect(c.protocol.length).toBeGreaterThan(0);
    expect(c.headline).toContain('不能用');
    expect(c.next).not.toContain('充值');
  });

  it('reads a partial run with nothing recorded against it as the only real 「没测完」', () => {
    const report = parse(sample(PASS));
    verdict(report).incomplete = true;
    verdict(report).scope = 'partial';
    const c = conclude(report);
    expect(c.kind).toBe('not-measured');
    expect(c.operational).toHaveLength(0);
    expect(c.protocol).toHaveLength(0);
    expect(c.headline).toContain('没测完');
    expect(c.next).toContain(FINISH_FIRST);
    expect(c.next).not.toContain('充值');
  });

  it('reads a critical connection-layer failure as 不能用 even when the run stopped early', () => {
    /*
     * The freeze's wording for 「真未测完」 is *incomplete and no critical failure recorded*. A
     * connection-layer failure lands in the operational group as a caveat (the request never
     * reached the endpoint) rather than in the protocol list, so under the earlier ladder the
     * `unfinished` fallback won and the page read as 「没测完」 — hiding that a required check had
     * already failed. `rank === 0` now reaches the verdict first.
     */
    const report = parse(sample(FAIL_NO_TOOLS));
    verdict(report).failureLayer = 'connection';
    verdict(report).incomplete = true;
    verdict(report).scope = 'partial';
    const c = conclude(report);
    expect(c.kind).toBe('unusable');
    expect(c.operational.join(' ')).toContain('连接层');
    expect(c.protocol).toHaveLength(0);
    expect(c.headline).toContain('不能用');
    expect(c.next).not.toContain(FINISH_FIRST);
  });
});

describe('how the page presents it', () => {
  const page = (raw: string): string => renderD03Page(buildD03View(raw));

  it('puts the conclusion above every other panel, with the class in words', () => {
    const html = page(sample(PASS));
    // The polish round added a second class for the tone; the class-of-record stays `usable`
    // and the headline keeps saying 能用, so a screenshot still carries the judgement.
    expect(html).toMatch(/class="panel conclusion usable tone-(pass|warn)"/);
    expect(html).toContain('能用');
    const conclusion = html.indexOf('class="panel conclusion');
    expect(conclusion).toBeGreaterThan(html.indexOf('class="banner'));
    expect(conclusion).toBeLessThan(html.indexOf('失败与注意事项'));
    expect(conclusion).toBeLessThan(html.indexOf('阅读这份报告时要注意的事'));
  });

  it('keeps operational and protocol causes in separate groups', () => {
    const report = parse(sample(FAIL_NO_TOOLS));
    firstFailure(report).httpStatus = '402';
    const html = page(JSON.stringify(report));
    expect(html).toContain('运营性问题（端点和账号的状态，不是协议不兼容）');
    expect(html).toContain('402 端点报告余额不足');
    expect(html).not.toContain('协议层不兼容');
  });

  it('shows a failure as three parts and folds the evidence away', () => {
    const html = page(sample(FAIL_NO_TOOLS));
    expect(html).toContain('发生了什么');
    expect(html).toContain('为什么');
    expect(html).toContain('下一步做什么');
    expect(html).toMatch(/<details class="evidence">\s*<summary>查看证据<\/summary>/);
    expect(html).not.toMatch(/<details class="evidence" open/);
  });

  it('marks an unfinished run as not measured on the page', () => {
    const report = parse(sample(PASS));
    verdict(report).incomplete = true;
    const html = page(JSON.stringify(report));
    expect(html).toContain('class="panel conclusion not-measured tone-skip"');
    expect(html).toContain('没测到的部分');
  });

  it('presents the archived tool-call sample as 不能用, not as an unfinished run', () => {
    /*
     * Freeze §二 R12-1 / §四 B2–B3: the archived sample is level NOT-READY with one critical
     * failure and `incomplete: true`. Its failing row is a missing tool call rather than a
     * dialect mismatch, so it never entered the protocol list — and the earlier ladder reached
     * 「没测完」 before deciding on the critical failure, so the page told the reader the run had
     * learned nothing. A critical failure is a verdict even when the run is partial.
     */
    const html = page(sample(FAIL_NO_TOOLS));
    expect(html).toContain('class="panel conclusion unusable tone-fail"');
    expect(html).toContain('不能用');
    expect(html).not.toContain('panel conclusion not-measured');
  });
});
