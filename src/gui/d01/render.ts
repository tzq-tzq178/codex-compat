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
  /** P0-7: the manual model field, which wins over the select when it is filled in. */
  modelManual: string;
  apiKeyEnv: string;
  scenarios: string[];
  mockScenario: string;
  maxRequests: string;
  // P0-2: the field names are the ones the execution side reads back, so the advanced section and
  // the run cannot drift apart the way `timeout`/`timeoutMs` did.
  timeoutMs: string;
  idleTimeoutMs: string;
  maxResponseBytes: string;
  minLevel: string;
  /** P0-1: one consent checkbox, ticked or not, carried to the run with the form itself. */
  consent: boolean;
}

export interface D01RenderOptions {
  /** Inlined shared CSS plus the form stylesheet, so the page is one file. */
  css: string;
  /** Where the form posts back to, and where the run form posts to. */
  precheckAction: string;
  runAction: string;
  /** Where the page asks the execution side for the endpoint's model list. */
  modelsAction: string;
  /** What the execution side is, printed in the page meta. Never an absolute path (R10-3). */
  serveNote: string;
  /**
   * The execution side's own directory. It belongs to the technical fold: the header line must not
   * carry a local absolute path (R10-3), and the fold is where a reader who wants to know which
   * checkout is serving the page goes looking.
   */
  servePath: string;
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
  { value: 'mock', label: '离线演示（内置假端点，不外发）' },
  { value: 'real', label: '真实端点（会外发请求）' },
];

function checked(condition: boolean): string {
  return condition ? ' checked' : '';
}

/**
 * P0-7: the model is a `<select>` fed by the fetched list, plus one manual field beside it. A bare
 * select would strand exactly the endpoint that needs the most help — the one whose model list
 * cannot be fetched — and the manual field is the part that works with no javascript at all.
 */
function modelField(view: D01View): string {
  const known = view.modelOptions;
  const values = known.includes(view.modelValue) || view.modelValue === '' ? known : [view.modelValue, ...known];
  const options =
    values.length === 0
      ? '          <option value="">（留空用执行侧默认模型）</option>'
      : values
          .map((id) => `<option value="${esc(id)}"${id === view.modelValue ? ' selected' : ''}>${esc(id)}</option>`)
          .join('\n          ');
  return `<select id="model" name="model">
${options}
        </select>
      <label for="modelManual">或：手动填写模型名（填了就以它为准）</label>
      <input type="text" id="modelManual" name="modelManual" value="${esc(view.modelManualValue)}" autocomplete="off" spellcheck="false" placeholder="列表取不到时用这个">`;
}

