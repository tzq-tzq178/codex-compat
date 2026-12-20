/**
 * JSON report.
 *
 * The envelope is already redacted upstream, so this renderer has exactly one
 * job: emit it in a stable, diffable shape. Reports get committed as CI
 * artefacts and compared between runs, so key order must not depend on object
 * literal order, and there must be no trailing whitespace anywhere.
 */

import type { ReportEnvelope } from '../types.js';
import { fixLayer } from '../fixes.js';
import { isRefused } from './refusal.js';

/** Rebuild the envelope with a fixed key order at every level. */
function ordered(envelope: ReportEnvelope): unknown {
  const counters = envelope.counters;
  const endpoint = envelope.endpoint;
  const verdict = envelope.verdict;
  const tool = envelope.tool;

  return {
    schemaVersion: envelope.schemaVersion,
    tool: { name: tool.name, version: tool.version },
    generatedAt: envelope.generatedAt,
    model: envelope.model,
    mode: envelope.mode,
    endpoint: {
      display: endpoint.display,
      normalized: endpoint.normalized,
      class: endpoint.class,
      notes: endpoint.notes,
    },
    verdict: {
      /*
       * B1: a refused run reports no rung at all. These keys are omitted rather than set to null,
       * because "the level is NOT-READY" is exactly the sentence the refusal exists to prevent —
       * a consumer reading the document must not find a compatibility finding in it. What happened
       * travels in `finalState` and `refusal`, which sit outside this spread.
       */
      ...(verdict.finalState === 'refused'
        ? {}
        : {
            level: verdict.level,
            protocolCeiling: verdict.protocolCeiling,
            /* What the evidence can justify, and why the level stopped where it did. */
            evidenceCeiling: verdict.evidenceCeiling,
          }),
      /*
       * B1: the document and the exit code have to agree. `finalState` says whether this run
       * reached a judgement at all, and `refusal` carries the one sentence both channels print,
       * so a consumer reading the JSON cannot mistake a rejected credential for a finding.
       */
      finalState: verdict.finalState,
      refusal: verdict.refusal,
      scope: verdict.scope,
      // A1: the run's own budget fact travels as a field of its own. It used to
      // live only inside `reasons` prose, so a consumer had to parse sentences to
      // learn that the run stopped itself rather than the endpoint failing.
      budgetExhausted: verdict.budgetExhausted,
      /*
       * 0.2 (DB-005): which layer blocked the run. A consumer needs this to tell
       * "the address is wrong" from "the payload is wrong" without parsing
       * `reasons`, and the hints that travel with the report are layered the same
       * way — a connection-layer hint next to a `connection` failure, a protocol
       * hint next to a `protocol` one.
       */
      failureLayer: verdict.failureLayer ?? 'none',
      realCliTested: verdict.realCliTested,
      // The CLI claim travels apart from the protocol claim, and the evidence
      // source travels with both: a mock run answers about the checker's own
      // fixture, not about a real gateway (0.1.4 group 2).
      source: verdict.source,
      cliVerified: verdict.cliVerified,
      cliLevel: verdict.cliLevel,
      criticalUnverified: verdict.criticalUnverified,
      criticalNotApplicable: verdict.criticalNotApplicable,
      // Counts above are taken over ids, worst status winning, so the number of
      // rows that collapsed away travels with them (BUGHUNT B6).
      duplicateIdRows: verdict.duplicateIdRows,
      // Declared ids that produced no row at all, named rather than counted so
      // a consumer can tell "never measured" from "measured and fine" (R2).
      unrecordedIds: verdict.unrecordedIds,
      criticalUnrecorded: verdict.criticalUnrecorded,
      tiers: verdict.tiers.map((tier) => ({
        tier: tier.tier,
        name: tier.name,
        status: tier.status,
        evidence: tier.evidence,
        scenarios: tier.scenarios,
        blockingIds: tier.blockingIds,
        notApplicableCritical: tier.notApplicableCritical,
        note: tier.note,
      })),
      warnings: verdict.warnings,
      criticalFailures: verdict.criticalFailures,
      incomplete: verdict.incomplete,
      // A refusal has no completeness to state: the run did not get far enough to have
      // anything to be complete about, and the note would read as a finding about the
      // surface (B1 全渠道).
      ...(isRefused(verdict) ? {} : { completenessNote: verdict.completenessNote }),
      reasons: verdict.reasons,
    },
    scenarios: envelope.scenarios.map((scenario) => ({
      id: scenario.id,
      title: scenario.title,
      status: scenario.status,
      requests: scenario.requests,
      ...(scenario.skippedReason ? { skippedReason: scenario.skippedReason } : {}),
      ...(scenario.modes
        ? { modes: scenario.modes.map((mode) => ({ id: mode.id, title: mode.title, status: mode.status, assertionIds: mode.assertionIds })) }
        : {}),
    })),
    assertions: envelope.assertions.map((assertion) => ({
      id: assertion.id,
      scenario: assertion.scenario,
      name: assertion.name,
      level: assertion.level,
      status: assertion.status,
      expected: assertion.expected,
      actual: assertion.actual,
      evidence: assertion.evidence,
      ...(assertion.httpStatus === undefined ? {} : { httpStatus: assertion.httpStatus }),
      /*
       * P1: the read facts travel to the report on the same rule as `httpStatus`
       * — written together, written explicitly, and absent only on a row that had
       * no exchange at all. JSON is the one channel that carries them as fields
       * (the rendered channels spell them out inside `evidence` instead), so a
       * consumer can tell an interrupted read from a body that arrived empty
       * without parsing prose.
       */
      ...(assertion.responseBodyBytes === undefined ? {} : { responseBodyBytes: assertion.responseBodyBytes }),
      ...(assertion.responseBodyIncomplete === undefined ? {} : { responseBodyIncomplete: assertion.responseBodyIncomplete }),
      // §2.5: one redacted line of the body, so a reader can see what came back without
      // opting into `--include-raw-snippets`.
      ...(assertion.responseBodySummary === undefined ? {} : { responseBodySummary: assertion.responseBodySummary }),
      // A skip is either "this check had no occasion to run" or "this check
      // should have run and could not"; a consumer that only sees `skip` cannot
      // tell the two apart, and the second kind is a hole in coverage.
      ...(assertion.skipKind === undefined ? {} : { skipKind: assertion.skipKind }),
      ...(assertion.fixId && !isRefused(verdict) ? { fixId: assertion.fixId } : {}),
    })),
    fixes: envelope.fixes.map((fix) => ({
      id: fix.id,
      title: fix.title,
      action: fix.action,
      confidence: fix.confidence,
      appliesTo: fix.appliesTo,
      triggeredBy: fix.triggeredBy,
      // 0.2: which layer this hint speaks about, so a pipeline can route a
      // connection-layer hint to "check the address" and a protocol hint to
      // "check the payload" without reading the prose.
      layer: fixLayer(fix),
    })),
    scope: {
      endpointType: envelope.scope.endpointType,
      tested: envelope.scope.tested,
      notTested: envelope.scope.notTested,
      cliSmoke: envelope.scope.cliSmoke
        ? {
            attempted: envelope.scope.cliSmoke.attempted,
            ok: envelope.scope.cliSmoke.ok,
            cliVersion: envelope.scope.cliSmoke.cliVersion,
            model: envelope.scope.cliSmoke.model,
            configDir: envelope.scope.cliSmoke.configDir,
            configDirKept: envelope.scope.cliSmoke.configDirKept,
            notes: envelope.scope.cliSmoke.notes,
          }
        : null,
    },
    counters: {
      requests: counters.requests,
      maxRequests: counters.maxRequests,
      timeouts: counters.timeouts,
      skippedScenarios: counters.skippedScenarios,
    },
    // Only ever present when --baseline was passed explicitly.
    ...(envelope.baseline
      ? {
          baseline: {
            baselineGeneratedAt: envelope.baseline.baselineGeneratedAt,
            baselineToolVersion: envelope.baseline.baselineToolVersion,
            baselineLevel: envelope.baseline.baselineLevel,
            currentLevel: envelope.baseline.currentLevel,
            comparable: envelope.baseline.comparable,
            note: envelope.baseline.note,
            direction: envelope.baseline.direction,
            summary: envelope.baseline.summary,
            changed: envelope.baseline.changed.map((change) => ({
              id: change.id,
              name: change.name,
              level: change.level,
              from: change.from,
              to: change.to,
              kind: change.kind,
            })),
          },
        }
      : {}),
    // Only ever present when --include-raw-snippets was passed explicitly.
    ...(envelope.rawSnippets ? { rawSnippets: envelope.rawSnippets } : {}),
  };
}

export function renderJson(envelope: ReportEnvelope): string {
  return `${JSON.stringify(ordered(envelope), null, 2)}\n`;
}
