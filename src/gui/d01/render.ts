/**
 * The D01 page: the first flow the operator sees.
 *
 * Three fields (address, key, model), one primary button, and everything else folded into
 * "advanced options". The page still never carries a key *value* into the command line and it
 * still prints the exact argv it would run — the difference is that the key now travels as a
 * value handed to the child process's environment, so the value itself is in no preview, no
 * log and no report, and only a variable *name* can ever appear in the argv.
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
  /** Where the page asks the execution side for the endpoint's model list. */
  modelsAction: string;
  /** What the execution side is, printed in the page meta. */
  serveNote: string;
  /** Identifies this precheck round; the start form carries it back so the run reuses the parsed config. */
  runId: string;
  values: D01Values;
  /** True once the runner is driving a run, so the start button is not offered twice. */
  runInFlight: boolean;
  /**
   * True when the execution side is holding a key value for this round. The page never echoes
   * the value back; this flag only lets it say that one was received, and that it is not stored.
   */
  keyProvided: boolean;
}

const MODES: Array<{ value: string; label: string }> = [
  { value: 'mock', label: '模拟（内置假端点，不外发）' },
  { value: 'real', label: '真实端点（会外发请求）' },
];

const MODEL_LIST_ID = 'modelOptions';

function checked(condition: boolean): string {
  return condition ? ' checked' : '';
}

/**
 * One text field with suggestions, not a select plus a manual escape hatch: a `<datalist>` works
 * with no JavaScript at all, it never drops a model the list does not carry, and it leaves the
 * submitted field the same whether the name came from the endpoint or from typing.
 */
function modelField(view: D01View): string {
  const suggestions = view.modelOptions
    .map((id) => `<option value="${esc(id)}"></option>`)
    .join('\n        ');
  const placeholder =
    view.modelOptions.length === 0 ? '（留空用执行侧默认值）' : '从列表里选，或直接填写';
  return `<input type="text" id="model" name="model" list="${MODEL_LIST_ID}" value="${esc(
    view.modelValue,
  )}" placeholder="${placeholder}" autocomplete="off" spellcheck="false">
      <datalist id="${MODEL_LIST_ID}">
        ${suggestions}
      </datalist>`;
}

