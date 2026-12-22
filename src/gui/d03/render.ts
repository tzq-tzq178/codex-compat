/**
 * D03 page renderer — turns the view model into HTML, and nothing else.
 *
 * WHY a pure string builder: the page must be testable without a browser, and the
 * frozen package forbids guessing at what a value means. `renderD03Page(view)` is a
 * function of the view model alone, so `tests/gui-d03-render.test.ts` can assert the
 * exact wording rules (four questions in order, no bare PASS, "未提供" instead of a
 * fabricated zero, mock banner on every screen) without a DOM.
 *
 * The page never recomputes: every number and word below is read from `D03View`, which
 * in turn only reads the report JSON.
 */

import { esc, scalar, statusDisplay, yesNo, MISSING_TEXT } from '../shared/view-helpers.js';
import { operationalNext, operationalReason, type D03Failure, type D03View } from '../d03-view.js';
import type { CodexConfigSnippet } from '../../codex-config/index.js';

const QUESTION_INDEX = ['①', '②', '③', '④'];

function bannerFor(view: D03View): string {
  if (view.error !== null) {
    const kindWord =
      view.error.kind === 'empty' ? '文件为空' : view.error.kind === 'unreadable-json' ? '无法解析' : '不是报告';
    const detail = view.error.detail === null ? '' : `<span class="source-line">${esc(view.error.detail)}</span>`;
    return `<div class="banner error"><span class="glyph">✕</span><div><strong>${esc(kindWord)}：</strong>${esc(
      view.error.message,
    )}${detail}</div></div>`;
  }
  if (view.mock) {
    return `<div class="banner mock"><span class="glyph">模拟</span><div>${esc(view.sourceLabel)}</div></div>`;
  }
  if (view.sourceLabel.startsWith('真实来源')) {
    return `<div class="banner live"><span class="glyph">真实</span><div>${esc(view.sourceLabel)}</div></div>`;
  }
  return `<div class="banner unknown"><span class="glyph">?</span><div>${esc(view.sourceLabel)}</div></div>`;
}

function headerBlock(view: D03View, withSamplePicker: boolean): string {
  // The meta line names the tool and the time, nothing else: `schemaVersion` and `mode` are
  // report field names, and they read as machinery in the first line of the page. Both are
  // printed verbatim in the technical fold (see fieldLinesBlock).
  const meta = [
    `${esc(view.identity.tool.display)} ${esc(view.identity.version.display)}`,
    `生成时间 ${esc(view.identity.generatedAt.display)}`,
  ].join(' · ');
  // A1: the picker exists for the built page, where `d03.js` fills the options and reacts to
  // `location.hash`. A page served without that script would show an empty control, so the
  // picker is only rendered when the caller brings the sample list with it.
  const picker = withSamplePicker
    ? `  <label class="sample-picker">报告样本
    <select id="sample-select"></select>
  </label>
`
    : '';
  return `<header class="header">
  <h1>codex-compat 检测结果</h1>
  <span class="meta">${meta}</span>
${picker}</header>`;
}

function verdictTitle(view: D03View): string {
  const badges = [
    `<span class="badge">范围：${esc(view.verdict.scope.display)}</span>`,
    `<span class="badge">完整性：${view.verdict.incomplete.value === true ? '不完整' : yesNo(view.verdict.incomplete.value)}</span>`,
    `<span class="badge">真实 Codex CLI：${yesNo(view.verdict.realCliTested.value)}</span>`,
  ];
  if (view.verdict.cliVerified.value !== null) {
    badges.push(`<span class="badge">CLI 会话：${yesNo(view.verdict.cliVerified.value)}</span>`);
  }
  return `<div class="verdict-title">
  <h2>判定：${esc(view.verdict.levelLabel)}</h2>
  ${badges.join('\n  ')}
</div>
<p class="verdict-sub">等级原样引用报告字段 <code>verdict.level</code>，本页不重新计算、不提升也不降低结论${
    view.verdict.completenessNote.missing
      ? ''
      : `；报告自述：${esc(view.verdict.completenessNote.display)}`
  }。</p>`;
}

