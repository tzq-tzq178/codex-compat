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
import type { HistoryComparison, HistoryEntry } from './history.js';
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

function comparisonBlock(row: V5HistoryRow): string {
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
            const rerun = canRerunDirectly(entry)
              ? `<form method="post" action="/history/rerun" class="inline-form history-rerun">
                  <input type="hidden" name="runId" value="${esc(entry.runId)}">
                  <button type="submit" class="secondary">重新验证（模拟，不发真实请求）</button>
                </form>`
              : `<a class="text-link" href="/?mode=real${entry.model === null ? '' : `&model=${encodeURIComponent(entry.model)}`}" data-rerun-real="${esc(entry.runId)}">重新检测（需重新填写地址与 Key）</a>`;
            return `<li class="panel history-item" data-run="${esc(entry.runId)}" data-verdict="${esc(entry.verdictKind)}">
              <div class="history-head">
                <a class="history-link" href="/report/${esc(entry.runId)}">${esc(entry.headline)}</a>
                <span class="history-tag">${entry.mode === 'mock' ? '模拟' : '真实'}</span>
              </div>
              <p class="meta-line"><span>${esc(timeOf(entry.startedAt))}</span><span class="dot" aria-hidden="true">·</span><span>${esc(
                stateLabel(entry.state),
              )}</span>${
                entry.model === null ? '' : `<span class="dot" aria-hidden="true">·</span><span>模型 ${esc(entry.model)}</span>`
              }<span class="dot" aria-hidden="true">·</span><span>端点 ${esc(entry.endpointDisplay)}</span></p>
              ${comparisonBlock(row)}
              <div class="actions-row history-actions">
                <a class="text-link" href="/report/${esc(entry.runId)}">查看报告</a>
                ${rerun}
              </div>
            </li>`;
          })
          .join('')}</ol>`;
  const body = `
<section class="hero">
  <p class="eyebrow">运行历史</p>
  <h1>最近的检测记录</h1>
  <p class="lede">每条都是本机已经结束的一次检测：结论与结果页同源，不重新判定。点一条查看完整报告。</p>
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
