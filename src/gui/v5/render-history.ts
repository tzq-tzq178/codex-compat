/**
 * The local history page: every finished run on this machine, newest first, with the same
 * headline the result page would show, a comparison against the previous run of the same
 * (masked) endpoint + model, and a way to verify again.
 *
 * The comparison text comes from `history.ts` (which reuses the report layer's baseline
 * rules). Nothing here draws a conclusion of its own.
 */
import { esc } from './strings.js';
import { renderV5Shell } from './render.js';
import type { HistoryComparison, HistoryEntry, HistoryReport } from './history.js';
import { canRerunDirectly, statusLabel } from './history.js';

export interface V5HistoryRow {
  entry: HistoryEntry;
  previous: HistoryEntry | null;
  comparison: HistoryComparison | null;
}

export interface V5HistoryOptions {
  css: string;
}

const STATE_LABEL: Record<string, string> = {
  pending: '运行中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
  unknown: '未完成',
};

function stateLabel(state: string): string {
  return STATE_LABEL[state] ?? '未完成';
}

function timeOf(value: string | null): string {
  if (value === null) return '时间未知';
  return value.replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

function checkTone(status: string): string {
  switch (status) {
    case 'passed':
      return 'ok';
    case 'failed':
      return 'bad';
    case 'running':
      return 'run';
    case 'unknown':
      return 'unknown';
    default:
      return 'idle';
  }
}

function checksBlock(entry: HistoryEntry): string {
  if (entry.checks === null) {
    return entry.kind === 'verify'
      ? `<p class="note">这份记录没有留下检查项，相关状态显示为「未知」。</p>`
      : '';
  }
  const items = entry.checks
    .map(
      (check) =>
        `<li class="setup-check" data-check="${esc(check.id)}" data-status="${esc(check.status)}"><span class="step-name">${esc(
          check.label,
        )}</span><span class="protocol-state ${checkTone(check.status)}">${esc(check.word)}</span>${
          check.detail === '' ? '' : `<span class="step-detail">${esc(check.detail)}</span>`
        }</li>`,
    )
    .join('');
  const stage =
    entry.failureStage === null || entry.failureStage === ''
      ? ''
      : `<p class="note">失败阶段：${esc(entry.failureStage)}</p>`;
  return `<ul class="setup-checks history-checks">${items}</ul>${stage}`;
}

function missingBlock(entry: HistoryEntry): string {
  if (entry.missingFields.length === 0) return '';
  return `<p class="note" data-missing="${esc(entry.missingFields.join(','))}">这份记录缺少：${esc(
    entry.missingFields.join('、'),
  )}（按「未知」处理，不用其它记录补猜）。</p>`;
}

function comparisonBlock(row: V5HistoryRow): string {
  if (row.entry.kind === 'verify') return '';
  if (row.previous === null) return '';
  if (row.comparison === null) {
    return `<p class="note">上次的报告不可读，无法对比。</p>`;
  }
  const comparison = row.comparison;
  const changedRows = comparison.changed
    .map(
      (change) =>
        `<tr><td>${esc(change.name)}</td><td>${esc(statusLabel(change.from))} → ${esc(statusLabel(change.to))}</td><td>${esc(
          change.kind === 'regression' ? '变差' : change.kind === 'improvement' ? '变好' : '不同',
        )}</td></tr>`,
    )
    .join('');
  const changedTable =
    comparison.changed.length === 0
      ? ''
      : `<details class="history-changes"><summary>逐项变化（${String(comparison.changed.length)} 项）</summary><div class="table-wrap"><table><thead><tr><th>检查项</th><th>上次 → 这次</th><th>方向</th></tr></thead><tbody>${changedRows}</tbody></table></div></details>`;
  const counts =
    comparison.regressions + comparison.improvements === 0
      ? '没有变差或变好的检查项。'
      : `变差 ${String(comparison.regressions)} 项 · 变好 ${String(comparison.improvements)} 项`;
  return `<div class="history-compare">
    <p class="history-direction" data-direction="${esc(comparison.direction)}">${esc(comparison.directionLabel)} <span class="muted">对比 ${esc(timeOf(comparison.previousStartedAt))} 那次</span></p>
    <p class="note">${esc(counts)}</p>
    ${changedTable}
  </div>`;
}

export function renderV5HistoryPage(rows: V5HistoryRow[], options: V5HistoryOptions): string {
  const empty =
    rows.length === 0
      ? `<section class="panel empty" id="historyEmpty">
          <p class="empty-title">还没有检测记录</p>
          <p class="note">每次检测结束后会自动记在这里，只存在本机。真实检测的地址会脱敏，Key 不会写进来。</p>
          <a class="text-link" href="/">去检测一个端点</a>
        </section>`
      : '';
  const list =
    rows.length === 0
      ? ''
      : `<ol class="history-list" id="historyList">${rows
          .map((row) => {
            const entry = row.entry;
            const tag = entry.kind === 'verify' ? '接入验证' : entry.mode === 'mock' ? '模拟' : '真实';
            const stateWord = entry.statusWord ?? stateLabel(entry.state);
            const rerun =
              entry.kind === 'verify'
                ? `<a class="text-link" href="/setup" data-rerun-verify="${esc(entry.runId)}">去接入向导重新验证</a>`
                : canRerunDirectly(entry)
                  ? `<form method="post" action="/history/rerun" class="inline-form history-rerun">
                  <input type="hidden" name="runId" value="${esc(entry.runId)}">
                  <button type="submit" class="secondary">重新验证（模拟，不发真实请求）</button>
                </form>`
                  : `<a class="text-link" href="/?mode=real${entry.model === null ? '' : `&model=${encodeURIComponent(entry.model)}`}" data-rerun-real="${esc(entry.runId)}">重新检测（需重新填写地址与 Key）</a>`;
            return `<li class="panel history-item" data-run="${esc(entry.runId)}" data-kind="${esc(entry.kind)}" data-verdict="${esc(entry.verdictKind)}">
              <div class="history-head">
                <a class="history-link" href="/report/${esc(entry.runId)}">${esc(entry.headline)}</a>
                <span class="history-tag">${esc(tag)}</span>
              </div>
              <p class="meta-line"><span>${esc(timeOf(entry.startedAt))}</span><span class="dot" aria-hidden="true">·</span><span>${esc(
                stateWord,
              )}</span>${
                entry.model === null ? '' : `<span class="dot" aria-hidden="true">·</span><span>模型 ${esc(entry.model)}</span>`
              }<span class="dot" aria-hidden="true">·</span><span>端点 ${esc(entry.endpointDisplay)}</span>${
                entry.configId === null ? '' : `<span class="dot" aria-hidden="true">·</span><span>配置 ${esc(entry.configId)}</span>`
              }</p>
              ${checksBlock(entry)}
              ${missingBlock(entry)}
              ${comparisonBlock(row)}
              <div class="actions-row history-actions">
                <a class="text-link" href="/report/${esc(entry.runId)}">${entry.kind === 'verify' ? '查看记录' : '查看报告'}</a>
                ${rerun}
              </div>
            </li>`;
          })
          .join('')}</ol>`;
  const body = `
<section class="hero">
  <p class="eyebrow">运行历史</p>
  <h1>最近的检测记录</h1>
  <p class="lede">每条都是本机的一次检测或接入验证：结论与结果页同源，不重新判定。点一条查看完整报告。</p>
</section>
<section class="panel" id="historyExport">
  <p class="note">历史报告把每条记录的标识、时间、检查项、状态、失败阶段和缺失字段汇总在一处；不含 Key，端点地址已去掉查询串。</p>
  <div class="actions-row">
    <a class="text-link" href="/history/export.json">历史报告（JSON）</a>
    <a class="text-link" href="/history/export.md">历史报告（Markdown）</a>
  </div>
</section>
${empty}
${list}
`;
  const script = `(function () {
  // A real run never keeps its key, so "verify again" on a real entry can only reopen the
  // detect page — and it must not carry the masked address back into the form.
  var links = document.querySelectorAll('[data-rerun-real]');
  for (var i = 0; i < links.length; i += 1) {
    links[i].addEventListener('click', function () {
      try { window.sessionStorage.removeItem('cc_v5_expired'); } catch (error) {}
    });
  }
})();`;
  return renderV5Shell({ css: options.css, title: 'codex-compat · 运行历史', active: 'detect', body, script });
}

function mdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * The history report: one line per record with what a reviewer compares item by item. It repeats
 * the page's own fields and nothing else — no key, no request headers, no response bodies.
 */
export function renderHistoryReportMarkdown(report: HistoryReport): string {
  const lines: string[] = [
    '# codex-compat 历史报告',
    '',
    `- 生成时间：${report.generatedAt}`,
    `- 记录数：${String(report.rows.length)}`,
    '- 字段说明：状态为验证记录的五词状态；报告运行的结论看「结论」列；缺失字段按「未知」处理。',
    '',
    '| 记录标识 | 类型 | 入口 | 时间 | 状态 | 失败阶段 | 配置 | 检查项 | 缺失字段 | 结论 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of report.rows) {
    const checks =
      row.checks === null
        ? '（无检查项记录）'
        : row.checks.map((check) => `${check.label}=${check.word}`).join('；');
    lines.push(
      `| ${mdCell(row.id)} | ${row.kind === 'verify' ? '接入验证' : '报告运行'} | ${mdCell(row.entry)} | ${mdCell(
        row.startedAt ?? '未知',
      )} | ${mdCell(row.status ?? row.verdictKind)} | ${mdCell(row.failureStage ?? '—')} | ${mdCell(
        row.configId ?? '无',
      )} | ${mdCell(checks)} | ${mdCell(row.missingFields.length === 0 ? '—' : row.missingFields.join('、'))} | ${mdCell(
        row.headline,
      )} |`,
    );
  }
  lines.push('', '本报告不含 API Key、请求头或响应正文。', '');
  return lines.join('\n');
}