export function renderD01Page(view: D01View, options: D01RenderOptions): string {
  const banner = view.isDemo
    ? '<p class="banner demo"><span class="glyph">▶</span> DEMO 离线演示：本次运行使用内置假端点，<strong>不发出任何网络请求</strong>，结果只说明检测流程本身可用，不构成任何真实兼容性结论。</p>'
    : view.mode === 'real'
      ? '<p class="banner live"><span class="glyph">●</span> 真实检测：点「开始检测」后会向你填写的地址发出真实请求。</p>'
      : '<p class="banner unknown"><span class="glyph">?</span> 尚未选择检测方式：填写地址与 Key 后点「开始检测」（真实请求），或使用下面的离线演示（不发请求）。</p>';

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

  const keyNote = options.keyProvided
    ? '已收到一次 Key：值只由执行侧held在内存里交给子进程，命令预览、运行快照与报告里都没有它；要换就重新填写一次。'
    : 'Key 不会出现在命令、日志或报告里：执行侧把它交给子进程的环境变量，只在进程存活期间存在。';

  const iconfirmation = view.requiresConfirmation
    ? `      <span class="consent"><input type="checkbox" id="confirm" name="${esc(view.confirmField)}"${checked(
        view.confirmField === 'allowPrivate' ? options.values.allowPrivate : options.values.allowRemote,
      )}> 我确认：这次运行会向「${esc(view.endpointLabel)}」发送真实请求（${esc(view.endpointNote)}）。等价于 CLI 参数 ${esc(
        view.confirmField === 'allowPrivate' ? '--allow-private' : '--allow-remote',
      )}。</span>\n`
    : '';

  const modelNote = view.modelLookupNote === null
    ? ''
    : `<p class="banner warn"><span class="glyph">!</span> ${esc(view.modelLookupNote)}</p>`;

  const modeForPrimary = options.values.mode === 'mock' ? 'mock' : 'real';

  const startButton = options.runInFlight
    ? '<p class="hint">已有一个运行在进行中；本页不重复提交。</p>'
    : `<button type="submit">${esc(view.startLabel)}</button>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>codex-compat · 检测（D01）</title>
<style>${options.css}</style>
</head>
<body class="page">
<header class="header">
  <h1>检测这个网关能不能跑 Codex</h1>
  <p class="meta">${esc(options.serveNote)} · 页面本身不发网络请求；只有你点「开始检测」才会由执行侧发出。</p>
</header>
${banner}
${blockers}

<section class="panel first-flow">
  <h3>开始检测</h3>
  <form method="post" action="${esc(options.runAction)}" id="firstFlow">
    <input type="hidden" name="runId" value="${esc(options.runId)}">
    <input type="hidden" name="mode" value="${esc(modeForPrimary)}">
    <div class="form-grid">
      <label for="baseUrl">API 地址</label>
      <input type="text" id="baseUrl" name="baseUrl" value="${esc(options.values.baseUrl)}" placeholder="https://你的网关.example/v1">

      <label for="apiKey">Key</label>
      <input type="password" id="apiKey" name="apiKey" value="" autocomplete="off" spellcheck="false" placeholder="粘贴你的 Key（不回显、不记录）">

      <label for="model">模型</label>
      ${modelField(view)}
${iconfirmation}    </div>
    <p class="note">${esc(keyNote)}</p>
    <p class="note">只填这三项就够了：地址、Key、模型。预算、超时、场景选择都在下面的「高级选项」里，默认不动即可。</p>
    <div class="action-bar">
      ${startButton}
      <span class="hint">真实检测会向你填写的地址发出请求；先确认地址是你自己的网关。</span>
    </div>
  </form>
${modelNote}
</section>

<section class="panel demo-entry">
  <h3>离线演示（DEMO）</h3>
  <p class="note">不想发任何请求、只想看看这东西长什么样？跑内置假端点：<strong>0 次网络请求</strong>，报告带 DEMO 标识，结论不会被当成真实验证。</p>
  <form method="post" action="${esc(options.runAction)}">
    <input type="hidden" name="runId" value="${esc(options.runId)}-demo">
    <input type="hidden" name="mode" value="mock">
    <input type="hidden" name="mockScenario" value="pass">
    <button type="submit" class="secondary">运行离线演示（DEMO，不发请求）</button>
  </form>
</section>

<details class="panel advanced">
  <summary>高级选项与命令预览</summary>
  <section>
    <h3>配置</h3>
    <form method="post" action="${esc(options.precheckAction)}">
      <input type="hidden" name="runId" value="${esc(options.runId)}">
      <div class="form-grid">
        <label for="mode">模式</label>
        <select id="mode" name="mode">
          <option value="">（未选择）</option>
          ${MODES.map((m) => `<option value="${esc(m.value)}"${options.values.mode === m.value ? ' selected' : ''}>${esc(m.label)}</option>`).join('\n          ')}
        </select>

        <label for="apiKeyEnv">或：密钥引用（只填变量名）</label>
        <input type="text" id="apiKeyEnv" name="apiKeyEnv" value="${esc(options.values.apiKeyEnv)}" placeholder="MY_API_KEY">

        <label for="mockScenario">模拟场景（演示模式才使用）</label>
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
      </div>
      <div class="scenario-set">${choices}</div>
      <p class="note">${esc(view.selectionNote)}</p>
      <div class="action-bar">
        <button type="submit">只预检（不启动）</button>
        <span class="hint">切换模式后必须重新预检：模拟配置不会变成真实请求配置。</span>
      </div>
    </form>
  </section>
  <section>
    <h3>预检结果</h3>
    <table>
      <thead><tr><th>字段</th><th>值</th><th>状态</th><th>说明</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>
    <p class="note">端点归属：${esc(view.endpointLabel)} — ${esc(view.endpointNote)}</p>
  </section>
  <section>
    <h3>将要运行的命令</h3>
    ${args}
    <p class="note">密钥只在执行侧解析：命令里最多出现变量名，从不出现密钥原值。</p>
  </section>
</details>

<p class="note">结果页：<a href="./d03/index.html">D03 检测结果</a>（只读引用报告）。已有运行：<a href="/runs">R01 工作区</a>。项目视图：<a href="/projects">R01 项目视图</a>。导出与隐私：<a href="/r06">R06 导出确认面板</a>。</p>
<script>
(function () {
  var form = document.getElementById('firstFlow');
  if (!form || typeof fetch !== 'function') return;
  var base = form.querySelector('#baseUrl');
  var key = form.querySelector('#apiKey');
  var model = form.querySelector('#model');
  var list = document.getElementById('${MODEL_LIST_ID}');
  var live = document.getElementById('modelLookupLive');
  function say(message) {
    if (live) live.textContent = message;
  }
  function fill(models) {
    if (!list || !models || models.length === 0) return;
    list.innerHTML = '';
    for (var i = 0; i < models.length; i += 1) {
      var option = document.createElement('option');
      option.value = String(models[i]);
      list.appendChild(option);
    }
    // One model offered and nothing typed yet: filling it in saves the operator a keystroke.
    // Several offered: the field stays theirs to choose from.
    if (model && model.value.trim() === '' && models.length === 1) model.value = String(models[0]);
  }
  if (!base || !key) return;
  var timer = null;
  function ask() {
    if (base.value.trim() === '' || key.value.trim() === '') return;
    var body = new URLSearchParams();
    body.set('baseUrl', base.value.trim());
    body.set('apiKey', key.value.trim());
    var confirm = form.querySelector('#confirm');
    body.set('allowPrivate', confirm && confirm.name === 'allowPrivate' && confirm.checked ? '1' : '');
    body.set('allowRemote', confirm && confirm.name === 'allowRemote' && confirm.checked ? '1' : '');
    say('正在读取该端点的模型列表…');
    fetch(${JSON.stringify(options.modelsAction)}, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
      .then(function (response) { return response.json(); })
      .then(function (result) {
        if (result && result.state === 'ok' && result.models && result.models.length > 0) {
          fill(result.models);
          say('已读取到 ' + result.models.length + ' 个可选模型。');
        } else {
          say('未能自动获取模型列表：' + ((result && result.reasonText) || '未给出原因') + '。可以手动填写模型名，检测照常进行。');
        }
      })
      .catch(function () {
        say('未能自动获取模型列表：页面连不上本地执行侧。可以手动填写模型名，检测照常进行。');
      });
  }
  function schedule() {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(ask, 600);
  }
  base.addEventListener('blur', schedule);
  key.addEventListener('blur', schedule);
  key.addEventListener('change', schedule);
})();
</script>
<p class="note" id="modelLookupLive"></p>
</body>
</html>`;
}
