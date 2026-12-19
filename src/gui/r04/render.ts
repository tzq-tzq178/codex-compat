/**
 * The R04 renderer: the editor surface as one page.
 *
 * Wording rule that carries through: a step without evidence, a frame nobody references, a
 * rebinding that failed, and a verification result that a product change invalidated each get
 * their own sentence. Nothing is rounded up into a tick.
 */
import { esc, MISSING_TEXT } from '../shared/view-helpers.js';
import type { R04Step, R04View } from '../r04-view.js';
import { isUnusualEvidenceKind } from '../r04-view.js';

export interface R04RenderOptions {
  css: string;
  homeHref: string;
  /** Action target for the form buttons; the page posts to the execution side when live. */
  actionHref?: string;
  live?: boolean;
  /** Sample documents the page offers when it is served rather than read as a file. */
  samples?: Array<{ key: string; label: string; selected: boolean }>;
}

function evidenceBlock(step: R04Step): string {
  // A step whose evidence key is missing counts as "no evidence": a reader must never meet a
  // blank area where the evidence line belongs.
  if (step.evidence === null || step.evidence === undefined) {
    return '<p class="evidence missing">该步没有证据：不指向任何画面，也不代替性地指向相近画面。</p>';
  }
  const legacy = step.evidence.legacyFields.length === 0 ? '' : `<p class="evidence legacy">文件里还有当前 schema 未定义的证据字段（原样保留，未被改写）：${esc(step.evidence.legacyFields.join('、'))}</p>`;
  const unusual = isUnusualEvidenceKind(step.evidence.kind) ? `<p class="evidence legacy">证据类型 <code>${esc(step.evidence.kind)}</code> 不在当前 schema 的生成类型（${'keyframe'}）里：按文件原样展示。</p>` : '';
  return `<div class="evidence">
    <p class="evidence-main">帧 ${step.evidence.frameIndex ?? MISSING_TEXT} · 帧 id ${esc(step.evidence.frameId ?? MISSING_TEXT)} · 时间 ${step.evidence.timestampSeconds === null ? MISSING_TEXT : `${step.evidence.timestampSeconds}s`} · 来源 ${esc(step.evidence.source ?? MISSING_TEXT)}</p>
${legacy}${unusual}  </div>`;
}

function verificationBlock(step: R04Step): string {
  const reasons = step.verification.reasons.length === 0 ? '' : `<ul class="list">${step.verification.reasons.map((reason) => `<li>${esc(reason)}</li>`).join('')}</ul>`;
  const invalidated = step.verification.invalidated ? '<span class="state-pill warn">原核验结果已失效</span>' : '';
  return `<div class="verification"><p class="verification-line">核验：<span class="state-pill ${esc(step.verification.status)}">${esc(step.verification.status)}</span>${invalidated}${step.manualEdit ? '<span class="state-pill other">含人工编辑</span>' : ''}</p>${reasons}</div>`;
}

/**
 * A3: each card carries both entries — the edit form and the rebind form — and both print the
 * record they act on (position, title, current frame) so a reader can see which record and
 * which frame they are about. Neither entry can silently point somewhere else: an empty
 * rebind means "no evidence", not "the nearest frame".
 */
