/**
 * Markdown report.
 *
 * Written to be committed next to a CI job log as well as pasted into an issue,
 * so it carries no images, no HTML blocks and no absolute local paths. Host,
 * key and local file references are already redacted in the envelope; this file
 * only formats.
 */

import type { AssertionResult, ReportEnvelope, ScenarioResult, Status } from '../types.js';
import { fixLayer } from '../fixes.js';
import { computeCoverage } from '../verdict.js';
import { MOCK_BANNER_DETAIL, MOCK_BANNER_HEADLINE, STATUS_WORD, VERDICT_WORD, assertionsFor, coverageFor } from './shared.js';
import { NO_VERDICT_LABEL, isRefused } from './refusal.js';

const DISCLAIMER =
  'codex-compat is an independent third-party diagnostic tool. It is not affiliated with, endorsed by, ' +
  'or an official product of OpenAI, and it makes no guarantee that any particular Codex feature will work ' +
  'against any particular endpoint. Judgements describe the model, endpoint and date recorded above only.';

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

function statusCell(status: Status): string {
  return STATUS_WORD[status];
}

function assertionTable(assertions: AssertionResult[]): string[] {
  if (assertions.length === 0) return ['_No assertions recorded for this scenario._'];
  const rows = [
    '| ID | Level | Status | Expected | Actual |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const assertion of assertions) {
    rows.push(
      `| \`${cell(assertion.id)}\` | ${assertion.level} | ${statusCell(assertion.status)} | ` +
        `${cell(assertion.expected)} | ${cell(assertion.actual)} |`,
    );
  }
  return rows;
}

function scenarioBlock(envelope: ReportEnvelope, scenario: ScenarioResult): string[] {
  const own = assertionsFor(envelope, scenario);
  const coverage = computeCoverage([scenario], own);
  const lines: string[] = [];
  lines.push(`### ${scenario.id} — ${scenario.title} (${scenario.status.toUpperCase()})`);
  lines.push('');
  if (scenario.skippedReason) {
    lines.push(`> Skipped: ${scenario.skippedReason}`);
    lines.push('');
  }
  lines.push(
    `Coverage: ${coverage.passed} pass · ${coverage.warned} warn · ${coverage.failed} fail · ` +
      `${coverage.skipped} skip · ${scenario.requests} request(s).`,
  );
  lines.push('');
  if (scenario.modes && scenario.modes.length > 0) {
    lines.push('| Mode | Result | Assertions |', '| --- | --- | --- |');
    for (const mode of scenario.modes) {
      lines.push(`| ${cell(mode.title)} | ${STATUS_WORD[mode.status === 'skip' ? 'skip' : mode.status]} | ${mode.assertionIds.map((id) => `\`${cell(id)}\``).join(', ') || '—'} |`);
    }
    lines.push('');
  }
  lines.push(...assertionTable(own));
  lines.push('');
  const failing = own.filter((assertion) => assertion.status === 'fail');
  if (failing.length > 0) {
    lines.push('Evidence for failures:', '');
    for (const assertion of failing) {
      const evidence = assertion.evidence.trim() === '' ? '(no evidence captured)' : assertion.evidence;
      lines.push(`- \`${cell(assertion.id)}\` — ${cell(evidence)}`);
      // §2.5: one redacted line of the body itself, so the reason a gateway gave is in the
      // report by default rather than only behind --include-raw-snippets.
      if (assertion.responseBodySummary !== undefined) {
        lines.push(`  - body (redacted): ${cell(assertion.responseBodySummary)}`);
      }
    }
    lines.push('');
  }
  return lines;
}

