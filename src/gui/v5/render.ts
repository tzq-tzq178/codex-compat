/**
 * Renderers for the v5 (0.3) surface: a light, quiet shell with three entries
 * (检测 / 我的 API / 消息) and one question per page.
 *
 * Every visible decision comes from the values passed in. Nothing here invents
 * progress, durations or history: a step with no measured duration prints "—".
 */
import { esc, t } from './strings.js';
import type { V5ProtocolStatus } from './protocol-probe.js';
import type { V5AccessRow, V5ProtocolRow, V5ResultModel, V5Step, V5StepStatus } from './result.js';

export interface V5ShellOptions {
  css: string;
  title: string;
  active: 'detect' | 'my-api' | 'messages' | 'result' | 'run' | null;
  body: string;
  script?: string;
}

function navLink(href: string, key: 'detect' | 'my-api' | 'messages', active: V5ShellOptions['active']): string {
  const current = active === key ? ' aria-current="page"' : '';
  const labelKey = key === 'my-api' ? 'nav.myApi' : key === 'messages' ? 'nav.messages' : 'nav.detect';
  return `<a href="${href}"${current}>${esc(t(labelKey))}</a>`;
}

export function renderV5Shell(options: V5ShellOptions): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(options.title)}</title>
<style>${options.css}</style>
</head>
<body class="v5">
<a class="skip-link" href="#main">跳到主要内容</a>
<header class="top">
  <div class="top-inner">
    <a class="brand" href="/">${esc(t('brand'))}<span class="brand-sub">${esc(t('brand.sub'))}</span></a>
    <nav class="nav" aria-label="${esc(t('nav.aria'))}">
      ${navLink('/', 'detect', options.active)}
      ${navLink('/my-api', 'my-api', options.active)}
      ${navLink('/messages', 'messages', options.active)}
    </nav>
  </div>
</header>
<main id="main" class="page">
${options.body}
</main>
<footer class="foot"><p>${esc(t('footer.local'))}</p></footer>
${options.script === undefined ? '' : `<script>${options.script}</script>`}
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// detect page
// ---------------------------------------------------------------------------

export interface V5DetectOptions {
  css: string;
  runId: string;
  runAction: string;
  modelsAction: string;
  values: {
    mode: string;
    baseUrl: string;
    apiKeyEnv: string;
    model: string;
    modelManual: string;
    mockScenario: string;
    maxRequests: string;
    timeoutMs: string;
    idleTimeoutMs: string;
    maxResponseBytes: string;
    minLevel: string;
    scenarios: string[];
    consent: boolean;
  };
  choices: Array<{ id: string; label: string; selected: boolean }>;
  modelOptions: string[];
  modelLookupState: 'ok' | 'empty' | 'failed' | 'not-run';
  modelLookupCount: number;
  modelLookupReason: string;
  errors: { baseUrl?: string; apiKey?: string; model?: string; consent?: string; form?: string };
  blockers?: string[];
  ready: boolean;
  inFlight: boolean;
  /** 0.8: the current configuration's state, so the first screen can point at the wizard. */
  setup?: { word: string; label: string; hint: string };
}

