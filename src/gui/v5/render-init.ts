/**
 * The `init` page: show the config diff first, write only after the operator asks, then offer
 * one consent-gated minimal call against the written file.
 *
 * Everything shown comes from the plan/apply/verify values passed in — this module computes
 * nothing about the endpoint and never sees a key beyond rendering the verify outcome.
 */
import { esc } from './strings.js';
import { renderV5Shell } from './render.js';
import type { CodexInitError, CodexInitPlan } from '../../codex-config/init.js';
import type { CodexVerifyResult } from '../../codex-config/verify.js';

export interface V5InitApplied {
  wrote: boolean;
  backupName: string | null;
  adds: number;
  removes: number;
}

export interface V5InitOptions {
  css: string;
  runId: string;
  targetDisplay: string;
  plan: CodexInitPlan | CodexInitError;
  /** The preview this form confirms; POST /apply refuses without it. */
  planToken?: string | null;
  applied: V5InitApplied | null;
  stale: boolean;
  verify: CodexVerifyResult | null;
  error: string | null;
}

function diffText(plan: CodexInitPlan): string {
  return plan.diff
    .map((line) => {
      const prefix = line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  ';
      return `${prefix}${line.text}`;
    })
    .join('\n');
}

function verifyBlock(verify: CodexVerifyResult, runId: string): string {
  const fixes =
    verify.fixes.length === 0
      ? ''
      : `<h3 class="sub-title">下一步怎么做</h3><ul class="plain">${verify.fixes.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`;
  const reply =
    verify.reply === null ? '' : `<h3 class="sub-title">模型的回复</h3><pre class="code" id="verifyReply">${esc(verify.reply)}</pre>`;
  const sent = verify.requestSent ? '已发送 1 条最小请求。' : '这次没有发送请求。';
  return `<section class="panel" id="verifyResult" data-ok="${verify.ok ? 'true' : 'false'}" data-kind="${esc(verify.kind)}">
    <h2 class="section-title">最小调用验证</h2>
    <p class="verdict-word">${esc(verify.headline)}</p>
    <p>${esc(verify.detail)}</p>
    <p class="note" id="verifySent">${esc(sent)}${verify.status === null ? '' : ` HTTP ${String(verify.status)}`}</p>
    ${reply}
    ${fixes}
    <p><a class="text-link" href="/init/${esc(runId)}">重新预览配置</a></p>
  </section>`;
}

export function renderV5InitPage(options: V5InitOptions): string {
  const { plan } = options;
  let body = '';
  if (!plan.ok) {
    body = `
<section class="hero">
  <p class="eyebrow">Codex 配置</p>
  <h1>还不能生成 Codex 配置</h1>
</section>
<section class="panel" id="initError">
  <p class="note">${esc(plan.error)}</p>
  <p><a class="text-link" href="/report/${esc(options.runId)}">回到检测结果</a></p>
</section>`;
  } else {
    const changedSummary = plan.changed
      ? `会新增 ${String(plan.adds)} 行、移除 ${String(plan.removes)} 行。`
      : '和目标文件完全一致，不需要写入。';
    const warnings =
      plan.warnings.length === 0
        ? ''
        : `<ul class="plain">${plan.warnings.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`;
    const applyForm = plan.changed && options.applied === null && !options.stale
      ? `<form method="post" action="/init/${esc(options.runId)}/apply" class="init-apply">
          <input type="hidden" name="planToken" id="planToken" value="${esc(options.planToken ?? '')}">
          <p class="note">写入前会把原文件备份成同目录下的 .bak-时间 文件；只替换 model、model_provider 和 [model_providers.codex-compat] 这一段，其它内容原样保留。</p>
          <button type="submit" class="primary" id="applyInit">写入 Codex 配置</button>
        </form>`
      : '';
    const applied = options.applied;
    const staleOrResult = options.stale
      ? `<p class="banner warn" id="initStale" role="alert">目标文件在预览之后变了：请重新预览一次，确认差异后再写入。</p>`
      : applied === null
        ? ''
        : `<p class="banner ${applied.wrote ? 'ok' : 'warn'}" id="initApplied">${
            applied.wrote
              ? `已写入配置。${applied.backupName === null ? '原文件不存在，已新建。' : `原文件已备份为 ${esc(applied.backupName)}。`}`
              : '文件和目标一致，本次没有改动。'
          }</p>`;
    const errorLine =
      options.error === null ? '' : `<p class="banner warn" id="initApplyError" role="alert">${esc(options.error)}</p>`;
    const showVerify = options.applied !== null || !plan.changed || options.verify !== null;
    const verifyPanel = !showVerify
      ? ''
      : `<section class="panel" id="verifyPanel">
  <h2 class="section-title">发一条最小请求验证</h2>
  <p class="note">点这个按钮会读取刚写入的配置，发 1 条最小请求（不是完整检测）。不发就不会消耗额度。Key 只在这次请求里使用，不落盘。</p>
  <form method="post" action="/init/${esc(options.runId)}/verify" class="verify-form">
    <label class="field"><span class="field-label">Key（可选）</span><input type="password" name="apiKey" id="verifyKey" autocomplete="off" placeholder="留空则读环境变量 ${esc(plan.envKey)}"></label>
    <label class="check"><input type="checkbox" name="consent" value="1" id="verifyConsent"> 我同意现在向这个地址发送 1 条最小请求</label>
    <button type="submit" class="secondary" id="verifyInit" disabled>同意并发送最小请求</button>
  </form>
</section>`;
    body = `
<section class="hero">
  <p class="eyebrow">Codex 配置</p>
  <h1>写入 Codex 配置</h1>
  <p class="lede">先看差异，再决定写不写。写入前会备份原文件；配置里只写环境变量名 <code>${esc(plan.envKey)}</code>，不会写 Key 本身。</p>
</section>

${staleOrResult}
${errorLine}

<section class="panel" id="initPlan">
  <h2 class="section-title">预览改动</h2>
  <p class="meta-line"><span>目标文件 ${esc(options.targetDisplay)}</span><span class="dot" aria-hidden="true">·</span><span>模型 ${esc(plan.model)}</span></p>
  <p class="diff-summary" id="diffSummary">${esc(changedSummary)}</p>
  ${warnings}
  <pre class="code" id="configDiff">${esc(diffText(plan))}</pre>
  ${applyForm}
</section>

${verifyPanel}

${options.verify === null ? '' : verifyBlock(options.verify, options.runId)}

<p><a class="text-link" href="/report/${esc(options.runId)}">回到检测结果</a></p>`;
  }

  const script = `(function () {
  var consent = document.getElementById('verifyConsent');
  var button = document.getElementById('verifyInit');
  if (!consent || !button) return;
  function sync() { button.disabled = !consent.checked; }
  sync();
  consent.addEventListener('change', sync);
})();`;
  return renderV5Shell({ css: options.css, title: 'codex-compat · 写入 Codex 配置', active: 'result', body, script });
}