function questionsBlock(view: D03View): string {
  // The four answers stay first-screen material; only their provenance lines move into the
  // technical fold (they name report fields, which is internal vocabulary).
  return `<section class="q-grid">
${view.questions
  .map(
    (q, index) => `  <div class="q-card">
    <span class="q-index">${QUESTION_INDEX[index] ?? ''}</span>
    <span class="q-question">${esc(q.question)}</span>
    <div class="q-answer">${esc(q.answer)}</div>
    ${q.boundary === null ? '' : `<div class="q-boundary">${esc(q.boundary)}</div>`}
  </div>`,
  )
  .join('\n')}
</section>`;
}

/** Where each of the four answers was read from — inside the fold, with the page codes. */
function sourcesBlock(view: D03View): string {
  return `<section>
  <h3>四个答案的字段来源</h3>
  <ul class="list">
${view.questions
  .map((q, index) => `    <li>${QUESTION_INDEX[index] ?? ''} 来源：${esc(q.source)}</li>`)
  .join('\n')}
  </ul>
</section>`;
}

/**
 * The report's own identifying fields, verbatim, in the fold. They used to sit in the page
 * header, where `schemaVersion 1.0 · mode live` was the second thing a reader saw; a reader
 * deciding whether the gateway is usable has no use for either name, while an acceptance
 * record needs both exact.
 */
function fieldLinesBlock(view: D03View): string {
  return `<section>
  <h3>报告标识字段（原样）</h3>
  <ul class="list">
    <li>schemaVersion：${esc(view.identity.schemaVersion.display)}</li>
    <li>mode：${esc(view.identity.mode.display)}</li>
    <li>verdict.level：${esc(view.verdict.level.display)}</li>
    <li>verdict.scope：${esc(view.verdict.scope.display)}</li>
    <li>verdict.incomplete：${
      view.verdict.incomplete.value === null ? esc(view.verdict.incomplete.display) : String(view.verdict.incomplete.value)
    }</li>
  </ul>
</section>`;
}

function ceilingsBlock(view: D03View): string {
  const rungs = (active: string | null): string =>
    ['NOT-READY', 'RESPONSES-COMPATIBLE', 'CODEX-SMOKE-TESTED', 'CODEX-READY']
      .map((rung) => `<span class="rung${rung === active ? ' active' : ''}">${esc(rung)}</span>`)
      .join('<span class="arrow">→</span>');
  const relationWord: Record<D03View['ceilings']['relation'], string> = {
    equal: '等级相同',
    'evidence-lower': '证据上限更低',
    'evidence-higher': '证据上限更高',
    unknown: '无法比较',
  };
  return `<section class="panel">
  <h3>结论的上限：协议能力 vs 本次证据</h3>
  <div class="ladder"><span class="rung">协议上限</span>${rungs(view.ceilings.protocol.value)}</div>
  <div class="ladder"><span class="rung">证据上限</span>${rungs(view.ceilings.evidence.value)}</div>
  <p><strong>${esc(relationWord[view.ceilings.relation])}</strong>：${esc(view.ceilings.explanation)}</p>
  <p class="note">两个 ceiling 是阶梯上的等级，本页不做数值相减、不算百分比、不给综合评分。来源：<code>${esc(
    view.ceilings.protocol.source,
  )}</code> / <code>${esc(view.ceilings.evidence.source)}</code>。</p>
</section>`;
}

function countCell(label: string, value: number | null, tone: string, hint: string): string {
  return `<div class="count ${value === null ? 'missing' : tone}">
    <span class="k">${esc(label)}</span>
    <span class="v">${value === null ? MISSING_TEXT : value}</span>
    <span class="k">${esc(hint)}</span>
  </div>`;
}

function countsBlock(view: D03View): string {
  const c = view.counts;
  return `<section class="panel">
  <h3>四类计数（按断言行自身的 status）</h3>
  <div class="counts">
    ${countCell('通过', c.passed, 'pass', '✓')}
    ${countCell('注意', c.warned, 'warn', '!')}
    ${countCell('失败', c.failed, 'fail', '✕')}
    ${countCell('跳过', c.skipped, 'skip', `不适用 ${c.skippedNotApplicable ?? MISSING_TEXT} / 未验证 ${c.skippedUnverified ?? MISSING_TEXT}`)}
  </div>
  <p class="note">${esc(c.note)} 同一报告内重复出现的检查项行数：${scalar(c.duplicateIdRows.value, { mono: true })}（来源 <code>${esc(
    c.duplicateIdRows.source,
  )}</code>）。</p>
</section>`;
}