export function renderV5DetectPage(options: V5DetectOptions): string {
  const v = options.values;
  const pickedMock = v.mode === 'mock';
  const pickedReal = v.mode === 'real';
  const bannerText = pickedMock ? t('detect.mode.mockNote') : pickedReal ? t('detect.mode.realNote') : t('detect.status.needMode');
  const bannerClass = pickedMock ? 'banner demo' : pickedReal ? 'banner live' : 'banner unknown';

  const known = options.modelOptions;
  const modelValues = v.model !== '' && !known.includes(v.model) ? [v.model, ...known] : known;
  const modelOptions =
    modelValues.length === 0
      ? `<option value="">（首次检测可留空，检测会选用你的线路上的默认模型）</option>`
      : modelValues
          .map((id) => `<option value="${esc(id)}"${id === v.model ? ' selected' : ''}>${esc(id)}</option>`)
          .join('');

  const scenarios = options.choices
    .map(
      (choice) =>
        `<label class="check"><input type="checkbox" name="scenarios" value="${esc(choice.id)}"${
          choice.selected ? ' checked' : ''
        }> ${esc(choice.label)}</label>`,
    )
    .join('');

  const statusLine = pickedMock ? t('status.readyMock') : pickedReal ? (options.ready ? t('detect.status.ready') : t('detect.status.needFields')) : t('detect.status.needMode');

  const error = (key: 'baseUrl' | 'apiKey' | 'model' | 'consent'): string => {
    const value = options.errors[key];
    return `<p class="field-error" id="${key}Error" role="alert"${value === undefined ? ' hidden' : ''}>${esc(value ?? '')}</p>`;
  };
  const invalid = (key: 'baseUrl' | 'apiKey' | 'model' | 'consent'): string => (options.errors[key] === undefined ? '' : ' aria-invalid="true"');

  const protocolBand = `<ul class="protocol-band" aria-label="${esc(t('detect.protocols.aria'))}">
  <li class="protocol-chip" data-protocol="responses"><strong>${esc(t('detect.protocols.responses.name'))}</strong><span>${esc(t('detect.protocols.responses.detail'))}</span></li>
  <li class="protocol-chip" data-protocol="chat"><strong>${esc(t('detect.protocols.chat.name'))}</strong><span>${esc(t('detect.protocols.chat.detail'))}</span></li>
  <li class="protocol-chip" data-protocol="messages"><strong>${esc(t('detect.protocols.messages.name'))}</strong><span>${esc(t('detect.protocols.messages.detail'))}</span></li>
</ul>
<p class="protocol-note">${esc(t('detect.protocols.note'))}</p>`;

  const body = `
<section class="hero">
  <p class="eyebrow">${esc(t('detect.eyebrow'))}</p>
  <h1>${esc(t('detect.heading'))}</h1>
  <p class="lede">${esc(t('detect.lede'))}</p>
</section>

${options.setup === undefined ? '' : `<section class="panel setup-entry" id="setupEntry" data-setup-word="${esc(options.setup.word)}" aria-label="接入向导">
  <p class="eyebrow">接入配置</p>
  <p class="lede">当前配置：<strong>${esc(options.setup.label)}</strong> — ${esc(options.setup.hint)}</p>
  <p><a class="setup-entry-link" id="setupEntryLink" href="/setup">进入接入向导：填写地址、Key 和模型</a></p>
</section>`}

${protocolBand}

${options.errors.form === undefined ? '' : `<p class="banner error" role="alert"><strong>还不能开始：</strong>${esc(options.errors.form)}</p>`}
${options.blockers && options.blockers.length > 0 ? `<p class="banner error" id="blockers" role="alert">尚不能启动：${esc(options.blockers.join('；'))}</p>` : ''}

<section class="panel form-panel" aria-label="${esc(t('detect.eyebrow'))}">
<form method="post" action="${esc(options.runAction)}" id="firstFlow">
  <input type="hidden" name="runId" value="${esc(options.runId)}">
  <fieldset class="mode-choice">
    <legend>${esc(t('detect.mode.label'))}</legend>
    <div class="segmented">
      <label class="seg"><input type="radio" name="mode" value="mock"${pickedMock ? ' checked' : ''}><span>${esc(t('detect.mode.mock'))}</span></label>
      <label class="seg"><input type="radio" name="mode" value="real"${pickedReal ? ' checked' : ''}><span>${esc(t('detect.mode.real'))}</span></label>
    </div>
  </fieldset>

  <p class="${bannerClass}" id="modeBanner" role="status" aria-live="polite">${esc(bannerText)}</p>
  <p class="banner warn" id="staleNotice" role="alert" hidden></p>

  <div class="field">
    <label for="baseUrl">${esc(t('detect.field.baseUrl'))}</label>
    <input type="url" id="baseUrl" name="baseUrl" value="${esc(v.baseUrl)}" placeholder="${esc(t('detect.field.baseUrl.placeholder'))}" aria-describedby="baseUrlError" autocomplete="off" spellcheck="false"${invalid('baseUrl')}>
    ${error('baseUrl')}
  </div>

  <div class="field">
    <label for="apiKey">${esc(t('detect.field.apiKey'))}</label>
    <input type="password" id="apiKey" name="apiKey" value="" placeholder="${esc(t('detect.field.apiKey.placeholder'))}" autocomplete="off" spellcheck="false" aria-describedby="apiKeyError apiKeyNotice"${invalid('apiKey')}>
    <p class="hint" id="apiKeyNotice">${esc(t('detect.field.apiKey.notice'))}</p>
    <p class="hint">${esc(t('detect.field.apiKey.hint'))}</p>
    ${error('apiKey')}
  </div>

  <div class="field">
    <label for="model">${esc(t('detect.field.model'))}</label>
    <div class="model-row">
      <select id="model" name="model" aria-describedby="modelError modelLookupLive"${invalid('model')}>
        ${modelOptions}
      </select>
      <button type="button" id="fetchModels" class="secondary">${esc(t('detect.btn.fetchModels'))}</button>
    </div>
    <p class="hint">${esc(t('detect.model.toolsNote'))}</p>
    <div class="model-tools" id="modelTools"${options.modelLookupState === 'ok' ? '' : ' hidden'}>
      <input type="search" id="modelSearch" aria-label="${esc(t('detect.model.searchPlaceholder'))}" placeholder="${esc(t('detect.model.searchPlaceholder'))}" autocomplete="off">
    </div>
    <label for="modelManual">${esc(t('detect.model.manualLabel'))}</label>
    <input type="text" id="modelManual" name="modelManual" value="${esc(v.modelManual)}" placeholder="${esc(t('detect.field.model.placeholder'))}" autocomplete="off" spellcheck="false">
    <p class="hint">${esc(t('detect.model.lookupHint'))}</p>
    <p class="note" id="modelLookupLive" role="status" aria-live="polite">${esc(
      options.modelLookupState === 'ok'
        ? t('detect.model.lookupOk', { n: options.modelLookupCount })
        : options.modelLookupState === 'empty'
          ? t('detect.model.lookupEmpty')
          : options.modelLookupState === 'failed'
            ? t('detect.model.lookupFailed', { reason: options.modelLookupReason })
            : '',
    )}</p>
    ${error('model')}
  </div>

  <div class="consent-row" id="consentRow"${pickedReal ? '' : ' hidden'}>
    <input type="hidden" name="consentField" value="1">
    <label class="check"><input type="checkbox" id="confirm" name="consent" value="1"${v.consent ? ' checked' : ''}> ${esc(t('detect.consent.label'))}</label>
    ${error('consent')}
  </div>

  <div class="actions">
    <button type="submit" name="action" value="run" class="primary" id="startButton"${options.ready && !options.inFlight ? '' : ' disabled'}>${esc(t('detect.btn.start'))}</button>
    <a href="#demo" id="demoLink" class="text-link">${esc(t('detect.btn.demo'))}</a>
    <a href="/history" id="historyLink" class="text-link">运行记录</a>
  </div>
  <p class="status" id="formStatus" role="status" aria-live="polite">${esc(statusLine)}</p>

  <details class="panel advanced" id="advanced">
    <summary>${esc(t('detect.advanced.title'))}</summary>
    <div class="advanced-body">
      <div class="field">
        <label for="apiKeyEnv">密钥来源：本机环境变量名（可选）</label>
        <input type="text" id="apiKeyEnv" name="apiKeyEnv" value="${esc(v.apiKeyEnv)}" placeholder="MY_API_KEY" autocomplete="off" spellcheck="false">
      </div>
      <div class="field">
        <label for="mockScenario">${esc(t('detect.advanced.mockScenario'))}</label>
        <input type="text" id="mockScenario" name="mockScenario" value="${esc(v.mockScenario)}" placeholder="pass" autocomplete="off" spellcheck="false">
      </div>
      <div class="field">
        <label for="maxRequests">${esc(t('detect.advanced.maxRequests'))}</label>
        <input type="number" id="maxRequests" name="maxRequests" value="${esc(v.maxRequests)}" min="1" max="64">
      </div>
      <div class="field">
        <label for="timeoutMs">${esc(t('detect.advanced.timeout'))}</label>
        <input type="number" id="timeoutMs" name="timeoutMs" value="${esc(v.timeoutMs)}" min="1000" max="600000">
      </div>
      <div class="field">
        <label for="idleTimeoutMs">空闲超时（毫秒）</label>
        <input type="number" id="idleTimeoutMs" name="idleTimeoutMs" value="${esc(v.idleTimeoutMs)}" min="1000" max="600000">
      </div>
      <div class="field">
        <label for="maxResponseBytes">响应体积上限（字节）</label>
        <input type="number" id="maxResponseBytes" name="maxResponseBytes" value="${esc(v.maxResponseBytes)}" min="1024">
      </div>
      <div class="field">
        <label for="minLevel">最低判定等级</label>
        <input type="text" id="minLevel" name="minLevel" value="${esc(v.minLevel)}" placeholder="RESPONSES-COMPATIBLE" autocomplete="off" spellcheck="false">
      </div>
      <fieldset class="scenario-set">
        <legend>${esc(t('detect.advanced.scenarios'))}</legend>
        <input type="hidden" name="scenariosField" value="1">
        ${scenarios}
      </fieldset>
    </div>
  </details>
</form>
</section>
`;

  const script = `(function () {
  var form = document.getElementById('firstFlow');
  if (!form) return;
  var base = document.getElementById('baseUrl');
  var key = document.getElementById('apiKey');
  var select = document.getElementById('model');
  var manual = document.getElementById('modelManual');
  var start = document.getElementById('startButton');
  var status = document.getElementById('formStatus');
  var banner = document.getElementById('modeBanner');
  var row = document.getElementById('consentRow');
  var confirmBox = document.getElementById('confirm');
  var live = document.getElementById('modelLookupLive');
  var tools = document.getElementById('modelTools');
  var search = document.getElementById('modelSearch');
  var fetchBtn = document.getElementById('fetchModels');
  var demoLink = document.getElementById('demoLink');
  var staleNotice = document.getElementById('staleNotice');
  var snapshotKey = 'cc_v5_snapshot';
  var expiredKey = 'cc_v5_expired';
  function readSnapshot() {
    try { return JSON.parse(window.sessionStorage.getItem(snapshotKey) || 'null'); } catch (error) { return null; }
  }
  function markExpired(snapshot) {
    try { window.sessionStorage.setItem(expiredKey, '1'); } catch (error) {}
    if (staleNotice) {
      staleNotice.textContent = '';
      staleNotice.appendChild(document.createTextNode(${JSON.stringify(t('detect.stale'))}));
      if (snapshot && snapshot.runId) {
        var link = document.createElement('a');
        link.href = '/report/' + encodeURIComponent(String(snapshot.runId));
        link.className = 'text-link';
        link.textContent = ${JSON.stringify(t('detect.stale.link'))};
        staleNotice.appendChild(link);
      }
      staleNotice.hidden = false;
    }
  }
  function snapshotDiffers(snapshot, keyTouched) {
    if (!snapshot) return false;
    var sameBase = String(snapshot.baseUrl || '') === base.value.trim();
    var sameModel = String(snapshot.model || '') === modelValue();
    return !sameBase || !sameModel || (keyTouched && key.value.trim() !== '');
  }
  function hostOf(value) {
    try { return new URL(value).host.toLowerCase(); } catch (error) { return ''; }
  }
  var lastHost = hostOf(base.value);
  var TEXT = ${JSON.stringify({
    needMode: t('detect.status.needMode'),
    needFields: t('detect.status.needFields'),
    ready: t('detect.status.ready'),
    readyMock: t('status.readyMock'),
    mockNote: t('detect.mode.mockNote'),
    liveNote: t('detect.mode.realNote'),
    needUrl: t('detect.model.lookupNeedUrl'),
    stale: t('detect.model.lookupStale'),
    fetching: '正在读取模型列表…',
    ok: t('detect.model.lookupOk'),
    empty: t('detect.model.lookupEmpty'),
    failed: t('detect.model.lookupFailed'),
  })};

  function mode() {
    var picked = form.querySelector('input[name="mode"]:checked');
    return picked ? picked.value : '';
  }
  function say(node, message) { if (node) node.textContent = message; }
  function modelValue() {
    if (manual && manual.value.trim() !== '') return manual.value.trim();
    return select && select.value ? select.value : '';
  }
  function refresh() {
    var picked = mode();
    if (banner) banner.textContent = picked === 'mock' ? TEXT.mockNote : picked === 'real' ? TEXT.liveNote : TEXT.needMode;
    if (banner) banner.className = picked === 'mock' ? 'banner demo' : picked === 'real' ? 'banner live' : 'banner unknown';
    if (row) row.hidden = picked !== 'real';
    var ok;
    if (picked === 'mock') ok = true;
    else if (picked === 'real') ok = base.value.trim() !== '' && key.value.trim() !== '' && modelValue() !== '' && !!(confirmBox && confirmBox.checked);
    else ok = false;
    if (start) start.disabled = !ok;
    say(status, picked === 'mock' ? TEXT.readyMock : picked === 'real' ? (ok ? TEXT.ready : TEXT.needFields) : TEXT.needMode);
  }

  // The lookup is bound to the address+key it was asked for: changing either
  // drops the list at once and late answers for an older snapshot are ignored.
  var generation = 0;
  var asked = null;
  // U-11: pending names the lookup that currently owns the button. Editing
  // an input bumps generation and drops the old owner; the late request is
  // no longer ours to finish, so the button must come back without waiting
  // for its answer (a late answer must never re-enable a newer lookup either).
  var pending = 0;
  function clearList() {
    generation += 1;
    asked = null;
    pending = 0;
    if (fetchBtn) fetchBtn.disabled = false;
    if (select) select.innerHTML = '';
    if (tools) tools.hidden = true;
    if (search) search.value = '';
    say(live, '');
  }
  function filterModels() {
    if (!select || !search) return;
    var q = search.value.trim().toLowerCase();
    var all = JSON.parse(select.getAttribute('data-all') || '[]');
    var keep = select.value;
    select.innerHTML = '';
    for (var i = 0; i < all.length; i += 1) {
      var id = String(all[i]);
      if (q !== '' && id.toLowerCase().indexOf(q) === -1) continue;
      var option = document.createElement('option');
      option.value = id;
      option.textContent = id;
      select.appendChild(option);
    }
    if (keep !== '') {
      var exists = false;
      for (var j = 0; j < select.options.length; j += 1) if (select.options[j].value === keep) exists = true;
      if (!exists) {
        var again = document.createElement('option');
        again.value = keep;
        again.textContent = keep;
        select.appendChild(again);
      }
      select.value = keep;
    }
  }
  function fill(models) {
    if (!select) return;
    var all = [];
    for (var i = 0; i < models.length; i += 1) {
      var id = String(models[i]);
      if (id !== '' && all.indexOf(id) === -1) all.push(id);
    }
    select.setAttribute('data-all', JSON.stringify(all));
    var keep = select.value;
    select.innerHTML = '';
    for (var j = 0; j < all.length; j += 1) {
      var option = document.createElement('option');
      option.value = all[j];
      option.textContent = all[j];
      select.appendChild(option);
    }
    if (keep !== '' && all.indexOf(keep) !== -1) select.value = keep;
    else if (keep !== '') {
      var extra = document.createElement('option');
      extra.value = keep;
      extra.textContent = keep;
      select.appendChild(extra);
      select.value = keep;
    }
    if (tools) tools.hidden = all.length === 0;
  }

  function lookup() {
    if (fetchBtn && fetchBtn.disabled) return;
    var url = base.value.trim();
    if (url === '') { say(live, TEXT.needUrl); return; }
    var thisGen = generation + 1;
    generation = thisGen;
    pending = thisGen;
    asked = url + '\\u0000' + key.value.trim();
    say(live, TEXT.fetching);
    if (fetchBtn) fetchBtn.disabled = true;
    var body = new URLSearchParams();
    body.set('baseUrl', url);
    body.set('apiKey', key.value.trim());
    body.set('consent', confirmBox && confirmBox.checked ? '1' : '');
    fetch(${JSON.stringify(options.modelsAction)}, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
      .then(function (response) { return response.json(); })
      .then(function (result) {
        if (thisGen !== generation) return;
        if (asked !== base.value.trim() + '\\u0000' + key.value.trim()) return;
        var models = result && result.models ? result.models : null;
        if (result && result.state === 'ok' && models && models.length > 0) {
          fill(models);
          say(live, TEXT.ok.replace('{n}', String(models.length)));
        } else if (result && (result.state === 'empty' || (result.state === 'ok' && (!models || models.length === 0)))) {
          say(live, TEXT.empty);
        } else {
          say(live, TEXT.failed.replace('{reason}', (result && result.reasonText) || '未给出原因'));
        }
      })
      .catch(function () {
        if (thisGen !== generation) return;
        say(live, TEXT.failed.replace('{reason}', '页面连不上本地执行侧'));
      })
      .then(function () {
        if (pending !== thisGen) return;
        pending = 0;
        if (fetchBtn) fetchBtn.disabled = false;
      });
  }

  form.addEventListener('change', function (event) {
    var target = event.target;
    if (target && target.getAttribute && target.getAttribute('name') === 'mode') { refresh(); return; }
    refresh();
  });
  base.addEventListener('input', function () {
    var host = hostOf(base.value);
    // U-07: a different service host never inherits the previous host's key.
    if (host !== '' && lastHost !== '' && host !== lastHost) {
      key.value = '';
      say(live, ${JSON.stringify(t('detect.hostCleared'))});
    }
    if (host !== '') lastHost = host;
    clearList();
    refresh();
    if (snapshotDiffers(readSnapshot(), false)) markExpired(readSnapshot());
  });
  key.addEventListener('input', function () {
    clearList();
    refresh();
    var snapshot = readSnapshot();
    if (snapshot && key.value.trim() !== '') markExpired(snapshot);
  });
  manual.addEventListener('input', function () {
    refresh();
    if (snapshotDiffers(readSnapshot(), false)) markExpired(readSnapshot());
  });
  select.addEventListener('change', function () {
    refresh();
    if (snapshotDiffers(readSnapshot(), false)) markExpired(readSnapshot());
  });
  if (search) search.addEventListener('input', filterModels);
  if (fetchBtn) fetchBtn.addEventListener('click', lookup);
  form.addEventListener('submit', function () {
    try {
      window.sessionStorage.setItem(snapshotKey, JSON.stringify({
        runId: ${JSON.stringify(options.runId)},
        baseUrl: base.value.trim(),
        model: modelValue(),
        hadKey: key.value.trim() !== '',
      }));
      window.sessionStorage.removeItem(expiredKey);
    } catch (error) {}
  });
  if (demoLink) demoLink.addEventListener('click', function (event) {
    event.preventDefault();
    var mock = form.querySelector('input[name="mode"][value="mock"]');
    if (mock) mock.checked = true;
    refresh();
    if (start) start.focus();
  });
  refresh();
  if (snapshotDiffers(readSnapshot(), false)) markExpired(readSnapshot());
})();`;

  return renderV5Shell({ css: options.css, title: 'codex-compat · 检测', active: 'detect', body, script });
}

