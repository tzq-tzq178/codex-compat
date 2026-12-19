/**
 * The D01 page: the form the execution side serves at `/`, plus the precheck it
 * just computed and the command it would run. The page never carries a key
 * value — only the variable name — and its start button says out loud whether
 * the run sends requests.
 */
import { esc } from '../shared/view-helpers.js';
import type { D01View } from '../d01-view.js';

export interface D01Values {
  mode: string;
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  scenarios: string[];
  mockScenario: string;
  maxRequests: string;
  timeout: string;
  idleTimeout: string;
  maxResponseBytes: string;
  minLevel: string;
  /** Whether the two consent checkboxes are ticked; only sent back for the flag the endpoint needs. */
  allowPrivate: boolean;
  allowRemote: boolean;
}

export interface D01RenderOptions {
  /** Inlined shared CSS plus the form stylesheet, so the page is one file. */
  css: string;
  /** Where the form posts back to, and where the run form posts to. */
  precheckAction: string;
  runAction: string;
  /** What the execution side is, printed in the page meta. */
  serveNote: string;
  /** Identifies this precheck round; the start form carries it back so the run reuses the parsed config. */
  runId: string;
  values: D01Values;
  /** True once the runner is driving a run, so the start button is not offered twice. */
  runInFlight: boolean;
}

const MODES: Array<{ value: string; label: string }> = [
  { value: 'mock', label: '模拟（内置假端点，不外发）' },
  { value: 'real', label: '真实端点（会外发请求）' },
];

function checked(condition: boolean): string {
  return condition ? ' checked' : '';
}