function stepCard(step: R04Step, location: { matched: number[]; message: string } | null, target: string): string {
  const shared = location !== null && location.matched.length > 1 ? `<p class="loc-shared">同一画面被 ${location.matched.length} 步引用（第 ${location.matched.join('、')} 步）：一帧多步不做自动归属。</p>` : '';
  const frameValue = step.evidence?.frameIndex ?? '';
  const frameIdValue = step.evidence?.frameId ?? '';
  return `    <article class="step-card" id="step-${step.position}" data-position="${step.position}">
      <header class="step-head">
        <span class="step-no">第 ${step.position} 步</span>
        <h4>${esc(step.title === '' ? '（无标题）' : step.title)}</h4>
        ${step.evidence === null ? '<span class="state-pill unknown">无证据</span>' : ''}
      </header>
      <p class="step-detail">${esc(step.detail === '' ? MISSING_TEXT : step.detail)}</p>
${evidenceBlock(step)}
      <p class="loc-line">${esc(location === null ? '未提供定位信息' : location.message)}</p>
${shared}${verificationBlock(step)}
      <div class="step-edit">
        <form class="inline-form" method="post" action="${esc(target)}">
          <input type="hidden" name="op" value="edit">
          <input type="hidden" name="at" value="${step.position}">
          <label for="title-${step.position}">编辑第 ${step.position} 步</label>
          <input id="title-${step.position}" name="title" value="${esc(step.title)}" maxlength="200" placeholder="标题">
          <input name="detail" value="${esc(step.detail)}" maxlength="1000" placeholder="说明">
          <button type="submit">应用文字修改</button>
        </form>
        <form class="inline-form" method="post" action="${esc(target)}">
          <input type="hidden" name="op" value="rebind">
          <input type="hidden" name="at" value="${step.position}">
          <label for="frame-${step.position}">重绑定第 ${step.position} 步证据</label>
          <input id="frame-${step.position}" name="frame" type="number" min="1" value="${frameValue}" placeholder="画面号">
          <input name="frame_id" value="${esc(frameIdValue)}" placeholder="帧 id（可空）">
          <button type="submit">应用重绑定</button>
          <span class="hint">画面号与帧 id 都留空＝解绑（该步显示"无证据"，不会改指相近画面）。</span>
        </form>
      </div>
    </article>`;
}

/**
 * A3's other direction: 画面 → 步骤. Each frame lists the steps that cite it, so a reviewer can
 * start from a frame and land on the records; the step cards carry the reverse line. Frames
 * nobody cites are absent on purpose — this table does not invent an owner for them.
 */
