/**
 * Self-contained HTML report.
 *
 * The whole point is that the file can be attached to an issue or opened from a
 * USB stick: one file, inline styles, no fonts, no scripts, no external links —
 * a single `file://` open renders it. No JavaScript is used at all, which also
 * means no injection surface from the endpoint's own error text, and every
 * dynamic string goes through `esc()` regardless.
 */

import type { AssertionResult, ReportEnvelope, Status } from '../types.js';
import { fixLayer } from '../fixes.js';
import { computeCoverage } from '../verdict.js';
import { MOCK_BANNER_DETAIL, MOCK_BANNER_HEADLINE, STATUS_WORD, VERDICT_WORD, assertionsFor, coverageFor } from './shared.js';
import { NO_VERDICT_LABEL, isRefused } from './refusal.js';

const DISCLAIMER =
  'codex-compat is an independent third-party diagnostic tool. It is not affiliated with, endorsed by, or an ' +
  'official product of OpenAI, and it makes no guarantee that any particular Codex feature will work against any ' +
  'particular endpoint. Judgements describe the model, endpoint and date recorded above only.';

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STATUS_CLASS: Record<Status, string> = {
  pass: 'ok',
  warn: 'warn',
  fail: 'bad',
  skip: 'skip',
};

const LEVEL_CLASS: Record<ReportEnvelope['verdict']['level'], string> = {
  'NOT-READY': 'bad',
  'RESPONSES-COMPATIBLE': 'ok',
  'CODEX-SMOKE-TESTED': 'good',
  'CODEX-READY': 'best',
};

function pill(status: Status): string {
  return `<span class="pill ${STATUS_CLASS[status]}">${STATUS_WORD[status]}</span>`;
}

function assertionRows(assertions: AssertionResult[]): string {
  if (assertions.length === 0) return '<tr><td colspan="5" class="muted">No assertions recorded.</td></tr>';
  return assertions
    .map(
      (assertion) => `
      <tr class="${assertion.status === 'fail' ? 'row-bad' : assertion.status === 'warn' ? 'row-warn' : ''}">
        <td class="mono">${esc(assertion.id)}</td>
        <td>${esc(assertion.level)}</td>
        <td>${pill(assertion.status)}</td>
        <td>${esc(assertion.expected)}</td>
        <td>${esc(assertion.actual)}${assertion.evidence.trim() !== '' && assertion.status !== 'pass' ? `<div class="evidence">${esc(assertion.evidence)}</div>` : ''}${assertion.responseBodySummary === undefined ? '' : `<div class="evidence body">${esc(assertion.responseBodySummary)}</div>`}</td>
      </tr>`,
    )
    .join('\n');
}

const STYLE = `
:root { color-scheme: light dark; }
body { font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif;
  margin: 0; padding: 32px 20px 64px; background: #f6f7f9; color: #16181d; }
main { max-width: 1080px; margin: 0 auto; }
h1 { font-size: 21px; margin: 0 0 4px; }
h2 { font-size: 16px; margin: 32px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #e2e5ea; }
h3 { font-size: 14px; margin: 20px 0 8px; }
.sub { color: #6b7280; font-size: 13px; }
.mock-banner { margin: 14px 0 0; padding: 11px 14px; border: 1px solid #f0c07a; border-left: 5px solid #b45309;
  border-radius: 8px; background: #fff8ec; color: #7a3d05; }
.mock-banner strong { letter-spacing: .4px; }
.verdict { display: flex; align-items: center; gap: 14px; padding: 18px 20px; border-radius: 10px; margin: 18px 0 6px;
  border: 1px solid #e2e5ea; background: #fff; }
.verdict .level { font-size: 22px; font-weight: 700; letter-spacing: .5px; }
.verdict .bad { color: #b42318; } .verdict .ok { color: #067647; }
.verdict .good { color: #0b6b3a; } .verdict .best { color: #084d2b; }
.reasons { margin: 6px 0 0; padding-left: 20px; }
.reasons li { margin: 3px 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px; margin: 14px 0 0; }
.card { background: #fff; border: 1px solid #e2e5ea; border-radius: 8px; padding: 10px 12px; }
.card .k { color: #6b7280; font-size: 12px; text-transform: uppercase; letter-spacing: .4px; }
.card .v { font-size: 14px; margin-top: 3px; word-break: break-all; }
table { border-collapse: collapse; width: 100%; background: #fff; border: 1px solid #e2e5ea; border-radius: 8px; overflow: hidden; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #eceef2; vertical-align: top; }
th { background: #fafbfc; font-size: 12px; text-transform: uppercase; letter-spacing: .4px; color: #4b5563; }
tr:last-child td { border-bottom: 0; }
tr.row-bad td { background: #fff5f5; } tr.row-warn td { background: #fffbf0; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
.evidence { margin-top: 5px; color: #6b7280; font-size: 12px; white-space: pre-wrap; }
.pill { display: inline-block; min-width: 46px; text-align: center; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 700; }
.pill.ok { background: #e6f4ea; color: #067647; } .pill.warn { background: #fff4e0; color: #97530a; }
.pill.bad { background: #fdecea; color: #b42318; } .pill.skip { background: #eceef2; color: #6b7280; }
.muted { color: #6b7280; }
.note { background: #fff; border: 1px solid #e2e5ea; border-left: 3px solid #d0d5dd; border-radius: 8px; padding: 10px 12px; margin: 10px 0; }
.fix { background: #fff; border: 1px solid #e2e5ea; border-radius: 8px; padding: 12px 14px; margin: 10px 0; }
.fix .id { font-family: ui-monospace, monospace; font-size: 12px; color: #6b7280; }
.fix .meta { color: #6b7280; font-size: 12px; margin-top: 6px; }
footer { margin-top: 40px; padding-top: 14px; border-top: 1px solid #e2e5ea; color: #6b7280; font-size: 12px; }
@media (prefers-color-scheme: dark) {
  body { background: #14161a; color: #e6e8eb; }
  h2 { border-color: #2a2e35; }
  .card, table, .note, .fix, .verdict { background: #1b1e24; border-color: #2a2e35; }
  th { background: #20242b; color: #9aa2ad; }
  th, td { border-color: #262a31; }
  tr.row-bad td { background: #2a1a1a; } tr.row-warn td { background: #2a2415; }
  .pill.ok { background: #12331f; color: #6ee7a7; } .pill.warn { background: #3a2c12; color: #f5c76a; }
  .pill.bad { background: #3a1c19; color: #f4978e; } .pill.skip { background: #23262c; color: #9aa2ad; }
  .muted, .sub, .evidence, .fix .meta, .fix .id, footer { color: #9aa2ad; }
}
`;

