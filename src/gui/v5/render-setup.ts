/**
 * 0.8: the setup wizard page and the verification-record page.
 *
 * The wizard collects the three fields (address, key, model) in one place, keeps the model
 * field free-form even when the model list is loading, empty or failed, and hands the same
 * input to the same minimal call `init` uses. The page only draws what `setup.ts` derives:
 * the five words and the four checks come from the shared state model, never from the view.
 */
import { esc } from './strings.js';
import { renderV5Shell } from './render.js';
import type { SetupCheck, SetupConfig, SetupFormErrors, SetupState, VerifyAssessment, VerifyRecord } from './setup.js';
import { assessVerifyRecord, evidenceRecordView, verifyHeadline } from './setup.js';

export interface V5SetupPageOptions {
  css: string;
  config: SetupConfig | null;
  state: SetupState;
  /** What the form shows: the saved values, or what the user just submitted after an error. */
  values: { baseUrl: string; model: string };
  hasSavedKey: boolean;
  keyMask: string | null;
  errors?: SetupFormErrors;
  notice?: string | null;
  /** True when a verification record exists for the current configuration. */
  hasRecord?: boolean;
}

function checkTone(status: SetupCheck['status']): string {
  if (status === 'passed') return 'ok';
  if (status === 'failed') return 'bad';
  if (status === 'running') return 'run';
  if (status === 'unknown') return 'unknown';
  return 'idle';
}

function checkItemsHtml(checks: SetupCheck[]): string {
  return checks
    .map(
      (check) =>
        `<li class="setup-check" data-check="${esc(check.id)}" data-status="${esc(check.status)}">` +
        `<span class="step-name">${esc(check.label)}</span>` +
        `<span class="step-state protocol-state ${checkTone(check.status)}">${esc(check.word)}</span>` +
        (check.detail === null ? '' : `<span class="step-detail muted">${esc(check.detail)}</span>`) +
        `</li>`,
    )
    .join('');
}

function fieldError(id: string, message: string | undefined): string {
  if (message === undefined) return '';
  return `<p class="field-error" id="${esc(id)}Error" role="alert">${esc(message)}</p>`;
}

function errorSummary(errors: SetupFormErrors): string {
  const list = Object.values(errors).filter((value): value is string => typeof value === 'string' && value !== '');
  if (list.length === 0) return '';
  return (
    `<div class="banner error" id="setupErrors" role="alert">` +
    `<p class="plain"><strong>还没有保存：</strong>请先修正下面的字段。</p>` +
    `<ul class="plain">${list.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>` +
    `</div>`
  );
}

function configLine(config: SetupConfig | null): string {
  if (config === null) return '';
  return (
    `<p class="meta-line" id="setupConfigMeta">` +
    `<span class="mono" data-config-id="${esc(config.configId)}">${esc(config.configId)}</span>` +
    `<span>模型 ${esc(config.model)}</span>` +
    `<span>Key ${esc(config.keyMask)}</span>` +
    `<span>${config.updatedAt === null ? '保存时间未知' : `保存于 ${esc(config.updatedAt.replace('T', ' '))}`}</span>` +
    `</p>`
  );
}

function primaryActionHtml(state: SetupState, config: SetupConfig | null): string {
  if (state.word === 'running') {
    return (
      `<div class="actions-row">` +
      `<a class="text-link" id="setupRunningLink" href="/report/${encodeURIComponent(state.attemptId ?? '')}">查看本次记录</a>` +
      `<span class="status" id="setupPollStatus" role="status" aria-live="polite">正在刷新结果…</span>` +
      `</div>`
    );
  }
  if (state.word === 'failed' && config !== null) {
    return (
      `<div class="actions-row">` +
      `<form method="post" action="/setup/verify" class="inline-form" id="setupRetryForm">` +
      `<input type="hidden" name="runId" value="retry" />` +
      `<input type="hidden" name="useSaved" value="1" />` +
      `<button type="submit" class="primary" id="setupRetry">带当前配置重试</button>` +
      `</form>` +
      `<a class="text-link" id="setupEditLink" href="#setupForm">改配置再试</a>` +
      `<a class="text-link" id="setupHistoryLink" href="/history">运行记录</a>` +
      `</div>`
    );
  }
  if (state.word === 'passed' && state.attemptId !== null) {
    return (
      `<div class="actions-row">` +
      `<a class="text-link" id="setupResultLink" href="/report/${encodeURIComponent(state.attemptId)}">查看本次结果</a>` +
      `<a class="text-link" id="setupHistoryLink" href="/history">运行记录</a>` +
      `</div>`
    );
  }
  return (
    `<div class="actions-row">` +
    `<a class="text-link" id="setupHistoryLink" href="/history">运行记录</a>` +
    `</div>`
  );
}