function frameIndexBlock(view: R04View): string {
  const byFrame = new Map<number, number[]>();
  for (const step of view.steps) {
    const frameIndex = step.evidence?.frameIndex ?? null;
    if (frameIndex === null) continue;
    byFrame.set(frameIndex, [...(byFrame.get(frameIndex) ?? []), step.position]);
  }
  const heading = '画面索引（画面 ↔ 步骤）';
  if (byFrame.size === 0) {
    return `  <section class="panel">
    <h3>${heading}</h3>
    <p class="note">这份文档里的步骤都没有引用画面：没有可定位的画面，也不推测归属。</p>
  </section>`;
  }
  const rows = [...byFrame.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(
      ([frameIndex, positions]) =>
        `      <tr><td>画面 ${frameIndex}</td><td>${positions.map((position) => `<a class="link" href="#step-${position}">第 ${position} 步</a>`).join('、')}</td><td>${positions.length > 1 ? '一帧多步：需要人工确认，不做自动归属' : '唯一引用'}</td></tr>`,
    )
    .join('\n');
  return `  <section class="panel">
    <h3>${heading}</h3>
    <table class="dim-table">
      <thead><tr><th>画面</th><th>引用它的步骤</th><th>说明</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>
    <p class="note">点步骤号跳到该步卡片；卡片里的「定位」一行给出反向结果（第 N 步 → 画面 M）。没有画面引用的步骤不在此表出现。</p>
  </section>`;
}

function controls(view: R04View, options: R04RenderOptions): string {
  if (options.live !== true) {
    return `  <section class="panel controls">
    <p class="note">本页以文件方式打开，只展示；编辑动作由本地执行侧提供（\`npm run gui\` 后访问 \`/r04\`）。</p>
  </section>`;
  }
  const target = options.actionHref ?? '/api/r04/op';
  const samplePicker =
    options.samples === undefined || options.samples.length === 0
      ? ''
      : `<form class="inline-form" method="get" action="/r04">
      <label for="sample">样本文档</label>
      <select id="sample" name="sample">${options.samples.map((sample) => `<option value="${esc(sample.key)}"${sample.selected ? ' selected' : ''}>${esc(sample.label)}</option>`).join('')}</select>
      <button type="submit">载入</button>
    </form>`;
  return `  <section class="panel controls">
${samplePicker}
    <form class="inline-form" method="post" action="${esc(target)}">
      <input type="hidden" name="op" value="add">
      <label for="add-at">新增步骤</label>
      <input id="add-at" name="at" type="number" min="1" max="${view.bounds.max}" placeholder="插入位置（留空＝追加）">
      <input name="title" maxlength="200" placeholder="标题">
      <input name="detail" maxlength="1000" placeholder="说明">
      <input name="frame" type="number" min="1" placeholder="画面号（留空＝无证据）">
      <button type="submit">新增</button>
    </form>
    <form class="inline-form" method="post" action="${esc(target)}">
      <input type="hidden" name="op" value="move-up">
      <label for="move-from">排序</label>
      <input id="move-from" name="from" type="number" min="1" max="${view.bounds.max}" required>
      <input name="to" type="number" min="1" max="${view.bounds.max}" required>
      <button type="submit">移动</button>
    </form>
    <form class="inline-form" method="post" action="${esc(target)}">
      <input type="hidden" name="op" value="delete">
      <label for="delete-at">删除</label>
      <input id="delete-at" name="at" type="number" min="1" max="${view.bounds.max}" required>
      <button type="submit">删除该步</button>
    </form>
    <form class="inline-form" method="post" action="${esc(target)}">
      <input type="hidden" name="op" value="undo">
      <button type="submit"${view.undo.available ? '' : ' disabled'}>撤销${view.undo.label === null ? '' : `（${esc(view.undo.label)}）`}</button>
    </form>
    <form class="inline-form" method="post" action="${esc(target)}">
      <input type="hidden" name="op" value="redo">
      <button type="submit"${view.redo.available ? '' : ' disabled'}>重做${view.redo.label === null ? '' : `（${esc(view.redo.label)}）`}</button>
    </form>
  </section>`;
}

export function renderR04Page(view: R04View, options: R04RenderOptions): string {
  const summary = summaryOfView(view);
  const refusal = view.refusal === null ? '' : `<p class="banner error">上次操作被拒绝：${esc(view.refusal)}（文档内容未改变）</p>`;
  const counts = `总步数 ${view.counts.total} · 待核验 ${view.counts.pending} · 已核验 ${view.counts.verified} · 未通过 ${view.counts.failed} · 其他状态 ${view.counts.other} · 本次被产物变更失效 ${view.invalidated} · 无证据 ${view.unevidenced}`;
  const shared = view.sharedFrames.length === 0 ? '<p class="note">没有一帧被多步引用。</p>' : `<p class="banner warn">以下画面被多步引用：${view.sharedFrames.map((frame) => `画面 ${frame}`).join('、')}。本页不做自动归属，请人工确认。</p>`;
  const legacy = view.legacyEvidence.length === 0 ? '<p class="note">没有携带旧字段的证据。</p>' : `<p class="note">携带当前 schema 未定义字段的步骤：第 ${view.legacyEvidence.join('、')} 步（字段原样保留）。</p>`;
  const bounds = `${view.bounds.atMax ? '<p class="banner warn">已达上限 500 步：新增会被拒绝，超出有效范围不提交非法结果。</p>' : ''}${view.bounds.atMin ? '<p class="banner warn">当前只有 1 步：再删除会被拒绝，低于有效范围不提交非法结果。</p>' : ''}`;
  const body = view.empty
    ? '  <section class="panel"><p class="note">这份文档没有任何步骤：不显示占位步骤，也不推测内容。</p></section>'
    : view.steps.map((step) => stepCard(step, stepLocation(view, step.position), options.actionHref ?? '/api/r04/op')).join('\n');
  const filePanel = `  <section class="panel">
    <p class="source-line">文件自带的质量结果：${view.file.qualityScore ?? MISSING_TEXT} / ${esc(view.file.qualityGrade ?? MISSING_TEXT)} · 画面数 ${view.file.frames ?? MISSING_TEXT} · 模型调用 ${view.file.modelCalls ?? MISSING_TEXT} · 模拟调用 ${view.file.mockCalls ?? MISSING_TEXT}${view.file.mock ? ' <span class="state-pill warn">模拟运行（未调用模型）</span>' : ''}</p>
    <p class="note">${esc(view.fileNote)}</p>
${view.file.issues.length === 0 ? '    <p class="note">文件未带质量提示项。</p>' : `    <ul class="list">${view.file.issues.map((issue) => `<li>${esc(`[${issue.severity}] ${issue.code}${issue.step === null ? '' : `（第 ${issue.step} 步）`}：${issue.message}`)}</li>`).join('')}</ul>`}
${view.file.qualityDisclaimer === null ? '' : `    <p class="note">质量口径（文件原文）：${esc(view.file.qualityDisclaimer)}</p>`}
  </section>`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>文档编辑器 (R04) · codex-compat</title>
<style>${options.css}</style>
</head>
<body>
<div class="page">
  <header class="header">
    <h2>文档编辑器（R04）</h2>
    <p class="source-line">${esc(view.banner)}</p>
  </header>
${refusal}
  <section class="panel">
    <p class="source-line">${esc(counts)}</p>
    <p class="note">${esc(view.qualityNote)}</p>
${bounds}  </section>
${controls(view, options)}
${frameIndexBlock(view)}
  <section class="panel">
    <p class="source-line">画面使用：首帧 ${summary.first ?? MISSING_TEXT} · 末帧 ${summary.last ?? MISSING_TEXT} · 精修帧步骤 ${summary.refined.length === 0 ? '无' : `第 ${summary.refined.join('、')} 步`} · 生成帧步骤 ${summary.generated.length === 0 ? '无' : `第 ${summary.generated.join('、')} 步`}</p>
${shared}${legacy}  </section>
${filePanel}
${body}
  <section class="panel">
    <p class="source-line">冻结处置为延后的操作（本页不提供入口）</p>
    <ul class="list">${view.deferred.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
    <p class="note">${esc(view.boundaryNote)}</p>
  </section>
  <div class="action-bar">
    <a class="link" href="${esc(options.homeHref)}">回到新建检测（D01）</a>
    <span class="hint">撤销栈与重做栈只覆盖本页载入后的操作；重绑定证据会让质量结果失效并要求重新核验。</span>
  </div>
</div>
</body>
</html>
`;
}

function summaryOfView(view: R04View): { first: number | null; last: number | null; refined: number[]; generated: number[] } {
  const steps = view.steps;
  const withFrames = steps.filter((step) => (step.evidence?.frameIndex ?? null) !== null);
  const indexes = withFrames.map((step) => step.evidence?.frameIndex ?? 0);
  return {
    first: indexes.length === 0 ? null : Math.min(...indexes),
    last: indexes.length === 0 ? null : Math.max(...indexes),
    refined: steps.filter((step) => step.evidence !== null && step.evidence.source !== null && step.evidence.source !== 'scene').map((step) => step.position),
    generated: steps.filter((step) => step.evidence?.source === 'scene').map((step) => step.position),
  };
}

function stepLocation(view: R04View, position: number): { matched: number[]; message: string } {
  const step = view.steps.find((entry) => entry.position === position) ?? null;
  if (step === null || step.evidence === null || step.evidence.frameIndex === null) {
    return { matched: [], message: `第 ${position} 步没有证据可定位：本页不指向一帧相近的画面来代替它` };
  }
  const matched = view.steps.filter((entry) => (entry.evidence?.frameIndex ?? null) === step.evidence?.frameIndex).map((entry) => entry.position);
  return {
    matched,
    message:
      matched.length === 1
        ? `第 ${position} 步 → 画面 ${step.evidence.frameIndex}（帧 id ${step.evidence.frameId ?? '未提供'}，来源 ${step.evidence.source ?? '未提供'}）`
        : `第 ${position} 步 → 画面 ${step.evidence.frameIndex}（该画面同时被第 ${matched.join('、')} 步引用，需要人工确认先后）`,
  };
}