function notTestedBlock(view: D03View): string {
  // The heading names the count, not the report field: `scope.notTested` is quoted verbatim in
  // the technical fold (fieldLinesBlock / sourcesBlock), which is where a reviewer reads it.
  if (view.notTested.items.length === 0) {
    return `<section class="panel not-tested">
  <h3>未测试清单（0 条）</h3>
  <p class="note">报告没有给出未测试清单；本页不把它当成"全部已测"。</p>
</section>`;
  }
  return `<section class="panel not-tested">
  <h3>未测试清单（${view.notTested.items.length} 条，与「跳过」那一栏分开呈现）</h3>
  <ul class="list">
${view.notTested.items.map((item) => `    <li>${esc(item)}</li>`).join('\n')}
  </ul>
  <p class="note">这一栏不是第五种计数，也与「跳过」不是一回事：它说明"本次运行根本没有覆盖这件事"。</p>
</section>`;
}

function unverifiedBlock(view: D03View): string {
  const rows = view.unverified.rows;
  const table =
    rows.length === 0
      ? `<p class="note">没有"跳过 · 未验证"的行。</p>`
      : `<table class="detail">
  <thead><tr><th>场景</th><th>检查项</th><th>等级</th><th>状态</th><th>依据</th></tr></thead>
  <tbody>
${rows
  .map((row) => {
    const status = statusDisplay(row.status, row.skipKind);
    return `    <tr><td class="mono">${esc(row.scenario)}</td><td class="mono">${esc(row.id)}</td><td class="mono">${esc(
      row.level,
    )}</td><td><span class="status-pill ${status.tone}">${status.glyph} ${esc(status.text)}</span></td><td>${esc(
      row.evidence,
    )}</td></tr>`;
  })
  .join('\n')}
  </tbody>
</table>`;
  return `<section class="panel unverified">
  <h3>未验证与未记录</h3>
  <ul class="list">
    <li>关键项未验证数：${scalar(view.unverified.criticalUnverified.value)}（来源 <code>${esc(
      view.unverified.criticalUnverified.source,
    )}</code>）</li>
    <li>关键项无记录数：${scalar(view.unverified.criticalUnrecorded.value)}（来源 <code>${esc(
      view.unverified.criticalUnrecorded.source,
    )}</code>）</li>
    <li>关键项不适用数：${scalar(view.unverified.notApplicable.value)} —— 不适用 ≠ 已验证</li>
    ${
      view.unverified.unrecordedIds.length === 0
        ? '<li>无记录的声明检查项：无</li>'
        : `<li>无记录的声明检查项：${esc(view.unverified.unrecordedIds.join('、'))}</li>`
    }
  </ul>
  ${table}
</section>`;
}

/**
 * §2 of the segment order: the panel a reader who reads nothing else should still get.
 * 能用 / 不能用 / 没测出来 is decided in the view model; this only lays it out, keeps the
 * operational and protocol causes visually apart, and never hides a warning or the part a
 * stopped run did not measure.
 */