export function renderD01Page(view: D01View, options: D01RenderOptions): string {
  // P0-1: the banner is the page's own statement of what a click will do, so the mode switch has
  // to rewrite it in the browser — the server only knows the state it rendered.
  const bannerTexts = {
    demo: '<span class="glyph">▶</span> DEMO 离线演示：本次运行使用内置假端点，<strong>不发出任何网络请求</strong>，结果只说明检测流程本身可用，不构成任何真实兼容性结论。',
    live: '<span class="glyph">●</span> 真实检测：点「开始检测」后会向你填写的地址发出真实请求。',
    unset:
      '<span class="glyph">?</span> 尚未选择检测方式：还没选，所以「开始检测」暂时不可用。选「模拟（不外发）」用内置假端点跑一遍，或选「真实端点」并填地址与 Key——真实端点会发出真实请求。',
  } as const;
  const bannerClasses = { demo: 'banner demo', live: 'banner live', unset: 'banner unknown' } as const;
  const bannerKey = view.isDemo ? 'demo' : view.mode === 'real' ? 'live' : 'unset';
  const banner = `<p class="${bannerClasses[bannerKey]}" id="modeBanner">${bannerTexts[bannerKey]}</p>`;

  /*
   * R10-3: one state, one line. 尚未选择模式 used to be printed twice — the yellow banner said it
   * and the red 「尚不能启动」 line repeated it right below — so the first screen opened with two
   * versions of the same sentence. The mode requirement is the banner's own subject and stays
   * there, once; the red line is now reserved for the blockers that stop a run the operator
   * believes they have already set up. The server's 400 body still lists every blocker verbatim.
   */
  const MODE_BLOCKER = '尚未选择模式：模拟（不外发）或真实端点（会外发请求）';
  const otherBlockers = view.blockers.filter((entry) => entry !== MODE_BLOCKER);
  const blockers = otherBlockers.length === 0
    ? ''
    : `<p class="banner error"><span class="glyph">!</span> 尚不能启动：${esc(otherBlockers.join('；'))}</p>`;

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
    ? '已收到一次 Key：值只由执行侧留在内存里并交给子进程，命令预览、运行快照与报告里都没有它；要换就重新填写一次。'
    : 'Key 不会出现在命令、日志或报告里：执行侧把它交给子进程的环境变量，只在进程存活期间存在。';

  // P0-1: the row is part of the form from the first paint — the browser reveals it the moment a
  // real run is picked — and the hidden marker is what lets the server tell "the box was left
  // unticked" apart from "the form carried no consent at all".
  const consentEndpointLabel = view.endpointLabel === '' ? '你填写的地址' : view.endpointLabel;
  const consentEndpointNote = view.endpointNote === '' ? '地址来源归属未确认' : view.endpointNote;
  const consentRow = `      <span class="consent" id="consentRow"${
    view.requiresConfirmation ? '' : ' hidden'
  }><input type="hidden" name="consentField" value="1"><input type="checkbox" id="confirm" name="consent" value="1"${checked(
    options.values.consent,
  )}> 我确认：这次运行会向「${esc(consentEndpointLabel)}」发送真实请求（${esc(consentEndpointNote)}）。</span>\n`;

  const modelNote = view.modelLookupNote === null
    ? ''
    : `<p class="banner warn"><span class="glyph">!</span> ${esc(view.modelLookupNote)}</p>`;

  // The demo lives in its own form. Riding on the main form made it inherit the operator's mode
  // choice — so the one button that promises "0 network requests" was refused with "尚未选择模式"
  // while it was also the only route a config-less operator could take. Its own hidden mode=mock
  // keeps that promise regardless of what the first screen holds.
  const demoForm = `<section class="demo-entry">
  <h3>离线演示（DEMO）</h3>
  <p class="note">不想发任何请求、只想看看这东西长什么样？用内置假端点跑一遍：<strong>0 次网络请求</strong>，报告带 DEMO 标识，结论不会被当成真实验证。</p>
  <form method="post" action="${esc(options.runAction)}">
    <input type="hidden" name="runId" value="${esc(options.runId)}-demo">
    <input type="hidden" name="mode" value="mock">
    <input type="hidden" name="mockScenario" value="pass">
    <button type="submit" name="demoRun" value="1" class="secondary">运行离线演示（DEMO，不发请求）</button>
  </form>
</section>`;

  // P0-1: the mode is a choice the operator makes, not a default the page assumes. Nothing is
  // preselected, and the start button stays disabled until one of the two is picked.
  const modeChoice = MODES.map(
    (entry) =>
      `        <label><input type="radio" name="mode" value="${esc(entry.value)}"${checked(
        options.values.mode === entry.value,
      )}> ${esc(entry.label)}</label>`,
  ).join('\n');

  const startButton = options.runInFlight
    ? '<p class="hint">已有一个运行在进行中；本页不重复提交。</p>'
    : `<button type="submit" name="action" value="run"${view.ready ? '' : ' disabled'}>${esc(view.startLabel)}</button>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>codex-compat · 检测</title>
<style>${options.css}</style>
</head>
<body class="page flow">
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
    <fieldset class="mode-choice">
      <legend>检测方式（必选：未选择时下面的按钮不可用）</legend>
${modeChoice}
    </fieldset>
    <div class="form-grid">
      <label for="baseUrl">API 地址</label>
      <input type="text" id="baseUrl" name="baseUrl" value="${esc(options.values.baseUrl)}" placeholder="https://你的网关.example/v1">

      <label for="apiKey">Key</label>
      <input type="password" id="apiKey" name="apiKey" value="" autocomplete="off" spellcheck="false" placeholder="粘贴你的 Key（不回显、不记录）">

      <label for="model">模型</label>
      ${modelField(view)}
${consentRow}    </div>
    <!-- P0-4: this node has to exist before the script at the bottom of the page runs. It used to sit
         below the script, so the script read it while it was still unparsed, held null, and every
         lookup message — including every failure — was written into nothing. -->
    <p class="note" id="modelLookupLive" role="status" aria-live="polite"></p>
    <p class="note">${esc(keyNote)}</p>
    <p class="note">只填这三项就够了：地址、Key、模型。预算、超时、场景选择都在下面的「高级选项」里，默认不动即可。</p>
    <div class="action-bar">
      ${startButton}
      <span class="hint">真实检测会向你填写的地址发出请求；先确认地址是你自己的网关。</span>
    </div>

    <details class="panel advanced">
      <summary>高级选项与命令预览 · ${esc(view.advancedNote)}</summary>
      <section>
        <h3>配置（与首屏同一个表单：这里改的每项都真实作用于这次运行）</h3>
        <div class="form-grid">
        <label for="apiKeyEnv">或：密钥引用（只填变量名）</label>
        <input type="text" id="apiKeyEnv" name="apiKeyEnv" value="${esc(options.values.apiKeyEnv)}" placeholder="MY_API_KEY">

        <label for="mockScenario">模拟场景（演示模式才使用）</label>
        <input type="text" id="mockScenario" name="mockScenario" value="${esc(options.values.mockScenario)}" placeholder="pass">

        <label for="maxRequests">请求预算</label>
        <input type="number" id="maxRequests" name="maxRequests" value="${esc(options.values.maxRequests)}" placeholder="默认 8">

        <label for="timeoutMs">单次交换超时 --timeout (ms)</label>
        <input type="number" id="timeoutMs" name="timeoutMs" value="${esc(options.values.timeoutMs)}" placeholder="默认 30000">

        <label for="idleTimeoutMs">空闲超时 --idle-timeout (ms)</label>
        <input type="number" id="idleTimeoutMs" name="idleTimeoutMs" value="${esc(options.values.idleTimeoutMs)}" placeholder="默认 30000">

        <label for="maxResponseBytes">响应体积上限 --max-response-bytes (bytes)</label>
        <input type="number" id="maxResponseBytes" name="maxResponseBytes" value="${esc(options.values.maxResponseBytes)}" placeholder="默认 2097152">

        <label for="minLevel">最低判定等级 --min-level</label>
        <input type="text" id="minLevel" name="minLevel" value="${esc(options.values.minLevel)}" placeholder="默认 RESPONSES-COMPATIBLE">
      </div>
      <div class="scenario-set"><input type="hidden" name="scenariosField" value="1">${choices}</div>
      <p class="note">${esc(view.selectionNote)}</p>
      <div class="action-bar">
        <button type="submit" name="action" value="precheck" class="secondary" formnovalidate>只预检（不启动）</button>
        <span class="hint">预检只解析并预览命令，不启动运行：高级选项改的每项都会用在真正的运行上，不需要再点一次。</span>
      </div>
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
  <section>
    <h3>相关页面</h3>
    <p class="note">已有运行记录：<a href="/runs">工作区</a> · 项目视图：<a href="/projects">项目</a> · 导出与隐私：<a href="/r06">导出确认</a> · 只读报告页：<a href="./d03/index.html">检测结果</a>。</p>
    <p class="note">本地执行侧路径（只在这里显示，主区不再出现本机绝对路径）：<code>${esc(options.servePath)}</code></p>
    <p class="note">页面代号（只出现在技术详情与验收记录里）：D01 首次流程 · D02 运行 · D03 结果 · R01 工作区 · R02 导入确认 · R03 处理与恢复 · R04 文档编辑器 · R06 导出 · D04 报告历史。</p>
  </section>
    </details>
  </form>
${modelNote}
${demoForm}
</section>

<script>
(function () {
  var form = document.getElementById('firstFlow');
  if (!form || typeof fetch !== 'function') return;
  var base = form.querySelector('#baseUrl');
  var key = form.querySelector('#apiKey');
  var select = form.querySelector('#model');
  var manual = form.querySelector('#modelManual');
  // P0-2 (third path): a list that arrives late must not overwrite a choice the operator already
  // made. One flag for "the operator has chosen", one for "the lookup this answer belongs to".
  var chosen = false;
  var asked = null;
  var start = form.querySelector('button[name="action"][value="run"]');
  // P0-4: the status node is resolved when a message is actually written, not when this script is
  // parsed. Reading it once at parse time is what made every message invisible: the node sat below
  // this script, so the reference was null and the message went nowhere — the failure text was
  // generated and no operator could ever see it.
  function say(message) {
    var node = document.getElementById('modelLookupLive');
    if (node) node.textContent = message;
  }
  function mode() {
    var picked = form.querySelector('input[name="mode"]:checked');
    return picked ? picked.value : '';
  }
  function consent() {
    var box = form.querySelector('#confirm');
    return !!box && box.checked;
  }
  var banner = document.getElementById('modeBanner');
  var row = document.getElementById('consentRow');
  var bannerTexts = ${JSON.stringify(bannerTexts)};
  var bannerClasses = ${JSON.stringify(bannerClasses)};
  // P0-1: the top of the page says what a click will do, and it follows the radio the operator
  // picks — before any round trip — including whether the consent row is on screen at all.
  function syncMode() {
    var picked = mode();
    var which = picked === 'mock' ? 'demo' : picked === 'real' ? 'live' : 'unset';
    if (banner) {
      banner.className = bannerClasses[which];
      banner.innerHTML = bannerTexts[which];
    }
    if (row) row.hidden = picked !== 'real';
  }
  // The server refuses a start that does not hold up, and this keeps the button honest before the
  // round trip: no mode, no start; a real run also wants an address, a key and the consent box.
  function refreshStart() {
    syncMode();
    if (!start) return;
    var picked = mode();
    var ready = picked === 'mock' || (picked === 'real' && base.value.trim() !== '' && key.value.trim() !== '' && consent());
    start.disabled = !ready;
  }
  function fill(models) {
    if (!select || !models) return;
    var keep = select.value;
    var list = [];
    for (var i = 0; i < models.length; i += 1) {
      var id = String(models[i]);
      if (id !== '' && list.indexOf(id) === -1) list.push(id);
    }
    // A value that was on offer before and is missing from the new list stays on offer: dropping it
    // would rewrite the operator's choice into whatever the endpoint default happens to be.
    if (keep !== '' && list.indexOf(keep) === -1) list.unshift(keep);
    select.innerHTML = '';
    for (var j = 0; j < list.length; j += 1) {
      var option = document.createElement('option');
      option.value = list[j];
      option.textContent = list[j];
      select.appendChild(option);
    }
    if (keep !== '') select.value = keep;
    // One model offered and nothing chosen yet: filling it in saves the operator a keystroke. A
    // manual name already typed is a choice too, so it wins over this convenience.
    else if (list.length === 1 && !chosen && (manual === null || manual.value.trim() === '')) {
      select.value = list[0];
    }
  }
  if (!base || !key) return;
  var timer = null;
  function ask() {
    if (base.value.trim() === '' || key.value.trim() === '') return;
    var body = new URLSearchParams();
    body.set('baseUrl', base.value.trim());
    body.set('apiKey', key.value.trim());
    body.set('consent', consent() ? '1' : '');
    var thisAsk = base.value.trim() + '\u0000' + key.value.trim();
    asked = thisAsk;
    say('正在读取该端点的模型列表…');
    fetch(${JSON.stringify(options.modelsAction)}, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
      .then(function (response) { return response.json(); })
      .then(function (result) {
        // The answer is only about the address and key that were sent. If either moved on, or a
        // later lookup has taken over, this one has nothing to say about the current form.
        if (asked !== thisAsk) return;
        if (thisAsk !== base.value.trim() + '\u0000' + key.value.trim()) return;
        var models = result && result.models ? result.models : null;
        if (result && result.state === 'ok' && models && models.length > 0) {
          fill(models);
          say('已读取到 ' + models.length + ' 个可选模型，可从上面的「模型」下拉里选。');
        } else if (result && (result.state === 'empty' || (result.state === 'ok' && (!models || models.length === 0)))) {
          // P0-4: an endpoint that answered with an empty list has answered — not a failure, and not
          // something the operator can act on either. The one useful sentence is "type it yourself".
          say('端点没有返回可用的模型（列表为空）：在「模型」里手动填写一个名字，检测照常进行。');
        } else {
          say('未能自动获取模型列表：' + ((result && result.reasonText) || '未给出原因') + '。可以在「模型」里手动填写一个名字，检测照常进行。');
        }
      })
      .catch(function () {
        say('未能自动获取模型列表：页面连不上本地执行侧。可以在「手动填写模型名」里写一个，检测照常进行。');
      });
  }
  function schedule() {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(ask, 600);
  }
  if (select) select.addEventListener('change', function () { chosen = true; });
  if (manual) manual.addEventListener('input', function () { chosen = true; });
  form.addEventListener('change', refreshStart);
  base.addEventListener('input', refreshStart);
  key.addEventListener('input', refreshStart);
  base.addEventListener('blur', schedule);
  key.addEventListener('blur', schedule);
  key.addEventListener('change', schedule);
  refreshStart();
})();
</script>
</body>
</html>`;
}