function statePanelHtml(options: V5SetupPageOptions): string {
  const { state, config } = options;
  const detail = state.detail === null ? '' : `<p class="plain" id="setupStateDetail">${esc(state.detail)}</p>`;
  const stage =
    state.failureStage === null
      ? ''
      : `<p class="plain" id="setupFailureStage">失败阶段：<strong>${esc(state.failureStage)}</strong></p>`;
  const progress =
    state.progress === null
      ? ''
      : `<p class="status" id="setupProgress" role="status" aria-live="polite">${esc(state.progress)}</p>`;
  return (
    `<section class="panel setup-state" id="setupState" data-setup-state="${esc(state.word)}" aria-labelledby="setupStateTitle">` +
    `<h2 class="section-title" id="setupStateTitle">当前配置</h2>` +
    `<p class="verdict-word" id="setupStateWord">${esc(state.label)}</p>` +
    `<p class="plain" id="setupStateHeadline">${esc(state.headline)}</p>` +
    stage +
    detail +
    progress +
    `<ul class="setup-checks" id="setupChecks">${checkItemsHtml(state.checks)}</ul>` +
    configLine(config) +
    primaryActionHtml(state, config) +
    `</section>`
  );
}

function wizardFormHtml(options: V5SetupPageOptions): string {
  const { values, errors = {}, hasSavedKey, keyMask, notice = null } = options;
  const baseUrlError = fieldError('setupBaseUrl', errors.baseUrl);
  const modelError = fieldError('setupModel', errors.model);
  const keyError = fieldError('setupApiKey', errors.apiKey);
  const invalid = (message: string | undefined): string => (message === undefined ? '' : ' aria-invalid="true"');
  const keyPlaceholder =
    hasSavedKey && keyMask !== null && keyMask !== ''
      ? `留空 = 保留已保存的 Key（${keyMask}）`
      : 'sk-…（只在这个页面里用，不写盘）';
  const noticeHtml =
    notice === null || notice === ''
      ? ''
      : `<div class="banner" id="setupNotice" role="status">${esc(notice)}</div>`;
  return (
    `<section class="panel" id="setupWizard" aria-labelledby="setupWizardTitle">` +
    `<h2 class="section-title" id="setupWizardTitle">接入配置</h2>` +
    `<p class="lede" id="setupWizardLede">地址、Key 和模型名在同一处填写。保存后这份配置属于这三项；改了任意一项，当前配置回到「待验证」，原来的结果留在历史里。</p>` +
    noticeHtml +
    errorSummary(errors) +
    `<form method="post" action="/setup/save" id="setupForm" novalidate>` +
    `<input type="hidden" name="runId" value="setup" />` +
    `<div class="field">` +
    `<label for="setupBaseUrl">API 地址</label>` +
    `<input type="text" id="setupBaseUrl" name="baseUrl" value="${esc(values.baseUrl)}" placeholder="https://你的网关.example/v1" autocomplete="off" spellcheck="false" inputmode="url"${invalid(errors.baseUrl)} aria-describedby="setupBaseUrlHint${errors.baseUrl === undefined ? '' : ' setupBaseUrlError'}" />` +
    `<p class="hint" id="setupBaseUrlHint">就是 Codex 会用的那个网关地址，例如 https://网关/v1 或 http://127.0.0.1:7877/v1。</p>` +
    baseUrlError +
    `</div>` +
    `<div class="field">` +
    `<label for="setupApiKey">API Key</label>` +
    `<input type="password" id="setupApiKey" name="apiKey" value="" placeholder="${esc(keyPlaceholder)}" autocomplete="off" spellcheck="false"${invalid(errors.apiKey)} aria-describedby="setupApiKeyHint${errors.apiKey === undefined ? '' : ' setupApiKeyError'}" />` +
    `<p class="hint" id="setupApiKeyHint">Key 不回显、不写盘：界面只显示掩码；留空表示保留已保存的 Key，填新值表示替换。它只作为环境变量交给验证所用的子进程，不写进命令行、日志或报告。短于 6 个字符的常见 Key 无法在误伤正常文字的风险下替换：诊断会记下警告，数据路径遇到包含它的回答会整段扣留，而不是假装正常。</p>` +
    keyError +
    `</div>` +
    `<div class="field">` +
    `<label for="setupModel">模型名</label>` +
    `<input type="text" id="setupModel" name="model" value="${esc(values.model)}" placeholder="gpt-5-codex" autocomplete="off" spellcheck="false"${invalid(errors.model)} aria-describedby="setupModelHint${errors.model === undefined ? '' : ' setupModelError'}" />` +
    `<div class="actions-row field-tools">` +
    `<button type="button" class="secondary" id="setupFetchModels">读取模型列表</button>` +
    `<span class="status" id="setupModelStatus" role="status" aria-live="polite"></span>` +
    `</div>` +
    `<select id="setupModelList" class="model-select" aria-label="从模型列表里选一个" hidden></select>` +
    `<p class="hint" id="setupModelHint">始终可以手填；列表加载中、为空或读取失败时，手填的模型名会被保留，照样可以提交验证。</p>` +
    modelError +
    `</div>` +
    `<div class="actions-row">` +
    `<button type="submit" class="primary" id="setupSave">保存修改</button>` +
    `<button type="submit" class="secondary" id="setupVerify" formaction="/setup/verify">验证接入</button>` +
    `<a class="text-link" id="setupCancel" href="/setup">取消修改</a>` +
    `</div>` +
    `<p class="hint">点「验证接入」= 保存这三项并发出一条最小请求（POST /responses，不带工具、不落盘）。失败时首屏会显示失败阶段，并给出带入当前配置的重试入口。</p>` +
    `</form>` +
    `</section>`
  );
}