function conclusionBlock(view: D03View): string {
  if (view.error !== null) return '';
  const c = view.conclusion;
  const group = (tone: 'operational' | 'protocol', title: string, items: string[]): string =>
    items.length === 0
      ? ''
      : `  <div class="conclusion-group ${tone}">
    <h4>${esc(title)}</h4>
    <ul>
${items.map((item) => `      <li>${esc(item)}</li>`).join('\n')}
    </ul>
  </div>`;
  const warning = c.warning === null ? '' : `  <p class="warning-line">⚠ ${esc(c.warning)}</p>\n`;
  const notMeasured =
    c.notMeasured.length === 0
      ? ''
      : `  <details class="not-measured">
    <summary>没测到的部分（${c.notMeasured.length} 项）</summary>
    <ul>
${c.notMeasured.map((item) => `      <li>${esc(item)}</li>`).join('\n')}
    </ul>
  </details>
`;
  // Four tones for the one judgement a reader takes away. This is layout, not judgement:
  // `kind` is decided in the view model, and the tone only says how much of the page's colour
  // budget the class deserves — green (usable), orange (usable with a caveat, or unusable for
  // a reason on the endpoint/account side), red (the dialect itself is incompatible), grey
  // (nothing was measured). The words carry the same distinction, so the tone is never alone.
  /*
   * The tone is the second channel of the same distinction, never the only one: operational →
   * orange (the account or the endpoint), protocol → red (the dialect itself), unfinished → grey
   * (nothing was measured), usable → green, or orange when a caveat sits on top. The class on the
   * section says the same thing in the DOM, so a scan that only reads class names still counts
   * four stories, not three.
   */
  const tone =
    c.kind === 'operational'
      ? 'tone-warn'
      : c.kind === 'not-measured'
        ? 'tone-skip'
        : c.kind === 'unusable'
          ? c.protocol.length === 0
            ? 'tone-warn'
            : 'tone-fail'
          : c.warning !== null || c.operational.length > 0
            ? 'tone-warn'
            : 'tone-pass';
  const toneWord: Record<typeof tone, string> = {
    'tone-pass': '能用',
    'tone-warn':
      c.kind === 'operational'
        ? '未通过：卡在端点或账号侧'
        : c.kind === 'usable'
          ? '能用，但有保留'
          : '不能用：原因在端点或账号侧',
    'tone-fail': '不能用：协议层不兼容',
    // R12-3: 「没测完」 and 「没测出来」 are told apart by the same words the headline uses, so
    // class, tone word and headline never disagree about which of the two this page is.
    'tone-skip': c.headline.startsWith('没测完') ? '没测完' : '没测出来',
  };
  return `<section class="panel conclusion ${c.kind} ${tone}">
  <span class="conclusion-tone">${esc(toneWord[tone])}</span>
  <h2 class="conclusion-headline">${esc(c.headline)}</h2>
  <p class="note">${esc(c.why)}</p>
  <p class="note">${esc(c.next)}</p>
${warning}${group('operational', '运营性问题（端点和账号的状态，不是协议不兼容）', c.operational)}${group(
    'protocol',
    '协议层不兼容',
    c.protocol,
  )}${notMeasured}</section>`;
}

/**
 * The folded technical half. Everything the operator does not need to read first — page codes,
 * report field paths, ladder codes, the four status tokens, check ids — lives here, so the
 * screen above it speaks plain Chinese.
 */
function technicalFold(view: D03View): string {
  return `<details class="panel technical">
  <summary>技术详情 · 报告字段原样</summary>
  <p class="note">这一段是给复查用的：界面上的结论来自这里列出的字段，本页不重算、不改写。页面代号（验收记录里用这些名字）：D03 结果页 · D01 首次流程 · D02 执行 · R01 工作区 · R06 导出。</p>
${verdictTitle(view)}
${fieldLinesBlock(view)}
${sourcesBlock(view)}
${ceilingsBlock(view)}
${countsBlock(view)}
${unverifiedBlock(view)}
${scenariosBlock(view)}
${fixesIndexBlock(view)}
${countersBlock(view)}
</details>`;
}

/**
 * §3: the configuration a usable run can hand over, and the honest answer when it cannot.
 *
 * Three cases, in this order: an offline demo has no endpoint to write into a config file, an
 * unusable or unmeasured run has nothing to hand over (its repair path is the failure list), and
 * a usable run gets the snippet. The recommendation placeholder is deliberate: this round has no
 * recommendation system, and saying so once is better than an empty panel.
 */