// ---------------------------------------------------------------------------
// run page
// ---------------------------------------------------------------------------

export interface V5RunOptions {
  css: string;
  runId: string;
  state: string;
  steps: Array<{ id: string; label: string; status: V5StepStatus; note: string }>;
  protocols?: V5ProtocolRow[];
  pollPath: string;
  stopPath: string;
  reportHref: string;
  history?: boolean;
  failure?: string | null;
}

const STATUS_TEXT: Record<V5StepStatus, string> = {
  pass: '通过',
  warn: '通过（有警告）',
  fail: '未通过',
  blocked: '被阻断',
  'not-tested': '未检测',
  running: '检测中',
  stopped: '已停止',
  'not-run': '未开始',
};

const PROTOCOL_STATUS_TEXT: Record<V5ProtocolStatus, string> = {
  passed: t('protocol.status.passed'),
  failed: t('protocol.status.failed'),
  running: t('protocol.status.running'),
  'no-result': t('protocol.status.no-result'),
  'not-run': t('protocol.status.not-run'),
};

function protocolTone(status: V5ProtocolStatus): string {
  return status === 'passed' ? 'ok' : status === 'failed' ? 'bad' : status === 'running' ? 'run' : 'idle';
}

function protocolRowHtml(row: V5ProtocolRow): string {
  const meta: string[] = [];
  if (row.httpStatus !== null) meta.push(`HTTP ${String(row.httpStatus)}`);
  if (row.durationMs !== null) meta.push(`${String(row.durationMs)} ms`);
  if (row.responseModel !== null) meta.push(`模型 ${row.responseModel}`);
  return `<li class="protocol-row" data-protocol="${esc(row.id)}" data-status="${esc(row.status)}">
      <div class="protocol-head">
        <span class="protocol-name">${esc(row.name)}</span>
        <span class="step-state protocol-state ${protocolTone(row.status)}" data-status="${esc(row.status)}">${esc(PROTOCOL_STATUS_TEXT[row.status])}</span>
      </div>
      <p class="protocol-detail">${esc(row.detail)}</p>
      ${meta.length === 0 ? '' : `<p class="protocol-meta">${esc(meta.join(' · '))}</p>`}
    </li>`;
}

