/**
 * The D02 page: what the execution side serves while (and after) a check runs.
 * Every state it prints is the execution side's own state — the page polls that
 * JSON and reloads when it changes rather than animating progress of its own.
 */
import { esc } from '../shared/view-helpers.js';
import type { D02View } from '../d02-view.js';

export interface D02RenderOptions {
  css: string;
  /** Absolute JSON path the page polls; the runner serves it. */
  /** null when the record came from disk: there is no live process to poll. */
  pollPath: string | null;
  /** Absolute path the stop form posts to. */
  /** null when the record came from disk: there is nothing left to stop. */
  stopPath: string | null;
  /** Where to read the rendered report from, when one exists. */
  reportHref: string;
  /** Where the "run again" link goes. */
  newRunHref: string;
}

function stateClass(state: D02View['state']): string {
  switch (state) {
    case 'running':
      return 'banner live';
    case 'stopping':
      return 'banner unknown';
    case 'stopped':
      return 'banner unknown';
    case 'failed':
      return 'banner error';
    default:
      return 'banner';
  }
}

export function renderD02Page(view: D02View, options: D02RenderOptions): string {
  const pills = view.scenarioRows
    .map(
      (row) =>
        `<span class="state-pill ${row.status}">${esc(row.label)} · ${esc(row.statusLabel)}</span>`,
    )
    .join('\n      ');

  const scenarioNotes = view.scenarioRows
    .map((row) => `<li><strong>${esc(row.label)}（${esc(row.statusLabel)}）</strong>：${esc(row.note)}</li>`)
    .join('\n      ');

  const counts = view.counts
    .map(
      (entry) =>
        `<div class="count${entry.missing ? ' missing' : ''}"><span class="label">${esc(entry.label)}</span><span class="value">${esc(
          entry.value,
        )}</span></div>`,
    )
    .join('\n      ');

  const recovery = view.recoveryOptions
    .map(
      (option) =>
        `<li><strong>${esc(option.label)}</strong>（${option.available ? '可用' : '当前不可用'}）：${esc(option.note)}</li>`,
    )
    .join('\n      ');

  const timeline =
    view.notes.length === 0
      ? '<p class="note">执行侧还没有记录事件。</p>'
      : `<div class="timeline">\n      ${view.notes
          .map((note) => `<p class="entry"><span class="at">${esc(note.at)}</span>${esc(note.text)}</p>`)
          .join('\n      ')}\n    </div>`;

  const stopForm = view.canStop && options.stopPath !== null
    ? `<form method="post" action="${esc(options.stopPath)}"><button type="submit">请求停止</button></form>`
    : `<button type="submit" disabled>请求停止</button>`;

  const report = view.reportAvailable
    ? `<p>报告：<a href="${esc(options.reportHref)}">${esc(view.reportPath)}</a></p>`
    : `<p class="note">尚无报告：${esc(view.reportPath)}</p>`;

  const disconnected = view.disconnected
    ? '<p class="banner error"><span class="glyph">!</span> 执行侧连接已断开：页面显示的可能是上一次取到的状态，不代表执行侧仍在运行。</p>'
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>codex-compat · 检测进行中</title>
<style>${options.css}</style>
</head>
<body class="page flow run">
<header class="header">
  <h1>检测进行中</h1>
  <p class="meta">运行 ${esc(view.runId)} · 模式：${esc(view.modeLabel)} · 开始 ${esc(view.startedAt)} · 结束 ${esc(
    view.endedAt,
  )}</p>
  <p class="meta">${esc(view.modeNote)}</p>
</header>
${disconnected}
<p class="${stateClass(view.state)}"><span class="glyph">●</span> 状态：${esc(view.stateLabel)} — ${esc(view.stateNote)}</p>
<section class="panel">
  <h3>进度与计数</h3>
  <p class="note">${esc(view.denominatorNote)}</p>
  <div class="pill-row">
      ${pills}
  </div>
  <div class="counts">
      ${counts}
  </div>
  <ul class="list">
      ${scenarioNotes}
  </ul>
  <ul class="list">
      ${view.countsSemantics.map((line) => `<li>${esc(line)}</li>`).join('\n      ')}
  </ul>
</section>
<section class="panel">
  <h3>停止与恢复</h3>
  <p class="note">${esc(view.stopNote)}</p>
  <p class="note">${esc(view.cancelNote)}</p>
  <p class="note">${esc(view.resumeNote)}</p>
  <div class="action-bar">
    ${stopForm}
    <a href="${esc(options.newRunHref)}">重新检测</a>
  </div>
  <ul class="list">
      ${recovery}
  </ul>
</section>
${view.failureSummary === null ? '' : `<section class="panel">
  <h3>失败原因</h3>
  <p class="note">${esc(view.failureSummary)}</p>
  <p class="note">这条摘要来自执行侧吸入的运行报告（判定等级、未完成标记、场景 skippedReason 与失败断言），不是 stderr 的最后一行；成功运行不显示本段。</p>
</section>
`}<section class="panel">
  <h3>生命周期日志</h3>
  ${timeline}
</section>
<section class="panel">
  <h3>结果与退出码</h3>
  ${report}
  <p class="note">${esc(view.exitCodeNote)}</p>
  <p class="note">结果页只解释执行侧给出的判定与证据；本页不重复判定，也不把「已完成」当作「通过」。</p>
</section>
<details class="panel technical">
  <summary>技术详情</summary>
  <p class="note">页面代号（只出现在验收记录与技术详情里）：D02 运行页 · D01 首次流程 · D03 结果 · R01 工作区 · R06 导出。</p>  <p class="note">本页为运行页：轮询执行侧状态、不重算判定；计数口径见上面的「进度与计数」。</p>
</details>
<script>
(function () {
  var state = ${JSON.stringify(view.state)};
  var pollPath = ${JSON.stringify(options.pollPath)};
  function probe() {
    if (pollPath === null) { return; }
    fetch(pollPath, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (snapshot) {
        if (!snapshot) { document.body.dataset.poll = 'unavailable'; return; }
        document.body.dataset.poll = 'ok';
        if (snapshot.state && snapshot.state !== state) { location.reload(); }
      })
      .catch(function () { document.body.dataset.poll = 'unavailable'; });
  }
  if (pollPath !== null && (state === 'running' || state === 'stopping' || state === 'pending')) {
    setInterval(probe, 1500);
    probe();
  }
})();
</script>
</body>
</html>`;
}