function codexConfigBlock(
  view: D03View,
  snippet: CodexConfigSnippet | null,
  reason: 'unparsable' | 'redacted' | null = null,
): string {
  if (view.mock) {
    return `<section class="panel config-handover demo">
  <h3>Codex 配置</h3>
  <p class="note">这次是离线演示（DEMO）：端点是一个本地桩，没有可以写进 Codex 配置的真实地址。</p>
</section>`;
  }
  if (view.conclusion.kind !== 'usable') {
    return `<section class="panel config-handover blocked">
  <h3>Codex 配置</h3>
  <p class="note">这次运行没有到「能用」，所以没有配置可以交给 Codex：先按上面的失败项把端点修好，再跑一次。</p>
  <p class="note">换站推荐：本版不提供（推荐系统不在本段范围内）。</p>
</section>`;
  }
  if (snippet === null) {
    const why =
      reason === 'redacted'
        ? '这次运行是从磁盘读出来的记录，记录里的地址已经按脱敏规则改写，所以没有生成配置：用原来的地址重跑一次就能拿到。'
        : '这次运行的地址无法解析成 base_url，所以没有生成配置；确认地址后重跑一次即可。';
    return `<section class="panel config-handover blocked">
  <h3>Codex 配置</h3>
  <p class="note">${why}</p>
  <p class="note">换站推荐：本版不提供（推荐系统不在本段范围内）。</p>
</section>`;
  }
  return `<section class="panel config-handover">
  <h3>Codex 配置</h3>
  <p class="note">把下面这段粘进 Codex 的配置文件。片段里没有 Key 本身，只有一个环境变量名。</p>
  <div class="snippet">
    <pre id="codex-config">${esc(snippet.toml)}</pre>
    <button type="button" class="copy" onclick="navigator.clipboard.writeText(document.getElementById('codex-config').textContent)">复制配置</button>
  </div>
  <ol class="placement">
${snippet.placement.map((step) => `    <li>${esc(step)}</li>`).join('\n')}
  </ol>
  <p class="note assumption">${esc(snippet.assumption)}</p>
</section>`;
}

/**
 * R10 (frozen round): the report's own sentence names the scenario step, and a step id is an
 * internal identifier — it belongs in the fold, not in the sentence a reader acts on. The quote is
 * not rewritten: only the `scenario-x/step` token is spoken as 「该场景步骤」, and the untouched
 * sentence is repeated in the evidence fold as 报告原文.
 */
const maskStepIds = (text: string): string =>
  text.replace(/\bscenario-[A-Za-z0-9-]+\/[A-Za-z0-9-]+\b/g, '该场景步骤');

function failureBlock(failure: D03Failure, ordinal: number): string {
  const status = statusDisplay(failure.status);
  const unknown = (value: string, prefix: string): boolean => value.startsWith(prefix);
  const part = (label: string, value: string, unknownFlag: boolean): string =>
    `      <div class="part${unknownFlag ? ' unknown' : ''}"><span class="k">${esc(label)}</span>${esc(value)}</div>`;
  // §2.2: three parts a reader can act on, with the technical detail folded behind 查看证据.
  // The polish work-order moved the scenario / assertion identifiers into that fold as well:
  // the card itself speaks plain Chinese (the quoted sentence speaks 「该场景步骤」) and the fold
  // repeats the report's own untrimmed wording, which is what a reviewer quotes back.
  const happened = `预期 ${maskStepIds(failure.expected)}；实际 ${maskStepIds(failure.actual)}`;
  const happenedUnknown = unknown(failure.expected, MISSING_TEXT) && unknown(failure.actual, MISSING_TEXT);
  /*
   * R10-2: a row that failed on a status the account or the gateway owns gets the account-side
   * step in 「下一步做什么」. The report's remediation for such a row is routing advice («the
   * /v1/responses route is not mounted…»), which is the wrong instruction for a 402 — refilling a
   * balance, not editing a base path, is the way forward. The report's own wording is not thrown
   * away: it stays in the evidence fold as 处置条目, next to the scenario and the assertion id.
   */
  const operationalReasonText = operationalReason(failure.httpStatus);
  const operationalNextText = operationalReasonText === null ? null : operationalNext(failure.httpStatus);
  const cause =
    operationalReasonText === null
      ? maskStepIds(failure.cause)
      : `端点回答 ${failure.httpStatus}：${operationalReasonText}，不是协议不兼容。`;
  const remediation =
    operationalReasonText === null
      ? maskStepIds(failure.remediation)
      : operationalNextText ?? '先确认端点与账号的状态（余额、额度、限流），再重跑一次；地址不用改。';
  return `  <article class="failure ${status.tone}">
    <div class="head">
      <span class="status-pill ${status.tone}">${status.glyph} ${esc(status.text)}</span>
      <strong>第 ${ordinal} 项</strong>
    </div>
    <div class="parts">
${part('发生了什么', happened, happenedUnknown)}
${part('为什么', cause, unknown(cause, '原因未确定'))}
${part('下一步做什么', remediation, unknown(remediation, '复现建议未提供'))}
    </div>
    <details class="evidence">
      <summary>查看证据</summary>
      <div class="part"><span class="k">场景</span>${esc(failure.scenario)}</div>
      <div class="part"><span class="k">检查项</span>${esc(failure.id)}</div>
      <div class="part"><span class="k">等级</span>${esc(failure.level)}</div>
      <div class="part"><span class="k">处置条目</span>${esc(failure.impact)}</div>
      <div class="part"><span class="k">报告原文</span>预期 ${esc(failure.expected)}；实际 ${esc(failure.actual)}</div>
      <div class="part"><span class="k">原因原文</span>${esc(failure.cause)}</div>
      <div class="part"><span class="k">处置原文</span>${esc(failure.remediation)}</div>
    </details>
  </article>`;
}