function evidencePanelHtml(options: V5SetupPageOptions): string {
  const { config } = options;
  if (config === null) {
    return (
      `<section class="panel" id="setupEvidencePanel">` +
      `<h2 class="section-title">证据导出</h2>` +
      `<p class="plain">保存一份配置并至少验证一次之后，这里会给出 JSON / Markdown 两份证据导出（不含明文 Key）。</p>` +
      `</section>`
    );
  }
  return (
    `<section class="panel" id="setupEvidencePanel">` +
    `<h2 class="section-title">证据导出</h2>` +
    `<p class="plain">导出当前配置和属于它的验证记录：时间、记录标识、配置标识、检查项、状态、失败阶段和结果来源；Key 只保留掩码。</p>` +
    `<div class="actions-row">` +
    `<a class="text-link" id="setupExportJson" href="/setup/export.json">导出 JSON</a>` +
    `<a class="text-link" id="setupExportMd" href="/setup/export.md">导出 Markdown</a>` +
    `<a class="text-link" id="setupHistoryLink2" href="/history">全部运行记录</a>` +
    `</div>` +
    `</section>`
  );
}

const SETUP_SCRIPT = `
(function () {
  function byId(id) { return document.getElementById(id); }
  var state = byId('setupState');
  var baseUrl = byId('setupBaseUrl');
  var apiKey = byId('setupApiKey');
  var model = byId('setupModel');
  var fetchModels = byId('setupFetchModels');
  var status = byId('setupModelStatus');
  var list = byId('setupModelList');

  function setModelStatus(text) { if (status) status.textContent = text; }

  if (fetchModels) {
    fetchModels.addEventListener('click', function () {
      var url = baseUrl ? baseUrl.value.trim() : '';
      var key = apiKey ? apiKey.value.trim() : '';
      if (url === '') { setModelStatus('先填 API 地址，再读取模型列表。'); return; }
      fetchModels.disabled = true;
      setModelStatus('正在读取模型列表…');
      fetch('/api/setup/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: url, apiKey: key })
      }).then(function (response) { return response.json(); }).then(function (data) {
        if (data.state === 'ok' && Array.isArray(data.models) && data.models.length > 0) {
          list.innerHTML = '';
          for (var i = 0; i < data.models.length; i += 1) {
            var option = document.createElement('option');
            option.value = data.models[i];
            option.textContent = data.models[i];
            list.appendChild(option);
          }
          list.hidden = false;
          setModelStatus('读到 ' + data.models.length + ' 个模型，可以在下面选，也可以继续手填。');
          if (model && model.value.trim() === '') { model.value = data.models[0]; }
        } else if (data.state === 'empty' || data.state === 'ok') {
          // OBS-2: the server reports an empty list as state 'empty' (P0-4); the page treats it the
          // same way as the other detect screens do — one empty-list message, typed model unblocked.
          list.hidden = true;
          setModelStatus('列表是空的：直接手填模型名，照样可以验证。');
        } else {
          list.hidden = true;
          setModelStatus('模型列表没有读到' + (data.reasonText ? '：' + data.reasonText : '') + '。手填的模型名不受影响，可以继续。');
        }
      }).catch(function () {
        list.hidden = true;
        setModelStatus('模型列表请求失败。手填的模型名不受影响，可以继续。');
      }).then(function () {
        fetchModels.disabled = false;
      });
    });
  }
  if (list && model) {
    list.addEventListener('change', function () {
      if (list.value !== '') { model.value = list.value; model.focus(); }
    });
  }

  var poll = byId('setupPoll');
  if (poll) {
    var attempt = poll.getAttribute('data-attempt') || '';
    var stopped = false;
    var started = Date.now();
    function check() {
      if (stopped) return;
      fetch(poll.getAttribute('data-poll'), { cache: 'no-store' })
        .then(function (response) { return response.json(); })
        .then(function (data) {
          if (data && data.state && data.state.label !== '验证中') {
            window.location.reload();
            return;
          }
          if (data && data.state && data.state.attemptId !== attempt && data.state.attemptId !== null) {
            window.location.reload();
            return;
          }
        })
        .catch(function () {})
        .then(function () {
          if (Date.now() - started > 60000) {
            stopped = true;
            var line = byId('setupPollStatus');
            if (line) line.textContent = '还没拿到结果：这一页停止刷新。可以点「运行记录」看那条记录，或稍后刷新。';
            return;
          }
          window.setTimeout(check, 700);
        });
    }
    window.setTimeout(check, 700);
  }
})();
`;