function statusMark(status: V5StepStatus): string {
  const cls = status === 'pass' || status === 'warn' ? 'ok' : status === 'fail' || status === 'blocked' ? 'bad' : 'idle';
  return `<span class="step-state ${cls}" data-status="${esc(status)}">${esc(STATUS_TEXT[status] ?? status)}</span>`;
}

export function renderV5RunPage(options: V5RunOptions): string {
  const running = options.state === 'running' || options.state === 'queued' || options.state === 'stopping';
  const rows = options.steps
    .map(
      (step) => `<li class="step" data-step="${esc(step.id)}">
      <span class="step-mark" aria-hidden="true"><span class="spinner"${step.status === 'running' ? '' : ' hidden'}></span></span>
      <div class="step-body"><p class="step-name">${esc(step.label)}</p><p class="step-note">${esc(step.note)}</p></div>
      ${statusMark(step.status)}
    </li>`,
    )
    .join('');
  const body = `
<section class="hero">
  <p class="eyebrow">${esc(t('run.eyebrow'))}</p>
  <h1 id="runTitle">${esc(running ? t('run.title') : t('state.stopped'))}</h1>
  <p class="lede">${esc(t('run.lede'))}</p>
</section>
<section class="panel results" aria-labelledby="runTitle">
  <h2 class="section-title">${esc(t('run.overview'))}</h2>
  <ol class="steps" id="runSteps">${rows}</ol>
  ${
    options.protocols === undefined || options.protocols.length === 0
      ? ''
      : `<h2 class="section-title">${esc(t('run.protocols.title'))}</h2>
  <ul class="protocol-list" id="runProtocols">${options.protocols.map((row) => protocolRowHtml(row)).join('')}</ul>`
  }
  <div class="actions">
    <button type="button" id="stopButton" class="secondary"${options.state === 'stopping' ? ' disabled' : ''}${running ? '' : ' hidden'}>${esc(t('run.stop'))}</button>
    <a class="text-link" id="resultLink" href="${esc(options.reportHref)}"${running ? ' hidden' : ''}>${esc(t('run.report'))}</a>
  </div>
  <p class="note" id="runNote">${esc(running ? t('run.stopNote') : t('state.stopped.next'))}</p>
  ${options.history === true ? `<p class="note" id="historyNote">磁盘上的运行记录（不会再启动任何进程）</p>` : ''}
</section>
${options.failure ? `<section class="panel failure-panel" id="runFailure" role="alert">
  <h2 class="section-title">${esc(t('run.failure.title'))}</h2>
  <pre class="report-text">${esc(options.failure)}</pre>
</section>` : ''}
`;
  const script = `(function () {
  var stepsEl = document.getElementById('runSteps');
  var stopButton = document.getElementById('stopButton');
  var title = document.getElementById('runTitle');
  var note = document.getElementById('runNote');
  var link = document.getElementById('resultLink');
  var protocolList = document.getElementById('runProtocols');
  var TEXT = ${JSON.stringify({
    running: t('run.title'),
    stopped: t('state.stopped'),
    stopNote: t('run.stopNote'),
    stoppedNext: t('state.stopped.next'),
    stopRequested: '已发出停止请求：不再启动后续请求；不承诺在途请求已经取消。',
    report: t('run.report'),
    protocolText: PROTOCOL_STATUS_TEXT,
  })};
  var finished = ${JSON.stringify(!running)};
  function mark(id, status, durationMs, requests) {
    var li = stepsEl.querySelector('[data-step="' + id + '"]');
    if (!li) return;
    var node = li.querySelector('.step-state');
    if (node) {
      node.setAttribute('data-status', status);
      var text = ${JSON.stringify(STATUS_TEXT)};
      node.textContent = text[status] || status;
      node.className = 'step-state ' + (status === 'pass' || status === 'warn' ? 'ok' : status === 'fail' || status === 'blocked' ? 'bad' : 'idle');
    }
    var spin = li.querySelector('.spinner');
    if (spin) spin.hidden = status !== 'running';
  }
  function markProtocols(raw) {
    if (!protocolList || !raw) return;
    var ids = ['chat', 'messages'];
    for (var i = 0; i < ids.length; i += 1) {
      var entry = raw[ids[i]];
      if (!entry) continue;
      var li = protocolList.querySelector('[data-protocol="' + ids[i] + '"]');
      if (!li) continue;
      var stateNode = li.querySelector('.protocol-state');
      if (stateNode) {
        stateNode.setAttribute('data-status', entry.status);
        stateNode.textContent = TEXT.protocolText[entry.status] || entry.status;
        stateNode.className = 'step-state protocol-state ' + (entry.status === 'passed' ? 'ok' : entry.status === 'failed' ? 'bad' : entry.status === 'running' ? 'run' : 'idle');
      }
      var detailNode = li.querySelector('.protocol-detail');
      if (detailNode && typeof entry.detail === 'string') detailNode.textContent = entry.detail;
    }
  }
  function stop() {
    if (finished) return;
    if (stopButton) stopButton.disabled = true;
    fetch(${JSON.stringify(options.stopPath)}, { method: 'POST' })
      .then(function () { if (note) note.textContent = TEXT.stopRequested; })
      .catch(function () { if (note) note.textContent = '停止请求没有送达本地执行侧，请刷新页面查看状态。'; });
  }
  if (stopButton) stopButton.addEventListener('click', stop);
  if (finished) return;
  var timer = null;
  function poll() {
    fetch(${JSON.stringify(options.pollPath)})
      .then(function (response) { return response.json(); })
      .then(function (data) {
        if (!data) return;
        var list = data.steps || [];
        for (var i = 0; i < list.length; i += 1) mark(list[i].id, list[i].status, list[i].durationMs, list[i].requests);
        markProtocols(data.protocols);
        if (data.state && data.state !== 'running' && data.state !== 'queued' && data.state !== 'stopping') {
          finished = true;
          if (title) title.textContent = data.state === 'stopped' ? TEXT.stopped : TEXT.running;
          if (stopButton) stopButton.hidden = true;
          if (link) { link.hidden = false; link.textContent = TEXT.report; }
          if (note) note.textContent = data.state === 'stopped' ? TEXT.stoppedNext : '';
          if (timer !== null) window.clearInterval(timer);
          window.location.href = ${JSON.stringify(options.reportHref)};
        }
      })
      .catch(function () {});
  }
  timer = window.setInterval(poll, 800);
  poll();
})();`;
  return renderV5Shell({ css: options.css, title: 'codex-compat · 运行中', active: 'run', body, script });
}

