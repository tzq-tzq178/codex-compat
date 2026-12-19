/**
 * The D04 renderer. It draws a plain list and one detail pane; there is deliberately no
 * search box, no tag control and no bulk action, because the frozen matrix keeps them
 * out of the first version. What it must show is the snapshot/current split and the
 * mock badge, and it must lose the action on a row whose file is gone or that expired.
 */
import { esc } from '../shared/view-helpers.js';
import type { D04EntryView, D04Field, D04View } from '../d04-view.js';

export interface D04RenderOptions {
  css: string;
  homeHref: string;
  /** The selected record, when the page was opened with a run id. */
  selected?: D04EntryView | null;
  live?: boolean;
}

function fieldList(rows: D04Field[]): string {
  return rows
    .map((row) => `      <div class="fact"><span class="k">${esc(row.label)}</span><span class="v">${esc(row.value)}</span></div>`)
    .join('\n');
}

function listRow(entry: D04EntryView): string {
  const atLabel = entry.at === null ? '—' : esc(entry.atDisplay);
  const modeCell = entry.mock
    ? `<span class="task-id">模拟</span> <span class="badge warn">模拟（不外发）</span>`
    : esc(entry.modeWord);
  const reportCell = entry.reportPresent ? `存在（${esc(entry.reportPath)}）` : '缺失';
  const actionCell = entry.openHref === null
    ? `<span class="state-pill unknown">无动作</span> <span class="note">${esc(entry.actionsNote)}</span>`
    : `<a class="link" href="${esc(entry.openHref)}">打开报告</a> <a class="link" href="/d04?run=${esc(entry.runId)}">详情</a>`;
  return `      <tr${entry.stale ? ' class="row-stale"' : ''}>
        <td class="task-id">${esc(entry.runId)}</td>
        <td>${atLabel}</td>
        <td>${modeCell}</td>
        <td>${esc(entry.stateWord)}</td>
        <td>${esc(entry.verdictLevel)}</td>
        <td>${reportCell}</td>
        <td>${actionCell}</td>
      </tr>`;
}

function detailPanel(entry: D04EntryView, options: D04RenderOptions): string {
  const staleLine = entry.stale ? `<p class="banner error">记录已过期：只有查看入口，不能作为继续操作的入口。</p>` : '';
  const gate = entry.openHref === null
    ? `<p class="note">${esc(entry.actionsNote)}</p>`
    : `<p class="note"><a class="link" href="${esc(entry.openHref)}">打开报告（只读）</a> · <a class="link" href="${esc(options.homeHref)}">用当前配置重新检测（走 D01 的预检与确认，不会隐式发出请求）</a></p>`;
  const configBlock = entry.configMissing
    ? `<p class="note">本次运行的配置快照未记录（更早的记录没有写入 config）：只显示报告里的脱敏字段。</p>`
    : `<div class="fact-list">\n${fieldList(entry.configRows)}\n    </div>`;
  return `  <section class="panel" data-run="${esc(entry.runId)}">
${staleLine}
    <h3>记录 ${esc(entry.runId)} · 检测时快照</h3>
    <p class="source-line">开始时间：${esc(entry.atDisplay)} · 模式：${esc(entry.modeWord)} · 状态：${esc(entry.stateWord)}</p>
    ${configBlock}
    <h3>脱敏配置查看（报告内已脱敏字段）</h3>
    <div class="fact-list">
${fieldList(entry.redactionRows)}
    </div>
    <p class="note">${esc(entry.ceilingNote)}</p>
    <p class="source-line">判定：${esc(entry.verdictLevel)} · 报告文件：${esc(entry.reportPath)}（${entry.reportPresent ? '存在' : '缺失'}）</p>
${gate}
  </section>`;
}

export function renderD04Page(view: D04View, options: D04RenderOptions): string {
  const selected = options.selected ?? null;
  const rows = view.entries.map(listRow).join('\n');
  const listBody = view.empty
    ? `      <tr><td colspan="7" class="note">${esc(view.emptyNote)}</td></tr>`
    : rows;
  const unreadable = view.unreadableCount > 0 ? `  <p class="banner warn">${esc(view.unreadableNote)}</p>` : '';
  const detail = selected === null ? '' : `\n${detailPanel(selected, options)}`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>报告历史（D04 降级版） · codex-compat</title>
<style>${options.css}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>报告历史（D04 · 降级版）</h2>
    <p class="source-line">${esc(view.sourceNote)}</p>
    <p class="note">${esc(view.boundaryNote)}</p>
    <p class="note">${esc(view.snapshotNote)}</p>
    <p class="note">${esc(view.missingFileNote)}</p>
  </header>
${unreadable}
  <section class="panel">
    <h3>现有报告</h3>
    <table class="row-table">
      <thead>
        <tr><th>运行编号</th><th>时间</th><th>模式</th><th>状态</th><th>判定</th><th>报告文件</th><th>动作</th></tr>
      </thead>
      <tbody>
${listBody}
      </tbody>
    </table>
  </section>
  <section class="panel">
    <h3>当前输入（只读对照）</h3>
    <div class="fact-list">
${fieldList(view.currentRows)}
    </div>
    <p class="note">${esc(view.currentNote)}</p>
  </section>${detail}
  <div class="action-bar">
    <a class="link" href="${esc(options.homeHref)}">回到新建检测（D01）</a>
    ${options.live === true ? '<span class="hint">本页由本地执行侧渲染；刷新即重新读取运行记录。</span>' : ''}
  </div>
</div>
</body>
</html>
`;
}