export function renderD01Page(view: D01View, options: D01RenderOptions): string {
  const banner =
    view.mode === 'mock'
      ? '<p class="banner mock"><span class="glyph">●</span> 模拟模式：本次运行不会发出任何网络请求，报告会带模拟标识。</p>'
      : view.mode === 'real'
        ? '<p class="banner live"><span class="glyph">●</span> 真实模式：本次运行会向所选端点发出请求。</p>'
        : '<p class="banner unknown"><span class="glyph">?</span> 尚未选择模式：模拟不外发，真实端点会外发。两种模式的配置不会互相继承。</p>';

  const blockers = view.blockers.length === 0
    ? ''
    : `<p class="banner error"><span class="glyph">!</span> 尚不能启动：${esc(view.blockers.join('；'))}</p>`;

  const rows = view.rows
    .map(
      (row) => `<tr>
      <td>${esc(row.label)}</td>
      <td class="mono">${esc(row.value)}</td>
      <td><span class="status-pill ${row.state === 'ok' ? 'pass' : row.state === 'warn' ? 'warn' : 'fail'}">${
        row.state === 'ok' ? '可用' : row.state === 'warn' ? '注意' : row.state === 'missing' ? '未提供' : '已拒绝'
      }</span></td>
      <td class="note">${esc(row.note)}</td>
    </tr>`,
    )
    .join('\n');

  const choices = view.choices
    .map(
      (choice) => `<label><input type="checkbox" name="scenarios" value="${esc(choice.id)}"${checked(choice.selected)}> ${esc(
        choice.label,
      )}</label>`,
    )
    .join('\n');

  const args =
    view.args.length === 0
      ? `<p class="note">表单未就绪，因此没有可预览的命令。预检通过后这里会显示执行侧将运行的确切参数。</p>`
      : `<pre class="args">${esc(`codex-compat ${view.args.join(' ')}`)}</pre>`;

  const start = view.ready
    ? options.runInFlight
      ? '<p class="hint">已有一个运行在进行中；本页不重复提交。</p>'
      : `<form method="post" action="${esc(options.runAction)}"><button type="submit">${esc(view.startLabel)}</button></form>`
    : `<button type="submit" disabled>${esc(view.startLabel)}</button>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>codex-compat · 新建检测（D01）</title>
<style>${options.css}</style>
</head>
<body class="page">
<header class="header">
  <h1>新建检测（D01）</h1>
  <p class="meta">${esc(options.serveNote)} · 本页由本地执行侧渲染；页面本身不发网络请求，只有你点「开始」才会由执行侧发起。</p>
</header>
${banner}
${blockers}
<section class="panel">
  <h3>配置</h3>
  <form method="post" action="${esc(options.precheckAction)}">
    <input type="hidden" name="runId" value="${esc(options.runId)}">
    <div class="form-grid">
      <label for="mode">模式</label>
      <select id="mode" name="mode">
        <option value="">（未选择）</option>
        ${MODES.map((m) => `<option value="${esc(m.value)}"${options.values.mode === m.value ? ' selected' : ''}>${esc(m.label)}</option>`).join('\n        ')}
      </select>

      <label for="baseUrl">端点 base-url（真实模式才使用）</label>
      <input type="text" id="baseUrl" name="baseUrl" value="${esc(options.values.baseUrl)}" placeholder="https://example.invalid/v1">

      <label for="model">模型</label>
      <input type="text" id="model" name="model" value="${esc(options.values.model)}" placeholder="（留空用执行侧默认值）">

      <label for="apiKeyEnv">密钥引用（只填变量名）</label>
      <input type="text" id="apiKeyEnv" name="apiKeyEnv" value="${esc(options.values.apiKeyEnv)}" placeholder="MY_API_KEY">

      <label for="mockScenario">模拟场景（模拟模式才使用）</label>
      <input type="text" id="mockScenario" name="mockScenario" value="${esc(options.values.mockScenario)}" placeholder="pass">

      <label for="maxRequests">请求预算</label>
      <input type="number" id="maxRequests" name="maxRequests" value="${esc(options.values.maxRequests)}" placeholder="默认 8">

      <label for="timeout">单次交换超时 (ms)</label>
      <input type="number" id="timeout" name="timeout" value="${esc(options.values.timeout)}" placeholder="默认 30000">

      <label for="idleTimeout">空闲超时 (ms)</label>
      <input type="number" id="idleTimeout" name="idleTimeout" value="${esc(options.values.idleTimeout)}" placeholder="默认 30000">

      <label for="maxResponseBytes">响应体积上限 (bytes)</label>
      <input type="number" id="maxResponseBytes" name="maxResponseBytes" value="${esc(options.values.maxResponseBytes)}" placeholder="默认 2097152">

      <label for="minLevel">最低判定等级 --min-level</label>
      <input type="text" id="minLevel" name="minLevel" value="${esc(options.values.minLevel)}" placeholder="默认 RESPONSES-COMPATIBLE">
${view.requiresConfirmation
    ? `      <label for="confirm">真实请求确认</label>
      <span class="consent"><input type="checkbox" id="confirm" name="${esc(view.confirmField)}"${checked(view.confirmField === 'allowPrivate' ? options.values.allowPrivate : options.values.allowRemote)}> 我确认：这次运行会向「${esc(view.endpointLabel)}」发送真实请求（${esc(view.endpointNote)}）。等价于 CLI 参数 ${esc(view.confirmField === 'allowPrivate' ? '--allow-private' : '--allow-remote')}。</span>`
    : ''}
    </div>
    <div class="scenario-set">${choices}</div>
    <p class="note">${esc(view.selectionNote)}</p>
    <div class="action-bar">
      <button type="submit">重新预检</button>
      <span class="hint">切换模式后必须重新预检：模拟配置不会变成真实请求配置。</span>
    </div>
  </form>
</section>
<section class="panel">
  <h3>预检结果</h3>
  <table>
    <thead><tr><th>字段</th><th>值</th><th>状态</th><th>说明</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <p class="note">端点归属：${esc(view.endpointLabel)} — ${esc(view.endpointNote)}</p>
  <p class="note">密钥只在执行侧解析：本页只提交变量名，从不接收或回显密钥原值。</p>
</section>
<section class="panel">
  <h3>将要运行的命令</h3>
  ${args}
  <div class="action-bar">
    ${start}
    <span class="hint">启动前请确认上面的模式与端点：真实模式会真的发请求。</span>
  </div>
</section>
<p class="note">检测结果页：<a href="./d03/index.html">D03 检测结果</a>（阶段1 产物展示，只读引用报告）。项目视图：<a href="/projects">R01 项目视图</a>（跨项目快照，五维分列，只读）。已有运行：<a href="/runs">R01 工作区（列出磁盘上的运行记录，可重连查看）</a>。导出与隐私：<a href="/r06">R06 导出确认面板</a>（四格式可用性、留档与恢复/隐私事实，只读）。</p>
</body>
</html>`;
}