function failuresBlock(view: D03View): string {
  if (view.failures.length === 0) {
    return `<section class="panel">
  <h3>失败与注意事项</h3>
  <p class="note">本次没有任何「失败」或「注意」行。</p>
</section>`;
  }
  return `<section class="panel">
  <h3>失败与注意事项（${view.failures.length} 条）</h3>
${view.failures.map((failure, index) => failureBlock(failure, index + 1)).join('\n')}
  <p class="note">"原因未确定 / 影响未提供 / 复现建议未提供"表示报告里没有可以核对的依据，本页不把推测写成事实。</p>
</section>`;
}

function scenariosBlock(view: D03View): string {
  if (view.scenarios.length === 0) {
    return `<section class="panel">
  <h3>逐场景明细</h3>
  <p class="note">报告里没有断言行，因此没有可展开的场景。</p>
</section>`;
  }
  return `<section class="panel">
  <h3>逐场景明细（${view.scenarios.length} 个场景）</h3>
${view.scenarios
  .map(
    (scenario) => `  <details class="scenario">
    <summary>场景 ${esc(scenario.id)} · ${esc(scenario.title)}（${scenario.rows.length} 行）</summary>
    <table class="detail">
      <thead><tr><th>检查项</th><th>名称</th><th>等级</th><th>状态</th><th>HTTP</th><th>预期</th><th>实际</th><th>依据</th></tr></thead>
      <tbody>
${scenario.rows
  .map((row) => {
    const status = statusDisplay(row.status, row.skipKind);
    return `        <tr${row.duplicateId ? ' class="dup"' : ''}><td class="mono">${esc(row.id)}</td><td>${esc(
      row.name,
    )}</td><td class="mono">${esc(row.level)}</td><td><span class="status-pill ${status.tone}">${status.glyph} ${esc(
      status.text,
    )}</span></td><td class="mono">${esc(row.httpStatus)}</td><td>${esc(row.expected)}</td><td>${esc(
      row.actual,
    )}</td><td>${esc(row.evidence)}</td></tr>`;
  })
  .join('\n')}
      </tbody>
    </table>
  </details>`,
  )
  .join('\n')}
  <p class="note">底纹行表示同一检查项在同一份报告里出现了多行：本页逐行呈现，不合并、不吞掉任何一行。</p>
</section>`;
}

function fixesBlock(view: D03View): string {
  // The card answers two questions — what is wrong, what to do — and nothing else. The fix id,
  // its confidence token and the assertion ids it was triggered by are record vocabulary: they
  // read as noise on the page a person opens first and they are all quoted in fixesIndexBlock
  // inside the technical fold.
  if (view.fixes.length === 0) {
    return `<section class="panel">
  <h3>处置条目</h3>
  <p class="note">报告没有给出处置条目，因此失败行的"影响 / 复现建议"显示为未提供。</p>
</section>`;
  }
  return `<section class="panel">
  <h3>处置条目（${view.fixes.length} 条）</h3>
${view.fixes
  .map(
    (fix) => `  <article class="failure">
    <div class="parts">
      <div class="part"><span class="k">这是什么</span>${esc(fix.title)}</div>
      <div class="part"><span class="k">建议动作</span>${esc(fix.action)}</div>
    </div>
  </article>`,
  )
  .join('\n')}
</section>`;
}