export function renderV5SetupPage(options: V5SetupPageOptions): string {
  const { state } = options;
  const poll =
    state.word === 'running'
      ? `<div id="setupPoll" data-poll="/api/setup" data-attempt="${esc(state.attemptId ?? '')}" hidden></div>`
      : '';
  const body = [
    `<section class="hero">`,
    `<p class="eyebrow">接入向导</p>`,
    `<h1 class="result-headline">在一处填好地址、Key 和模型名，再验证接入</h1>`,
    `<p class="lede">验证复用 <code class="mono">init</code> 的同一套配置校验和最小调用：向导负责收集输入、展示进度、呈现错误和提供重试；结论来自执行证据，不属于哪一次点击。</p>`,
    `<div class="actions-row">`,
    `<a class="text-link" id="setupHomeLink" href="/">检测这个网关</a>`,
    `<a class="text-link" id="setupHistoryLinkTop" href="/history">运行记录</a>`,
    `</div>`,
    `</section>`,
    statePanelHtml(options),
    poll,
    wizardFormHtml(options),
    evidencePanelHtml(options),
  ].join('');
  return renderV5Shell({ css: options.css, title: '接入向导 · codex-compat', active: null, body, script: SETUP_SCRIPT });
}

// ---------------------------------------------------------------------------
// a verification record's own page
// ---------------------------------------------------------------------------

export interface VerifyRecordPageOptions {
  css: string;
  record: VerifyRecord;
  configId: string | null;
  configModel: string | null;
  configKeyMask: string | null;
  /** True when this is the newest record of the current configuration. */
  isCurrent: boolean;
}

export function verifyRecordTone(record: VerifyRecord): string {
  if (record.state === 'running' || record.state === 'pending') return 'running';
  const label = verifyRecordLabel(record);
  return label === '通过' ? 'ok' : label === '失败' ? 'bad' : 'unknown';
}

export function evidenceNote(assessment: VerifyAssessment): string {
  // R3-C (OBS-11): distinguish the two missing-evidence cases by issue prefix.
  // A substring test on "缺少" also matched "记录缺少总体结果（ok）", which then
  // told the reader that checks were missing when only the overall result was.
  if (assessment.issues.some((issue) => issue.startsWith('记录缺少检查项'))) {
    return '这份记录缺少检查项：结论按「未知」处理，不按记录自报的 ok 字段补判。';
  }
  if (assessment.issues.some((issue) => issue.startsWith('记录缺少总体结果'))) {
    return '这份记录缺少总体结果：结论按「未知」处理，不按记录自报的字段补判。';
  }
  return '这份记录的证据对不上：结论按「未知」处理，不按记录自报的字段补判。';
}