export function renderHtml(envelope: ReportEnvelope): string {
  const coverage = computeCoverage(envelope.scenarios, envelope.assertions);
  const reasons = envelope.verdict.reasons.map((reason) => `<li>${esc(reason)}</li>`).join('\n');

  const scenarioRows = envelope.scenarios
    .map((scenario) => {
      const sc = coverageFor(envelope, scenario);
      return `
      <tr>
        <td class="mono">${esc(scenario.id)}</td>
        <td>${esc(scenario.title)}</td>
        <td>${scenario.status === 'skipped' ? '<span class="pill skip">SKIPPED</span>' : `<span class="pill ${scenario.status === 'pass' ? 'ok' : 'bad'}">${scenario.status.toUpperCase()}</span>`}</td>
        <td class="mono">${sc.passed} / ${sc.warned} / ${sc.failed} / ${sc.skipped}</td>
        <td class="mono">${scenario.requests}</td>
      </tr>`;
    })
    .join('\n');

  const modes = envelope.scenarios
    .filter((scenario) => scenario.modes && scenario.modes.length > 0)
    .map((scenario) => {
      const rows = (scenario.modes ?? [])
        .map(
          (mode) =>
            `<tr><td class="mono">${esc(mode.id)}</td><td>${esc(mode.title)}</td>` +
            `<td>${pill(mode.status)}</td>` +
            `<td class="mono">${mode.assertionIds.map((id) => esc(id)).join(', ') || '—'}</td></tr>`,
        )
        .join('\n');
      return `<h3>Scenario ${esc(scenario.id)} continuation styles</h3><table><thead><tr><th>Mode</th><th>What it covers</th><th>Result</th><th>Assertions</th></tr></thead><tbody>${rows}</tbody></table>`;
    })
    .join('\n');

  const failureRows = envelope.verdict.criticalFailures
    .map((id) => {
      const assertion = envelope.assertions.find((entry) => entry.id === id && entry.status === 'fail');
      return `<li><span class="mono">${esc(id)}</span>${assertion ? ` — ${esc(assertion.actual)}` : ''}</li>`;
    })
    .join('\n');

  const warningRows = envelope.assertions
    .filter((assertion) => assertion.status === 'warn')
    .map((assertion) => `<li><span class="mono">${esc(assertion.id)}</span> (${esc(assertion.scenario)}) — ${esc(assertion.actual)}</li>`)
    .join('\n');

  const fixBlocks = envelope.fixes
    .map(
      (fix) => `
      <div class="fix">
        <div class="id">${esc(fix.id)} · ${esc(fix.title)}</div>
        <div>${esc(fix.action)}</div>
        <div class="meta">layer: ${esc(fixLayer(fix))} · confidence: ${esc(fix.confidence)} · applies to: ${esc(fix.appliesTo.join(', ') || 'unknown')} · triggered by: ${esc(fix.triggeredBy.join(', ') || '—')}</div>
      </div>`,
    )
    .join('\n');

  const assertionSections = envelope.scenarios
    .map(
      (scenario) => `
      <h3>${esc(scenario.id)} — ${esc(scenario.title)} ${scenario.status === 'skipped' ? '<span class="pill skip">SKIPPED</span>' : ''}</h3>
      ${scenario.skippedReason ? `<div class="note">Skipped: ${esc(scenario.skippedReason)}</div>` : ''}
      <table>
        <thead><tr><th>ID</th><th>Level</th><th>Status</th><th>Expected</th><th>Actual</th></tr></thead>
        <tbody>${assertionRows(assertionsFor(envelope, scenario))}</tbody>
      </table>`,
    )
    .join('\n');

  const endpointNotes = envelope.endpoint.notes.length
    ? `<div class="note">${envelope.endpoint.notes.map((note) => esc(note)).join('<br>')}</div>`
    : '';

  const baseline = envelope.baseline;
  const baselineBlock = baseline
    ? `<div class="baseline"><strong>Compared to the baseline: ${esc(baseline.direction)}</strong> — ${esc(baseline.summary)}${
        baseline.changed.length === 0
          ? ''
          : `<ul>${baseline.changed
              .map((change) => `<li><span class="mono">${esc(change.id)}</span> ${esc(change.from)} → ${esc(change.to)} (${esc(change.kind)})</li>`)
              .join('')}</ul>`
      }</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>codex-compat report — ${isRefused(envelope.verdict) ? 'no verdict' : esc(VERDICT_WORD[envelope.verdict.level])}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
  <h1>codex-compat report</h1>
  <div class="sub">Third-party tool · not affiliated with OpenAI · ${esc(envelope.generatedAt)}</div>
  ${envelope.mode === 'mock' ? `<div class="mock-banner"><strong>${esc(MOCK_BANNER_HEADLINE)}</strong> — ${esc(MOCK_BANNER_DETAIL)}</div>` : ''}

  <div class="verdict">
    <div class="level${isRefused(envelope.verdict) ? '' : ` ${LEVEL_CLASS[envelope.verdict.level]}`}">${isRefused(envelope.verdict) ? esc(NO_VERDICT_LABEL) : esc(VERDICT_WORD[envelope.verdict.level])}</div>
    <ul class="reasons">${reasons}</ul>
  </div>
  ${!isRefused(envelope.verdict) && envelope.verdict.incomplete ? `<div class="note"><strong>PARTIAL</strong> — ${esc(envelope.verdict.completenessNote)}</div>` : ''}
  <div class="note">Protocol: <span class="mono">${esc(envelope.verdict.protocolCeiling === 'NOT-READY' ? 'not established' : VERDICT_WORD[envelope.verdict.protocolCeiling])}</span> · CLI: <span class="mono">${esc(envelope.verdict.cliVerified ? VERDICT_WORD[envelope.verdict.cliLevel ?? 'CODEX-SMOKE-TESTED'] : 'not verified')}</span> · Evidence: <span class="mono">${esc(envelope.verdict.source)}</span> · Scope: <span class="mono">${esc(envelope.verdict.scope)}</span>${envelope.verdict.criticalUnverified > 0 ? ` · <span class="mono">${envelope.verdict.criticalUnverified}</span> critical check(s) not graded` : ''}${envelope.verdict.criticalNotApplicable > 0 ? ` · <span class="mono">${envelope.verdict.criticalNotApplicable}</span> critical check(s) not applicable here (unverified)` : ''}${envelope.verdict.criticalUnrecorded > 0 ? ` · <span class="mono">${envelope.verdict.criticalUnrecorded}</span> critical check(s) left no record at all` : ''}${envelope.verdict.failureLayer === 'connection' ? ' · <span class="mono">connection</span> failure layer — nothing in this run reached HTTP, so this is a reachability result' : ''}</div>
  <table>
    <thead><tr><th>Capability</th><th>Status</th><th>Scenarios</th><th>What it means</th></tr></thead>
    <tbody>${envelope.verdict.tiers
      .map(
        (tier) =>
          `<tr><td>${esc(tier.name)}</td><td class="mono">${esc(tier.status)}</td><td class="mono">${esc(tier.scenarios.join(', '))}</td><td>${esc(tier.note === '' ? '—' : tier.note)}</td></tr>`,
      )
      .join('')}</tbody>
  </table>
  ${!isRefused(envelope.verdict) && envelope.verdict.protocolCeiling !== envelope.verdict.level ? `<div class="note">Protocol-only evidence can justify at most <span class="mono">${esc(VERDICT_WORD[envelope.verdict.protocolCeiling])}</span>; the reported level is <span class="mono">${esc(VERDICT_WORD[envelope.verdict.level])}</span>.</div>` : ''}
  ${!isRefused(envelope.verdict) && envelope.verdict.evidenceCeiling !== envelope.verdict.level ? `<div class="note">The evidence in this run can justify at most <span class="mono">${esc(VERDICT_WORD[envelope.verdict.evidenceCeiling])}</span>; the reported level is <span class="mono">${esc(VERDICT_WORD[envelope.verdict.level])}</span>.</div>` : ''}
  ${endpointNotes}
  ${baselineBlock}

  <div class="grid">
    <div class="card"><div class="k">Tool</div><div class="v mono">codex-compat ${esc(envelope.tool.version)}</div></div>
    <div class="card"><div class="k">Model</div><div class="v mono">${esc(envelope.model)}</div></div>
    <div class="card"><div class="k">Endpoint</div><div class="v mono">${esc(envelope.endpoint.display)}</div></div>
    <div class="card"><div class="k">Endpoint type</div><div class="v">${esc(envelope.scope.endpointType)}</div></div>
    <div class="card"><div class="k">Mode</div><div class="v">${esc(envelope.mode)}${envelope.mode === 'mock' ? ' (bundled fake endpoint)' : ''}</div></div>
    <div class="card"><div class="k">Requests</div><div class="v mono">${envelope.counters.requests} / ${envelope.counters.maxRequests}</div></div>
    <div class="card"><div class="k">Real Codex CLI tested</div><div class="v">${envelope.verdict.realCliTested ? 'yes' : 'no'}</div></div>
    <div class="card"><div class="k">Assertions</div><div class="v mono">${coverage.passed} pass · ${coverage.warned} warn · ${coverage.failed} fail · ${coverage.skipped} skip</div></div>
  </div>

  <h2>Scenario summary</h2>
  <table>
    <thead><tr><th>#</th><th>Scenario</th><th>Result</th><th>pass / warn / fail / skip</th><th>Requests</th></tr></thead>
    <tbody>${scenarioRows}</tbody>
  </table>

  ${modes}

  ${envelope.verdict.criticalFailures.length > 0 ? `<h2>Critical failures</h2><ul>${failureRows}</ul>` : ''}
  ${warningRows ? `<h2>Warnings</h2><ul>${warningRows}</ul>` : ''}

  <h2>${isRefused(envelope.verdict) ? 'Recommendations' : 'Suggested fixes'}</h2>
  ${fixBlocks || `<div class="note">${isRefused(envelope.verdict) ? 'No fixes suggested: this run was refused before it judged anything, so it recommends nothing.' : 'No fixes suggested: nothing in this run looked like a gateway defect.'}</div>`}
  <div class="note">Confidence: <span class="mono">verified</span> reproduced against a real endpoint · <span class="mono">likely</span> a known failure pattern that fits the evidence · <span class="mono">unverified</span> plausible, not confirmed by this run.</div>

  <h2>Scope</h2>
  <div class="grid">
    <div class="card"><div class="k">Tested in this run</div><div class="v"><ul>${envelope.scope.tested.map((item) => `<li>${esc(item)}</li>`).join('')}</ul></div></div>
    <div class="card"><div class="k">Not tested in this run</div><div class="v"><ul>${envelope.scope.notTested.map((item) => `<li>${esc(item)}</li>`).join('')}</ul></div></div>
  </div>
  ${envelope.scope.cliSmoke ? `<h3>Real Codex CLI smoke test</h3><div class="note">attempted: ${envelope.scope.cliSmoke.attempted ? 'yes' : 'no'} · success: ${envelope.scope.cliSmoke.ok ? 'yes' : 'no'} · cli version: ${esc(envelope.scope.cliSmoke.cliVersion ?? 'unknown')} · model: ${esc(envelope.scope.cliSmoke.model ?? 'unknown')}${envelope.scope.cliSmoke.configDir ? ` · config dir: ${esc(envelope.scope.cliSmoke.configDir)} (${envelope.scope.cliSmoke.configDirKept ? 'kept on disk' : 'deleted after the run'})` : ''}${envelope.scope.cliSmoke.notes.length ? `<br>${envelope.scope.cliSmoke.notes.map((note) => esc(note)).join('<br>')}` : ''}</div>` : ''}

  <h2>Assertion detail</h2>
  ${assertionSections}

  <footer>
    <div>${esc(DISCLAIMER)}</div>
    <div class="mono">schema ${esc(envelope.schemaVersion)} · generated ${esc(envelope.generatedAt)}</div>
  </footer>
</main>
</body>
</html>
`;
}