/** The处置条目's record vocabulary, verbatim, in the fold. */
function fixesIndexBlock(view: D03View): string {
  if (view.fixes.length === 0) return '';
  return `<section>
  <h3>处置条目对照（原样）</h3>
  <table class="detail">
    <thead><tr><th>处置条目</th><th>置信度</th><th>触发检查项</th></tr></thead>
    <tbody>
${view.fixes
  .map(
    (fix) =>
      `      <tr><td class="mono">${esc(fix.id)}</td><td class="mono">${esc(
        fix.confidence,
      )}</td><td class="mono">${esc(fix.triggeredBy.join('、') || MISSING_TEXT)}</td></tr>`,
  )
  .join('\n')}
    </tbody>
  </table>
</section>`;
}

function countersBlock(view: D03View): string {
  // R10: the count cells used to print the report field name under every number (`counters.requests`
  // under 实际请求). The numbers are what a reader wants; the field names are in the fold's
  // 报告标识字段 list and in the field map under docs/.
  return `<section class="panel">
  <h3>请求计数</h3>
  <div class="counts">
    ${countCell('实际请求', view.counters.requests.value, 'skip', '运行时真的发出去了几条')}
    ${countCell('上限', view.counters.maxRequests.value, 'skip', '本次允许的最大条数')}
    ${countCell('超时', view.counters.timeouts.value, 'skip', '等不到响应的次数')}
    ${countCell('跳过场景', view.counters.skippedScenarios.value, 'skip', '没有覆盖到的场景数')}
  </div>
</section>`;
}

function warningsBlock(view: D03View): string {
  if (view.warnings.length === 0) return '';
  return `<section class="panel">
  <h3>阅读这份报告时要注意的事（${view.warnings.length} 条）</h3>
  <ul class="warning-list">
${view.warnings.map((warning) => `    <li>${esc(warning)}</li>`).join('\n')}
  </ul>
</section>`;
}

/**
 * Render the whole page body. `manifest` carries the sample's provenance (path and
 * SHA-256 recorded by the build script) so the footer can name the exact bytes.
 */
export function renderD03Page(
  view: D03View,
  manifest?: {
    samples?: Record<string, { path: string; sha256: string }>;
    active?: string;
    /** §3: the config a caller with live run data can hand over; absent means none was built. */
    codexConfig?: CodexConfigSnippet | null;
    /**
     * P0-8: why there is no snippet when the verdict is usable — `redacted` means the address in a
     * record read back from disk is masked, which is a different sentence from an unparsable one.
     */
    codexConfigReason?: 'unparsable' | 'redacted' | null;
  },
): string {
  const entry = manifest?.samples?.[manifest.active ?? ''] ?? null;
  /*
   * §三.1 (second visual-gate round): the sample file path and its SHA-256 are build facts, not
   * part of what the reader has to judge — the footer that printed them in the main area put a
   * `gui/d03/samples/...` key on screen, which the frozen word list forbids there. They now sit
   * behind the same fold as every other detail, still one click away and still unedited.
   */
  const provenance =
    entry === null
      ? `<details class="panel advanced fold-inline">
  <summary>技术详情：这个样本的来源</summary>
  <p class="note">样本来源：见构建清单（未随此页给出）。</p>
</details>`
      : `<details class="panel advanced fold-inline">
  <summary>技术详情：这个样本的来源与校验值</summary>
  <p class="note">样本来源（构建时记录）与 SHA-256：构建信息，留在技术详情里，不占主区。</p>
  <p class="note"><code>${esc(entry.path)}</code><br>SHA-256：<code>${esc(entry.sha256)}</code></p>
</details>`;
  return `${headerBlock(view, manifest?.samples !== undefined)}
${bannerFor(view)}
${conclusionBlock(view)}
${codexConfigBlock(view, manifest?.codexConfig ?? null, manifest?.codexConfigReason ?? null)}
${questionsBlock(view)}
${failuresBlock(view)}
${fixesBlock(view)}
${notTestedBlock(view)}
${warningsBlock(view)}
${technicalFold(view)}
<footer class="footer">
  <p>本页只呈现报告里已有的字段：不重算判定、不推断原因、不把缺失值写成 0 或默认值。字段与来源对照见 <code>docs/gui-d03-field-map.md</code>。</p>
  <p>端点为报告原文（已在报告生成阶段脱敏）；本页不解析 DNS，也不改写报告内容。</p>
  ${provenance}
</footer>`;
}
