/**
 * The R01 renderer: string → HTML, like the other pages.
 *
 * It prints the five dimensions as five rows and refuses to summarise them. Nothing
 * here computes a status: whatever the view model decided is what a reader sees, and a
 * dimension with no evidence prints `未提供` rather than a green tick.
 */
import { esc, MISSING_TEXT } from '../shared/view-helpers.js';
import type { R01Project, R01View } from '../r01-view.js';

export interface R01RenderOptions {
  /** Inlined CSS, so the page stays one file. */
  css: string;
  /** Where the button goes back to. */
  homeHref: string;
  /** True when the page is served by the local execution side rather than read as a file. */
  live?: boolean;
}

const STATE_WORDS: Record<string, string> = {
  ok: '有依据',
  warn: '需注意',
  unknown: MISSING_TEXT,
  stale: '已过期',
};

function dimensionRows(project: R01Project): string {
  return project.dimensions
    .map(
      (entry) => `      <tr>
        <td class="dim-name">${esc(entry.label)}</td>
        <td class="dim-state"><span class="state-pill ${entry.missing ? 'unknown' : entry.state}">${esc(STATE_WORDS[entry.state] ?? entry.state)}</span></td>
        <td class="dim-value">${esc(entry.display)}</td>
        <td class="dim-basis">${esc(entry.basis)}</td>
      </tr>`,
    )
    .join('\n');
}

function projectPanel(project: R01Project): string {
  const staleBanner = project.stale
    ? `<p class="banner error">快照已过期${project.staleReason === null ? '' : `（${esc(project.staleReason)}）`}：本页不给该项目提供任何后续操作。</p>`
    : '';
  const notes = project.notes.length === 0 ? '' : `\n    <ul class="list">${project.notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>`;
  return `  <section class="panel" data-project="${esc(project.id)}">
${staleBanner}
    <h3>${esc(project.name)}</h3>
    <p class="source-line">来源：${esc(project.source)} · 快照时间：${esc(project.snapshotAt ?? MISSING_TEXT)} · 未采集维度：${project.missingDimensions}</p>
    <table class="dim-table">
      <thead>
        <tr><th>维度</th><th>状态</th><th>值</th><th>依据（可核对）</th></tr>
      </thead>
      <tbody>
${dimensionRows(project)}
      </tbody>
    </table>
    <p class="note">${esc(project.actionNote)}</p>${notes}
  </section>`;
}

export function renderR01Page(view: R01View, options: R01RenderOptions): string {
  const body = view.empty
    ? `  <section class="panel"><p class="note">${esc(view.emptyNote)}</p></section>`
    : view.projects.map(projectPanel).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>项目视图 (R01) · codex-compat</title>
<style>${options.css}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>项目视图（R01）</h2>
    <p class="source-line">${esc(view.banner)}</p>
  </header>
  <p class="note">${esc(view.separationNote)}</p>
  <p class="note">${esc(view.snapshotNote)}</p>
${body}
  <div class="action-bar">
    <a class="link" href="${esc(options.homeHref)}">回到新建检测（D01）</a>
    ${options.live === true ? '<span class="hint">本页由本地执行侧渲染；刷新即重新读取快照文件。</span>' : ''}
  </div>
</div>
</body>
</html>
`;
}