export function renderMarkdown(envelope: ReportEnvelope): string {
  const coverage = computeCoverage(envelope.scenarios, envelope.assertions);
  const lines: string[] = [];

  lines.push('# codex-compat report');
  lines.push('');
  lines.push('> Third-party tool. Not affiliated with OpenAI.');
  lines.push('');
  if (envelope.mode === 'mock') {
    lines.push(`> **${MOCK_BANNER_HEADLINE}** — ${MOCK_BANNER_DETAIL}`);
    lines.push('');
  }
  /*
   * B1: a refused run has no verdict to print, in this document either. Saying `NOT-READY` here
   * while the terminal says "no verdict" would hand two different readings of one run to two
   * readers of it.
   */
  lines.push(
    isRefused(envelope.verdict)
      ? `**${NO_VERDICT_LABEL}** — this run was refused before it could judge the endpoint.`
      : `**Verdict: \`${VERDICT_WORD[envelope.verdict.level]}\`**`,
  );
  lines.push('');
  if (!isRefused(envelope.verdict) && envelope.verdict.incomplete) {
    // One line, because `completenessNote` already names every reason the run is
    // a floor: a missing scenario, a missing record, or a restricted run.
    lines.push(`**PARTIAL** — ${cell(envelope.verdict.completenessNote)}`);
    lines.push('');
  }
  /*
   * Two claims, stated separately: what the wire format supports, and whether a
   * real Codex CLI session finished. Then the capability groups, so a reader can
   * see which half of a Codex session this endpoint would actually survive.
   */
  lines.push(
    `Protocol: \`${envelope.verdict.protocolCeiling === 'NOT-READY' ? 'not established' : VERDICT_WORD[envelope.verdict.protocolCeiling]}\` · ` +
      `CLI: \`${envelope.verdict.cliVerified ? VERDICT_WORD[envelope.verdict.cliLevel ?? 'CODEX-SMOKE-TESTED'] : 'not verified'}\` · ` +
      `Evidence: \`${envelope.verdict.source}\` · ` +
      `Scope: \`${envelope.verdict.scope}\`` +
      (envelope.verdict.criticalUnverified > 0 ? ` · \`${envelope.verdict.criticalUnverified}\` critical check(s) not graded` : '') +
      (envelope.verdict.criticalNotApplicable > 0
        ? ` · \`${envelope.verdict.criticalNotApplicable}\` critical check(s) not applicable here (unverified)`
        : '') +
      (envelope.verdict.criticalUnrecorded > 0
        ? ` · \`${envelope.verdict.criticalUnrecorded}\` critical check(s) left no record at all`
        : '') +
      /*
       * 0.2 (DB-005): where the run stopped. `NOT-READY` covers a wrong address
       * and a wrong payload alike, and the recommendations below depend on which
       * one this was.
       */
      (envelope.verdict.failureLayer === 'connection'
        ? ' · Failure layer: `connection` (nothing in this run reached HTTP, so this is a reachability result rather than a protocol result)'
        : ''),
  );
  lines.push('');
  lines.push('| Capability | Status | Scenarios | What it means |', '| --- | --- | --- | --- |');
  for (const tier of envelope.verdict.tiers) {
    lines.push(`| ${tier.name} | \`${tier.status}\` | ${tier.scenarios.join(', ')} | ${cell(tier.note === '' ? '—' : tier.note)} |`);
  }
  lines.push('');
  for (const reason of envelope.verdict.reasons) lines.push(`- ${reason}`);
  lines.push('');

  lines.push('| Field | Value |', '| --- | --- |');
  lines.push(`| Tool | codex-compat ${cell(envelope.tool.version)} |`);
  lines.push(`| Generated | ${cell(envelope.generatedAt)} |`);
  lines.push(`| Model | \`${cell(envelope.model)}\` |`);
  lines.push(`| Endpoint | ${cell(envelope.endpoint.display)} |`);
  lines.push(`| Endpoint type | ${cell(envelope.scope.endpointType)} |`);
  lines.push(`| Mode | ${envelope.mode}${envelope.mode === 'mock' ? ' (bundled fake endpoint)' : ''} |`);
  lines.push(`| Requests spent | ${envelope.counters.requests} / ${envelope.counters.maxRequests} |`);
  lines.push(`| Real Codex CLI tested | ${envelope.verdict.realCliTested ? 'yes' : 'no'} |`);
  lines.push('');
  if (envelope.endpoint.notes.length > 0) {
    lines.push('Endpoint notes:', '');
    for (const note of envelope.endpoint.notes) lines.push(`- ${cell(note)}`);
    lines.push('');
  }
  if (!isRefused(envelope.verdict) && envelope.verdict.protocolCeiling !== envelope.verdict.level) {
    lines.push(
      `Protocol-only evidence can justify at most \`${VERDICT_WORD[envelope.verdict.protocolCeiling]}\`; ` +
        `the reported level is \`${VERDICT_WORD[envelope.verdict.level]}\`.`,
    );
    lines.push('');
  }
  if (!isRefused(envelope.verdict) && envelope.verdict.evidenceCeiling !== envelope.verdict.level) {
    lines.push(
      `The evidence in this run can justify at most \`${VERDICT_WORD[envelope.verdict.evidenceCeiling]}\`; ` +
        `the reported level is \`${VERDICT_WORD[envelope.verdict.level]}\`.`,
    );
    lines.push('');
  }

  if (envelope.baseline) {
    const baseline = envelope.baseline;
    lines.push('## Compared to the baseline');
    lines.push('');
    lines.push(`**${baseline.direction}** — ${cell(baseline.summary)}`);
    lines.push('');
    lines.push(
      `Baseline: \`${cell(baseline.baselineLevel)}\` from ${cell(baseline.baselineGeneratedAt)}, ` +
        `written by codex-compat ${cell(baseline.baselineToolVersion)}.`,
    );
    lines.push('');
    if (baseline.changed.length === 0) {
      lines.push('No assertion changed status since that run.', '');
    } else {
      lines.push('| Assertion | Level | Was | Now | Direction |', '| --- | --- | --- | --- | --- |');
      for (const change of baseline.changed) {
        lines.push(`| \`${change.id}\` | ${change.level} | ${change.from} | ${change.to} | ${change.kind} |`);
      }
      lines.push('');
    }
  }

  lines.push('## Scenario summary');
  lines.push('');
  lines.push('| # | Scenario | Result | Pass | Warn | Fail | Skip | Requests |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const scenario of envelope.scenarios) {
    const sc = coverageFor(envelope, scenario);
    lines.push(
      `| ${scenario.id} | ${cell(scenario.title)} | ${scenario.status.toUpperCase()} | ${sc.passed} | ` +
        `${sc.warned} | ${sc.failed} | ${sc.skipped} | ${scenario.requests} |`,
    );
  }
  lines.push(
    `| — | **Total** | — | **${coverage.passed}** | **${coverage.warned}** | **${coverage.failed}** | **${coverage.skipped}** | **${envelope.counters.requests}** |`,
  );
  lines.push('');
  lines.push(
    `${coverage.total} assertions recorded${envelope.counters.skippedScenarios > 0 ? `, ${envelope.counters.skippedScenarios} scenario(s) skipped` : ''}. ` +
      `"Skip" means the check was not applicable to this endpoint and is not counted as a pass.`,
  );
  lines.push('');

  if (envelope.verdict.criticalFailures.length > 0) {
    lines.push('## Critical failures');
    lines.push('');
    for (const id of envelope.verdict.criticalFailures) {
      const assertion = envelope.assertions.find((entry) => entry.id === id && entry.status === 'fail');
      lines.push(`- \`${cell(id)}\`${assertion ? ` — ${cell(assertion.actual)}` : ''}`);
    }
    lines.push('');
  }

  const warnings = envelope.assertions.filter((assertion) => assertion.status === 'warn');
  if (warnings.length > 0) {
    lines.push('## Warnings');
    lines.push('');
    for (const warning of warnings) {
      lines.push(`- \`${cell(warning.id)}\` (${warning.scenario}) — ${cell(warning.actual)}`);
    }
    lines.push('');
  }

  /*
   * 0.2 (DB-005): a run whose hints are all connection-layer hints says so once,
   * so a reader handed "check your base URL" for a wrong port can see that this
   * is reachability advice rather than a wire-format finding.
   */
  const connectionOnly = envelope.fixes.length > 0 && envelope.fixes.every((fix) => fixLayer(fix) === 'connection');
  lines.push(isRefused(envelope.verdict) ? '## Recommendations' : '## Suggested fixes');
  lines.push('');
  if (connectionOnly) {
    lines.push('_These hints are on the connection layer: how to reach the endpoint, not what it speaks._');
    lines.push('');
  }
  if (envelope.fixes.length === 0) {
    lines.push(
      isRefused(envelope.verdict)
        ? '_No fixes suggested: this run was refused before it judged anything, so it recommends nothing._'
        : '_No fixes suggested: nothing in this run looked like a gateway defect._',
    );
    lines.push('');
  } else {
    for (const fix of envelope.fixes) {
      lines.push(`### \`${cell(fix.id)}\` — ${cell(fix.title)}`);
      lines.push('');
      lines.push(`${cell(fix.action)}`);
      lines.push('');
      lines.push(
        `Layer: ${fixLayer(fix)} · Confidence: ${fix.confidence} · Applies to: ${fix.appliesTo.length > 0 ? fix.appliesTo.join(', ') : 'unknown'} · ` +
          `Triggered by: ${fix.triggeredBy.map((id) => `\`${cell(id)}\``).join(', ') || '—'}`,
      );
      lines.push('');
    }
    lines.push(
      'Confidence levels: `verified` = reproduced against a real endpoint; `likely` = a known failure pattern that ' +
        'fits the evidence; `unverified` = plausible but not confirmed by this run.',
    );
    lines.push('');
  }

  lines.push('## Scope');
  lines.push('');
  lines.push('Tested in this run:', '');
  for (const item of envelope.scope.tested) lines.push(`- ${cell(item)}`);
  lines.push('');
  lines.push('Not tested in this run:', '');
  for (const item of envelope.scope.notTested) lines.push(`- ${cell(item)}`);
  lines.push('');
  if (envelope.scope.cliSmoke) {
    lines.push('### Real Codex CLI smoke test');
    lines.push('');
    lines.push(
      `Attempted: ${envelope.scope.cliSmoke.attempted ? 'yes' : 'no'} · Success: ${envelope.scope.cliSmoke.ok ? 'yes' : 'no'} · ` +
        `CLI version: ${cell(envelope.scope.cliSmoke.cliVersion ?? 'unknown')} · Model: ${cell(envelope.scope.cliSmoke.model ?? 'unknown')}`,
    );
    lines.push('');
    if (envelope.scope.cliSmoke.configDir) {
      lines.push(
        `Isolated config directory: ${cell(envelope.scope.cliSmoke.configDir)} ` +
          `(${envelope.scope.cliSmoke.configDirKept ? 'kept on disk' : 'deleted after the run'})`,
      );
      lines.push('');
    }
    for (const note of envelope.scope.cliSmoke.notes) lines.push(`- ${cell(note)}`);
    lines.push('');
  }

  lines.push('## Assertion detail');
  lines.push('');
  for (const scenario of envelope.scenarios) {
    lines.push(...scenarioBlock(envelope, scenario));
  }

  if (envelope.rawSnippets && envelope.rawSnippets.length > 0) {
    lines.push('## Raw snippets (explicitly requested)');
    lines.push('');
    lines.push('These were captured because `--include-raw-snippets` was passed. They are truncated and redacted, but treat them as sensitive.');
    lines.push('');
    for (const entry of envelope.rawSnippets) {
      lines.push(`### \`${cell(entry.id)}\``);
      lines.push('');
      lines.push(`> ${cell(entry.warning)}`);
      lines.push('');
      lines.push('```text');
      lines.push(entry.snippet.text);
      lines.push('```');
      if (entry.snippet.truncated) {
        lines.push('');
        lines.push(`_Truncated: ${entry.snippet.bytes} bytes were captured and cut to the snippet budget._`);
      }
      lines.push('');
    }
  }

  lines.push('---');
  lines.push('');
  lines.push(DISCLAIMER);
  lines.push('');
  return lines.join('\n');
}
