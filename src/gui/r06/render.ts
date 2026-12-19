/**
 * The R06 renderer: the export confirmation panel as HTML.
 *
 * It prints the four formats with the evidence behind each one, keeps the baseline
 * artifacts visibly apart from what this round re-checked, and repeats the frozen
 * rules a reader has to apply themselves — the file is what gets checked, and the
 * report-export and privacy-export vocabularies are never merged.
 */
import { esc, MISSING_TEXT } from '../shared/view-helpers.js';
import type { R06View } from '../r06-view.js';

export interface R06RenderOptions {
  css: string;
  homeHref: string;
  live?: boolean;
}

function formatRows(view: R06View): string {
  return view.formats
    .map(
      (entry) => `      <tr>
        <td class="fmt-name">${esc(entry.label)}</td>
        <td class="fmt-state"><span class="state-pill ${esc(entry.availability)}">${esc(entry.display)}</span></td>
        <td class="fmt-basis">${esc(entry.basis)}</td>
      </tr>`,
    )
    .join('\n');
}

function exportRows(view: R06View): string {
  if (view.exports.length === 0) {
    return `      <tr><td colspan="5" class="note">${esc(MISSING_TEXT)}</td></tr>`;
  }
  return view.exports
    .map(
      (entry) => `      <tr>
        <td>${esc(entry.format)}</td>
        <td>${esc(entry.sizeDisplay)}</td>
        <td class="mono">${esc(entry.sha256 === null ? MISSING_TEXT : entry.sha256)}</td>
        <td>${esc(entry.when === null ? MISSING_TEXT : entry.when)}</td>
        <td><span class="state-pill ${entry.phase === 'verified' ? 'ok' : 'warn'}">${esc(entry.phaseLabel)}</span> ${esc(entry.note)}</td>
      </tr>`,
    )
    .join('\n');
}

function factList(facts: R06View['recovery'], emptyText: string): string {
  if (facts.length === 0) {
    return `    <p class="note">${esc(emptyText)}</p>`;
  }
  return `    <ul class="fact-list">${facts
    .map(
      (entry) =>
        `<li><span class="state-pill ${entry.state}">${esc(entry.display)}</span> <strong>${esc(entry.label)}</strong> — ${esc(entry.basis)}</li>`,
    )
    .join('')}</ul>`;
}

export function renderR06Page(view: R06View, options: R06RenderOptions): string {
  const formatsSection = view.empty
    ? `  <section class="panel"><p class="note">${esc(view.emptyNote)}</p></section>`
    : `  <section class="panel">
    <h3>四种格式的可用性（每行都带依据）</h3>
    <table class="fmt-table">
      <thead><tr><th>格式</th><th>本版结论</th><th>依据</th></tr></thead>
      <tbody>
${formatRows(view)}
      </tbody>
    </table>
    <p class="note">${esc(view.finalFileRule)}</p>
  </section>
  <section class="panel">
    <h3>导出件留档</h3>
    <table class="export-table">
      <thead><tr><th>格式</th><th>大小</th><th>sha256</th><th>时间</th><th>阶段</th></tr></thead>
      <tbody>
${exportRows(view)}
      </tbody>
    </table>
    <p class="note">前置基线只能证明当时能生成，不能证明缺陷已消失；标为「本版已复核」的行才是本轮的结论。</p>
  </section>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>导出（R06）· codex-compat</title>
<style>${options.css}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>导出与隐私签发（R06）</h2>
    <p class="source-line">${esc(view.banner)}</p>
    <p class="source-line">证据来源：${esc(view.source)} · 生成时间：${esc(view.generatedAt ?? MISSING_TEXT)}</p>
  </header>
${formatsSection}
  <section class="panel">
    <h3>失败恢复与「目标不可写」</h3>
${factList(view.recovery, '本版没有留下失败恢复的复核记录。')}
  </section>
  <section class="panel">
    <h3>隐私确认的绑定状态</h3>
${factList(view.privacy, '本版没有留下隐私确认链路的复核记录。')}
    <p class="note">${esc(view.separationNote)}</p>
  </section>
${
  view.notDelivered.length === 0
    ? ''
    : `  <section class="panel">
    <h3>本版不交付的部分（明写，不用暗示）</h3>
    <ul class="list">${view.notDelivered.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
  </section>`
}
  <div class="action-bar">
    <a class="link" href="${esc(options.homeHref)}">回到新建检测（D01）</a>
    ${options.live === true ? '<span class="hint">本页由本地执行侧渲染；刷新即重新读取证据文件。</span>' : ''}
  </div>
</div>
</body>
</html>
`;
}