// ---------------------------------------------------------------------------
// result page
// ---------------------------------------------------------------------------

function stepRow(step: V5Step): string {
  const duration = step.durationMs === null ? '—' : `${String(step.durationMs)} ms`;
  const requests = step.requests === null ? '—' : String(step.requests);
  return `<tr data-step="${esc(step.id)}"><td>${esc(stepLabelOf(step.id))}</td><td>${statusMark(step.status)}</td><td class="num">${esc(requests)}</td><td class="num">${esc(duration)}</td></tr>`;
}

function stepLabelOf(id: string): string {
  const labels: Record<string, string> = {
    connect: t('step.connect'),
    chat: t('step.chat'),
    stream: t('step.stream'),
    tools: t('step.tools'),
    continue: t('step.continue'),
  };
  return labels[id] ?? id;
}

export interface V5ResultOptions {
  css: string;
  runId?: string | null;
  sample?: string | null;
  canRecheck?: boolean;
  /** 0.7.1 DEF-1: where to poll while probes are still running; absent on a settled page. */
  pollPath?: string | null;
}

export function renderV5ResultPage(model: V5ResultModel, options: V5ResultOptions): string {
  const kind = model.verdictKind;
  const statusClass =
    kind === 'protocol-pass'
      ? 'tone-ok'
      : kind === 'protocol-fail'
        ? 'tone-fail'
        : kind === 'limited'
          ? 'tone-warn'
          : kind === 'account-blocked'
            ? 'tone-warn'
            : 'tone-fail';

  const critical = model.problems.filter((p) => p.kind === 'critical');
  const warnings = model.problems.filter((p) => p.kind === 'warning');

  const canBlock =
    model.can.length === 0
      ? `<p class="note">${esc(t('result.can.empty'))}</p>`
      : `<ul class="plain">${model.can.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`;
  const canCaveat = model.canCaveat ? `<p class="note">${esc(t('result.can.protocolCaveat'))}</p>` : '';

  const problemBlock = (list: typeof model.problems, heading: string): string =>
    list.length === 0
      ? ''
      : `<h3 class="sub-title">${esc(heading)}（${list.length}）</h3><ul class="problems">${list
          .map((p) => `<li class="problem ${p.kind}"><p class="problem-title">${esc(p.title)}</p><p class="problem-detail">${esc(p.detail)}</p></li>`)
          .join('')}</ul>`;
  const problemBody =
    model.problems.length === 0
      ? `<p class="note">${esc(model.state === 'completed' ? t('result.problems.none') : t('result.problems.missing'))}</p>`
      : `${problemBlock(critical, t('result.problems.critical'))}${problemBlock(warnings, t('result.problems.warning'))}`;

  const usageBlock =
    model.usage.length === 0
      ? ''
      : `<ul class="plain">${model.usage.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`;

  const initLink =
    options.runId === undefined || options.runId === null
      ? ''
      : `<p><a class="text-link" id="initConfigLink" href="/init/${encodeURIComponent(options.runId)}">预览写入 Codex 配置</a></p>`;
  const configBlock = model.config.allowed && model.config.snippet !== null
    ? `<div class="config-handover" id="configHandover">
        <h3 class="sub-title">${esc(t('result.config.title'))}</h3>
        <pre class="code" id="codex-config-text">${esc(model.config.snippet)}</pre>
        <button type="button" class="secondary js-copy" data-target="codex-config-text" data-copied="${esc(t('result.config.copied'))}" data-failed="${esc(t('result.config.copyFailed'))}" data-label="${esc(t('result.config.copy'))}">${esc(t('result.config.copy'))}</button>
        <p class="copy-status" role="status" aria-live="polite"></p>
        ${initLink}
      </div>`
    : `<p class="note" id="configUnavailable">${esc(t('result.config.notAvailable'))}${
        model.config.reasonKey === null ? '' : ` ${esc(t(model.config.reasonKey))}`
      }</p>`;

  const expiredBlock = `<p class="banner warn" id="expiredBanner" role="alert"${model.expired ? '' : ' hidden'}>${esc(t('result.expired'))}</p>`;

  const statuses = model.evidence.httpStatuses.length === 0 ? '—' : model.evidence.httpStatuses.map((s) => `HTTP ${s}`).join(' · ');
  const counts = model.evidence.counts;
  const tested = model.evidence.tested.length === 0 ? '—' : model.evidence.tested.map((line) => `<li>${esc(line)}</li>`).join('');
  const notTested = model.evidence.notTested.length === 0 ? '—' : model.evidence.notTested.map((line) => `<li>${esc(line)}</li>`).join('');
  const assertions =
    model.evidence.assertions.length === 0
      ? `<p class="note">${esc(t('result.evidence.noEvidence'))}</p>`
      : `<div class="table-wrap"><table class="evidence-table"><thead><tr><th>检查项</th><th>结果</th><th>HTTP</th></tr></thead><tbody>${model.evidence.assertions
          .map(
            (a) =>
              `<tr><td><code>${esc(a.id)}</code><br><span class="muted">${esc(a.name)}</span></td><td>${esc(
                a.status === 'pass' ? '通过' : a.status === 'skip' ? '跳过' : a.level === 'warning' ? '警告' : '未通过',
              )}</td><td class="num">${a.httpStatus === null ? '—' : String(a.httpStatus)}</td></tr>`,
          )
          .join('')}</tbody></table></div>`;

  const metaLine = [
    model.demo ? t('result.mockTag') : null,
    model.model === null ? null : `模型 ${model.model}`,
    model.endpointHost === null ? null : `端点 ${model.endpointHost}`,
    model.requests === null ? null : `请求 ${String(model.requests)}${model.maxRequests === null ? '' : ` / ${String(model.maxRequests)}`}`,
    model.generatedAt === null ? null : model.generatedAt,
  ]
    .filter((line): line is string => line !== null)
    .map((line) => `<span>${esc(line)}</span>`)
    .join('<span class="dot" aria-hidden="true">·</span>');

  const againLink =
    options.runId === undefined || options.runId === null
      ? `<a class="text-link" href="/">${esc(t('result.again'))}</a>`
      : `<a class="text-link" href="/">${esc(t('detect.btn.start'))}</a>`;

  const access = model.access;
  const accessTone =
    access.kind === 'native' || access.kind === 'converted'
      ? 'tone-ok'
      : access.kind === 'limited' || access.kind === 'checking'
        ? 'tone-warn'
        : 'tone-fail';
  const accessRowHtml = (row: V5AccessRow): string => `<li class="protocol-row access-row" data-access-row="${esc(row.id)}" data-status="${esc(row.status)}">
      <div class="protocol-head">
        <span class="protocol-name">${esc(row.label)}</span>
        <span class="step-state protocol-state ${protocolTone(row.status)}" data-status="${esc(row.status)}">${esc(PROTOCOL_STATUS_TEXT[row.status])}</span>
      </div>
      <p class="protocol-detail">${esc(row.detail)}</p>
    </li>`;
  const fallbackUsed = access.fallback.used;
  const fallbackBlock = fallbackUsed
    ? `<div class="fallback-block used" data-fallback="used">
        <h3 class="sub-title">${esc(t('access.fallback.used'))}</h3>
        <p class="note">${esc(access.fallback.method)}</p>
        <h4 class="sub-title">${esc(t('access.fallback.costsTitle'))}</h4>
        <ul class="plain">${access.fallback.costs.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
        <p class="note">${esc(access.fallback.note)}</p>
      </div>`
    : `<div class="fallback-block unused" data-fallback="unused">
        <p class="note">${esc(t('access.fallback.unused'))} ${esc(access.fallback.note)}</p>
      </div>`;
  const polling = Boolean(options.pollPath) && model.pending;
  const accessBlock = `<section class="panel access ${accessTone}" id="access" data-access="${esc(access.kind)}" data-fallback="${fallbackUsed ? 'used' : 'unused'}" aria-labelledby="accessTitle">
  <h2 class="section-title" id="accessTitle">${esc(t('access.title'))}</h2>
  <p class="verdict-word" id="accessConclusion">${esc(access.label)}</p>
  <p class="note">${esc(access.note)}</p>
  <ul class="protocol-list access-list">${accessRowHtml(access.native)}${accessRowHtml(access.conversion)}</ul>
  ${fallbackBlock}
  ${polling ? `<p class="note" id="accessPollNote" role="status" aria-live="polite">${esc(t('access.polling'))}</p>` : ''}
</section>`;

  const pollScript = polling
    ? `<script id="resultPoll" data-poll-path="${esc(options.pollPath ?? '')}">(function () {
  var note = document.getElementById('accessPollNote');
  var conclusion = document.getElementById('accessConclusion');
  var started = Date.now();
  var timer = null;
  function stop(message) { if (timer) window.clearInterval(timer); timer = null; if (note && message) note.textContent = message; }
  function pendingOf(data) {
    var s = data ? data.v5State : null;
    var terminal = s === 'completed' || s === 'failed' || s === 'stopped';
    var p = data && data.protocols ? data.protocols : {};
    var probing = (p.chat && p.chat.status === 'running') || (p.messages && p.messages.status === 'running');
    return !terminal || probing;
  }
  function tick() {
    if (Date.now() - started > 45000) { stop(${JSON.stringify(t('access.pollTimeout'))}); if (conclusion) conclusion.textContent = ${JSON.stringify('失败或无法确认')}; return; }
    fetch('${options.pollPath ?? ''}', { cache: 'no-store' })
      .then(function (response) { if (!response.ok) throw new Error('HTTP ' + response.status); return response.json(); })
      .then(function (data) {
        if (!pendingOf(data)) { stop(''); window.location.reload(); return; }
      })
      .catch(function () { stop(${JSON.stringify(t('access.pollFailed'))}); if (conclusion) conclusion.textContent = ${JSON.stringify('失败或无法确认')}; });
  }
  timer = window.setInterval(tick, 700);
  tick();
})();</script>`
    : '';

  const protocolBlock = `<section class="panel protocols" id="protocols" aria-labelledby="protocolsTitle">
  <h2 class="section-title" id="protocolsTitle">${esc(t('result.protocols.title'))}</h2>
  <ul class="protocol-list">${model.protocols.map((row) => protocolRowHtml(row)).join('')}</ul>
  <p class="note">${esc(t('result.protocols.note'))}</p>
</section>`;

  const body = `
<section class="hero">
  <p class="eyebrow">${esc(t('result.eyebrow'))}</p>
  <h1 class="result-headline">${esc(model.headline)}</h1>
  <p class="lede" id="resultSummary">${esc(model.summary)}</p>
  <p class="meta-line">${metaLine}</p>
</section>

${expiredBlock}

<section class="panel conclusion ${statusClass}" id="conclusion" data-kind="${esc(kind)}">
  <h2 class="section-title">${esc(t('result.title'))}</h2>
  <p class="verdict-word">${esc(model.headline)}</p>
  <p class="verdict-why">${esc(model.summary)}</p>
  <p class="next-step" id="nextStep"><span class="next-label">${esc(t('result.next'))}</span>${esc(model.nextStep)}</p>
</section>

${accessBlock}

${protocolBlock}

<section class="grid-qa">
  <article class="panel qa" id="qaCan">
    <h2 class="section-title">${esc(t('result.q.can'))}</h2>
    ${canBlock}
    ${canCaveat}
  </article>
  <article class="panel qa" id="qaProblem">
    <h2 class="section-title">${esc(t('result.q.problem'))}</h2>
    ${problemBody}
  </article>
  <article class="panel qa" id="qaUse">
    <h2 class="section-title">${esc(t('result.q.use'))}</h2>
    ${usageBlock}
    ${configBlock}
  </article>
</section>

<section class="actions-row">
  <button type="button" class="secondary" id="toggleEvidence" aria-expanded="false" aria-controls="evidence">${esc(t('result.evidence.title'))}</button>
  <a class="text-link" id="setupLink" href="/setup">接入向导：填写地址、Key 和模型</a>
  <a class="text-link" id="historyLink" href="/history">运行记录</a>
  ${againLink}
</section>

<details class="panel evidence" id="evidence">
  <summary>${esc(t('result.evidence.title'))} · ${esc(t('result.evidence.note'))}</summary>
  <div class="evidence-body">
    <p class="note">${esc(t('result.evidence.noteDetail'))}</p>
    <h3 class="sub-title">${esc(t('result.evidence.steps'))}</h3>
    <div class="table-wrap"><table><thead><tr><th>步骤</th><th>状态</th><th class="num">${esc(t('result.evidence.requests'))}</th><th class="num">耗时</th></tr></thead><tbody>${model.steps.map(stepRow).join('')}</tbody></table></div>
    <h3 class="sub-title">${esc(t('result.evidence.statuses'))}</h3>
    <p class="mono">${esc(statuses)}</p>
    <h3 class="sub-title">${esc(t('result.evidence.counts'))}</h3>
    <p>通过 ${counts.pass} · 关键未通过 ${counts.fail} · 警告 ${counts.warn} · 跳过 ${counts.skip}</p>
    <h3 class="sub-title">${esc(t('result.evidence.tested'))}</h3>
    <ul class="plain">${tested}</ul>
    <h3 class="sub-title">${esc(t('result.evidence.notTested'))}</h3>
    <ul class="plain">${notTested}</ul>
    ${assertions}
  </div>
</details>

<section class="panel report-panel" id="reportSection">
  <h2 class="section-title">${esc(t('result.report.title'))}</h2>
  <p class="note">${esc(t('result.report.previewTitle'))}</p>
  <div class="report-grid">
    <details class="report-block" id="reportZh">
      <summary>${esc(t('result.report.zh'))} · ${esc(t('result.report.open'))}</summary>
      <pre class="report-text" id="reportZhText">${esc(model.diagnostic.zh)}</pre>
      <button type="button" class="secondary js-copy" data-target="reportZhText" data-confirm="1" data-armed="0" data-arm-label="${esc(t('result.report.confirm'))}" data-arm-hint="${esc(t('result.report.armed'))}" data-copied="${esc(t('result.report.copied'))}" data-failed="${esc(t('result.report.copyFailed'))}" data-label="${esc(t('result.report.previewCopy'))}">${esc(t('result.report.previewCopy'))}</button>
      <p class="copy-status" role="status" aria-live="polite"></p>
    </details>
    <details class="report-block" id="reportEn" lang="en">
      <summary>${esc(t('result.report.en'))}</summary>
      <pre class="report-text" id="reportEnText">${esc(model.diagnostic.en)}</pre>
      <button type="button" class="secondary js-copy" data-target="reportEnText" data-confirm="1" data-armed="0" data-arm-label="Confirm copy" data-arm-hint="The full text is open above. Check it, then click Confirm copy again." data-copied="Copied to clipboard" data-failed="${esc(t('result.report.copyFailed'))}" data-label="Preview and copy">Preview and copy</button>
      <p class="copy-status" role="status" aria-live="polite"></p>
    </details>
  </div>
</section>

${pollScript}
`;

  const script = `(function () {
  // U-06: a detection whose address, model or key changed afterwards is shown as expired,
  // and its old configuration can no longer be copied. The flag is session-local only.
  var expired = false;
  try { expired = window.sessionStorage.getItem('cc_v5_expired') === '1'; } catch (error) {}
  if (expired) {
    var banner = document.getElementById('expiredBanner');
    if (banner) banner.hidden = false;
    var handover = document.getElementById('configHandover');
    if (handover) {
      handover.classList.add('expired');
      var staleButtons = handover.querySelectorAll('.js-copy');
      for (var s = 0; s < staleButtons.length; s += 1) {
        staleButtons[s].disabled = true;
        staleButtons[s].textContent = ${JSON.stringify(t('result.config.expiredButton'))};
      }
    }
  }
  var toggle = document.getElementById('toggleEvidence');
  var evidence = document.getElementById('evidence');
  if (toggle && evidence) {
    toggle.addEventListener('click', function () {
      evidence.open = !evidence.open;
      toggle.setAttribute('aria-expanded', evidence.open ? 'true' : 'false');
      if (evidence.open) evidence.scrollIntoView({ block: 'nearest' });
    });
    evidence.addEventListener('toggle', function () {
      toggle.setAttribute('aria-expanded', evidence.open ? 'true' : 'false');
    });
  }
  var reportBlocks = document.querySelectorAll('details.report-block');
  for (var rb = 0; rb < reportBlocks.length; rb += 1) {
    reportBlocks[rb].addEventListener('toggle', function (event) {
      if (event.currentTarget.open) return;
      var btn = event.currentTarget.querySelector('.js-copy[data-confirm="1"]');
      if (btn) {
        btn.setAttribute('data-armed', '0');
        btn.textContent = btn.getAttribute('data-label') || btn.textContent;
      }
    });
  }
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    var nodes = document.querySelectorAll('details[open]');
    var closed = false;
    for (var i = 0; i < nodes.length; i += 1) {
      if (nodes[i].id === 'evidence' || nodes[i].classList.contains('report-block')) { nodes[i].open = false; closed = true; }
    }
    if (closed) {
      // <details> fires its toggle event asynchronously; keep the trigger's state in step with
      // the fold we just closed so assistive tech sees the same thing the screen shows.
      if (toggle && evidence && !evidence.open) toggle.setAttribute('aria-expanded', 'false');
      event.preventDefault();
    }
  });
  var timers = new WeakMap();
  function statusFor(button) {
    var parent = button.parentElement;
    return parent ? parent.querySelector('.copy-status') : null;
  }
  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }
  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  var buttons = document.querySelectorAll('.js-copy');
  for (var i = 0; i < buttons.length; i += 1) {
    buttons[i].addEventListener('click', function (event) {
      var button = event.currentTarget;
      var status = statusFor(button);
      // U-12: a report is previewed first; only a second, confirmed click copies it.
      if (button.getAttribute('data-confirm') === '1' && button.getAttribute('data-armed') !== '1') {
        var holder = button.closest ? button.closest('details') : null;
        if (holder) holder.open = true;
        button.setAttribute('data-armed', '1');
        button.textContent = button.getAttribute('data-arm-label') || button.textContent;
        if (status) status.textContent = button.getAttribute('data-arm-hint') || '';
        return;
      }
      var target = document.getElementById(button.getAttribute('data-target') || '');
      var text = target ? (target.textContent || '') : '';
      copyText(text).then(function (ok) {
        var label = button.getAttribute('data-label') || button.textContent;
        if (ok) {
          button.setAttribute('data-armed', '0');
          if (status) status.textContent = button.getAttribute('data-copied') || '';
          var prior = timers.get(button);
          if (prior) window.clearTimeout(prior);
          button.textContent = button.getAttribute('data-copied') || label;
          timers.set(button, window.setTimeout(function () { button.textContent = label; }, 1800));
        } else {
          if (status) status.textContent = button.getAttribute('data-failed') || '';
        }
      });
    });
  }
})();`;

  return renderV5Shell({ css: options.css, title: 'codex-compat · 检测结果', active: 'result', body, script });
}

// ---------------------------------------------------------------------------
// empty pages
// ---------------------------------------------------------------------------

export function renderV5EmptyPage(kind: 'my-api' | 'messages', css: string): string {
  const key = kind === 'my-api' ? 'myApi' : 'messages';
  const body = `
<section class="hero">
  <p class="eyebrow">${esc(t(`${key}.title`))}</p>
  <h1>${esc(t(`${key}.title`))}</h1>
</section>
<section class="panel empty" id="${kind === 'my-api' ? 'myApiEmpty' : 'messagesEmpty'}">
  <p class="empty-title">${esc(t(`${key}.empty`))}</p>
  <p class="note">${esc(t(`${key}.emptyBody`))}</p>
  <a class="text-link" href="/">${esc(t(`${key}.cta`))}</a>
</section>
`;
  return renderV5Shell({ css, title: `codex-compat · ${t(`${key}.title`)}`, active: kind, body });
}
