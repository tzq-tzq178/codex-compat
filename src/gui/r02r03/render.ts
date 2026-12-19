/**
 * The R02 / R03 renderers: string → HTML for the import-and-confirm page and the
 * processing page.
 *
 * Neither renderer computes a state. Both print what the view model decided, and both
 * print the *same* task id and content fingerprint, so a reader comparing the two pages
 * can see for themselves that there is one task state behind them.
 */
import { esc } from '../shared/view-helpers.js';
import type { PrivacyLayer, R02View, R03View, RecoveryOption } from '../r02r03-view.js';

export interface WorkflowRenderOptions {
  css: string;
  homeHref: string;
  /** Where the local execution side takes the preview/edit/cancel operations. */
  opsPath: string;
  live?: boolean;
}

function layerRow(layer: PrivacyLayer): string {
  const stateWord = layer.state === 'unverifiable' ? '无法核实' : layer.state === 'missing' ? '未提供' : '可核对';
  return `      <tr>
        <td class="dim-name">${esc(layer.label)}</td>
        <td class="dim-state"><span class="state-pill ${layer.state === 'shown' ? 'ok' : 'unknown'}">${esc(stateWord)}</span></td>
        <td class="dim-value">${esc(layer.value)}</td>
        <td class="dim-basis">${esc(layer.basis)}</td>
      </tr>`;
}

function recoveryLine(option: RecoveryOption): string {
  const mark = option.available ? '可用' : '不可用';
  return `      <li><span class="state-pill ${option.available ? 'ok' : 'unknown'}">${mark}</span> ${esc(option.label)} — ${esc(option.note)}</li>`;
}

function defectBlock(notes: string[]): string {
  if (notes.length === 0) return '';
  return `    <section class="panel">
      <h4>未关闭的缺陷（状态文字不算关闭）</h4>
      <ul class="list">${notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>
    </section>`;
}

export function renderR02Page(view: R02View, options: WorkflowRenderOptions): string {
  const blockers =
    view.confirmBlockers.length === 0
      ? ''
      : `\n    <ul class="list">${view.confirmBlockers.map((blocker: string) => `<li>${esc(blocker)}</li>`).join('')}</ul>`;
  const confirmForm = options.live === true
    ? `    <form class="action-bar" method="post" action="${esc(options.opsPath)}">
      <input type="hidden" name="op" value="confirm">
      <button type="submit" ${view.canConfirm ? '' : 'disabled'}>${esc(view.confirmAction)}</button>
      <span class="hint">确认动作本身不发起任何模型调用；它只记录"这份内容可以外发"。</span>
    </form>
    <form class="action-bar" method="post" action="${esc(options.opsPath)}">
      <input type="hidden" name="op" value="cancel">
      <button type="submit" class="secondary">取消这次任务（不发任何请求）</button>
    </form>`
    : '    <p class="note">本页以文件方式打开，只展示：确认与取消由本地执行侧提供。</p>';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>导入与预览确认 (R02) · codex-compat</title>
<style>${options.css}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>导入 · 预览 · 发送确认（R02）</h2>
    <p class="source-line">任务 ${esc(view.taskId)} · ${esc(view.stageWord)} · 来源文件 ${esc(view.sourceFile)}</p>
    <p class="source-line">${esc(view.mockNote)}</p>
    <div class="banner unknown"><span class="glyph">静态</span><div>${esc(view.boundaryNote)}</div></div>
  </header>
  <section class="panel">
    <h3>分辨率三层（必须能各自核对）</h3>
    <table class="dim-table">
      <thead><tr><th>层</th><th>状态</th><th>内容</th><th>依据</th></tr></thead>
      <tbody>
${view.layers.map(layerRow).join('\n')}
      </tbody>
    </table>
    <p class="note">预览层写作「${esc(view.previewLabel)}」：加框的原图不是打码图片，本页不把两者混为一谈。</p>
    <p class="note">本页只写可核对的事实：无法核实的内容一律写「无法核实」，不作任何脱敏承诺，也不把加框预览当作打码结果。</p>
    <p class="source-line">${esc(view.framesLine)}</p>
  </section>
  <section class="panel">
    <h3>外发范围</h3>
    <p>${esc(view.outboundScope)}</p>
    <p class="source-line">${esc(view.modelCallsLine)}</p>
  </section>
  <section class="panel">
    <h3>确认</h3>
    <p>确认时间：${esc(view.confirmedBy)} · ${esc(view.confirmation.note)}</p>${blockers}
${confirmForm}
  </section>
${defectBlock(view.defectNotes)}
  <div class="action-bar">
    <a class="link" href="/r03">查看处理与恢复（R03）</a>
    <a class="link" href="${esc(options.homeHref)}">回到新建检测（D01）</a>
  </div>
</div>
</body>
</html>
`;
}

export function renderR03Page(view: R03View, options: WorkflowRenderOptions): string {
  const failure =
    view.failure === null
      ? '    <p class="note">本任务没有失败记录。</p>'
      : `    <p><strong>失败阶段：</strong>${esc(view.failure.stageWord)}</p>
    <p><strong>原因：</strong>${esc(view.failure.reason)}</p>
    <ul class="list">${view.failure.recoveries.map(recoveryLine).join('\n')}</ul>
    <p class="note">可执行的恢复动作：${view.failure.available.length === 0 ? '本构建没有可用恢复动作（不列出做不到的选项）' : esc(view.failure.available.map((option) => option.label).join('、'))}</p>`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>处理与恢复 (R03) · codex-compat</title>
<style>${options.css}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>处理 · 失败 · 恢复（R03）</h2>
    <p class="source-line">任务 ${esc(view.taskId)} · ${esc(view.stageWord)}</p>
    <p class="source-line">${esc(view.mockNote)}</p>
    <div class="banner unknown"><span class="glyph">静态</span><div>${esc(view.boundaryNote)}</div></div>
  </header>
  <section class="panel">
    <h3>进度</h3>
    <p>${esc(view.progressLine)}</p>
    <p class="source-line">${esc(view.modelCallsLine)}</p>
  </section>
  <section class="panel">
    <h3>失败与恢复</h3>
${failure}
  </section>
  <section class="panel">
    <h3>与 R02 是同一份任务状态</h3>
    <p>内容指纹：${esc(view.contentFingerprint)} · 确认${view.confirmationValid ? '有效' : '已失效'}</p>
    <p class="note">两页引用同一任务状态：这里显示的指纹就是 R02 上确认过的那份内容的指纹；它们不同时，确认即视为失效。</p>
  </section>
${defectBlock(view.defectNotes)}
  <div class="action-bar">
    <a class="link" href="/r02">回到导入与确认（R02）</a>
    <a class="link" href="${esc(options.homeHref)}">回到新建检测（D01）</a>
  </div>
</div>
</body>
</html>
`;
}