export function verifyRecordLabel(record: VerifyRecord): string {
  if (record.state === 'running' || record.state === 'pending') return '验证中';
  const assessment = assessVerifyRecord(record);
  if (assessment.resultWord === '通过' || assessment.resultWord === '失败') return assessment.resultWord;
  if (assessment.resultWord === '未知') return '未知';
  // An interrupted record has no conclusion of its own; a stored failed check is still a failure.
  return assessment.checks.some((check) => check.status === 'failed') ? '失败' : '未知';
}

export function renderVerifyRecordPage(options: VerifyRecordPageOptions): string {
  const { record } = options;
  const label = verifyRecordLabel(record);
  const tone = verifyRecordTone(record);
  const assessment = assessVerifyRecord(record);
  const checks = assessment.checks;
  const stage =
    record.failureStage === null
      ? ''
      : `<p class="plain" id="verifyFailureStage">失败阶段：<strong>${esc(record.failureStage)}</strong></p>`;
  // OBS-5: only a trusted pass may show the record's own wording as the conclusion; for every
  // other outcome the stored detail is labelled as the record's original text.
  const detail =
    record.detail === null
      ? ''
      : `<p class="plain" id="verifyDetail">${assessment.resultWord === '通过' ? '' : '记录原文：'}${esc(record.detail)}</p>`;
  // A completed record whose stored evidence cannot support a conclusion says why it reads 未知
  // instead of trusting the record's own ok field.
  const missingNote =
    record.state === 'completed' && assessment.resultWord === '未知'
      ? `<p class="plain" id="verifyMissingNote">${esc(evidenceNote(assessment))}</p>`
      : '';
  const source = evidenceRecordView(record).source;
  const sourceText =
    source === 'loopback-control'
      ? '本机回环地址（可控响应）'
      : source === 'remote-service'
        ? '远端服务'
        : '未知';
  const html =
    `<p class="eyebrow">接入验证记录</p>` +
    `<h1 class="result-headline" id="verifyHeadline">${esc(verifyHeadline(record, assessment))}</h1>` +
    `<section class="panel conclusion" data-verify-state="${esc(tone)}" data-verify-label="${esc(label)}">` +
    `<p class="verdict-word" id="verifyLabel">${esc(label)}</p>` +
    missingNote +
    stage +
    detail +
    `<ul class="setup-checks" id="verifyChecks">${checkItemsHtml(checks)}</ul>` +
    `<p class="meta-line">` +
    `<span class="mono">${esc(record.runId)}</span>` +
    `<span>入口：接入向导</span>` +
    `<span>配置 <span class="mono">${esc(options.configId ?? '（无配置关联）')}</span></span>` +
    `<span>模型 ${esc(record.model ?? options.configModel ?? '未知')}</span>` +
    `<span>Key ${esc(record.keyMask ?? options.configKeyMask ?? '未知')}</span>` +
    `<span>来源：${esc(sourceText)}</span>` +
    `<span>${esc((record.startedAt ?? '时间未知').replace('T', ' '))}</span>` +
    `</p>` +
    `</section>` +
    `<section class="actions-row">` +
    `<a class="text-link" id="verifySetupLink" href="/setup">回到接入向导${options.isCurrent ? '' : '（当前配置）'}</a>` +
    `<a class="text-link" id="verifyExportJson" href="/report/${encodeURIComponent(record.runId)}/export.json">导出这条记录 JSON</a>` +
    `<a class="text-link" id="verifyExportMd" href="/report/${encodeURIComponent(record.runId)}/export.md">导出这条记录 Markdown</a>` +
    `<a class="text-link" id="verifyHistoryLink" href="/history">运行记录</a>` +
    `</section>`;
  const script =
    record.state === 'running' || record.state === 'pending'
      ? `<script>setTimeout(function () { window.location.reload(); }, 1200);</script>`
      : '';
  return renderV5Shell({
    css: options.css,
    title: '接入验证记录 · codex-compat',
    active: null,
    body: html,
    script: script === '' ? undefined : script,
  });
}
