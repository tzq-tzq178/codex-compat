#!/usr/bin/env node
/**
 * Command line entry point.
 *
 * Design rules this file exists to enforce:
 *
 *  1. Nothing secret ever reaches the command line. `--api-key` is rejected
 *     before the argument parser sees it (see `assertNoPlaintextKey`); the key
 *     is read from the environment only, and is never printed, written to a
 *     report, or echoed in an error message.
 *  2. No request is sent before the URL policy has classified the target. A
 *     public endpoint needs `--allow-remote`, a private-network endpoint needs
 *     `--allow-private`, loopback runs as-is.
 *  3. Exit codes are part of the contract: 0 met the verdict floor, 1 completed
 *     below it, 2 could not run or ran out of budget. 3 is reserved.
 *
 * Running with no arguments at all is the zero-config demo: the five scenarios
 * are replayed against the bundled fake endpoint.
 */

import { Command, CommanderError } from 'commander';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_MODEL, REPORT_SCHEMA_VERSION, SCENARIOS, TOOL_NAME, VERSION, type ScenarioId } from './constants.js';
import { ConfigError, MOCK_SCENARIOS, assertNoPlaintextKey, buildConfig, type MockScenarioName } from './config.js';
import { FixtureError, FixtureStore } from './fixtures.js';
import { allFixes, connectionAdvice, connectionFixIndex, fixesForFailures } from './fixes.js';
import { MockEndpoint, buildQueues } from './mock/server.js';
import { BaselineError, compareToBaseline, readBaseline, redactEnvelope, renderReport, reportFileName } from './report/index.js';
import { Runner } from './runner.js';
import { BUDGET_STOP_PREFIX, runScenario, scenarioDefinition, selectLiveTraces, type ScenarioContext } from './scenarios.js';
import { RequestBudget } from './security/limits.js';
import { MIN_SCRUBBABLE_SECRET, Redactor } from './security/redact.js';
import { UrlPolicyError, endpointTypeLabel, evaluateUrlPolicy, makeRedirectGuard } from './security/url-policy.js';
import { probeCodexCli, runCodexSmoke } from './codex-smoke/index.js';
import { buildDoctorReport, doctorExitCode, formatDoctorReport, resolveDoctorConfigPath } from './doctor/index.js';
import { createGateway, type GatewayRoute } from './gateway/index.js';
import { AssertionCollector, checkRegistryIntegrity } from './validators/assert.js';
import { computeVerdict, httpFacts, verdictRank, type HttpFactKind } from './verdict.js';
import type { AssertionResult } from './types.js';
import type {
  BaselineComparison,
  FixtureScenario,
  HttpCapture,
  OutputFormat,
  ReportEnvelope,
  ReportScope,
  ScenarioResult,
  UrlPolicyDecision,
  VerdictLevel,
} from './types.js';

/* ------------------------------------------------------------------ */
/* Exit codes                                                          */
/* ------------------------------------------------------------------ */

const EXIT_OK = 0;
const EXIT_BELOW_FLOOR = 1;
const EXIT_UNUSABLE = 2;

const LEVELS: VerdictLevel[] = ['NOT-READY', 'RESPONSES-COMPATIBLE', 'CODEX-SMOKE-TESTED', 'CODEX-READY'];

/* ------------------------------------------------------------------ */
/* Scope text                                                          */
/* ------------------------------------------------------------------ */

/**
 * What a clean run still does not prove, stated once and shipped in every
 * report.
 *
 * A compatibility report that lists only successes reads as a guarantee. These
 * lines are the honest half.
 */
const NOT_TESTED_BASE = [
  'Gateway-side streaming shapes that only a broken server can produce (a stream with no terminal event, a lost call_id, malformed SSE framing). Those are replayed against the bundled fake endpoint, which is how the detectors themselves are verified.',
  'Tool execution: this tool never runs a tool, it only checks that the protocol hands a well-formed call over.',
  'Stateful continuation beyond the single round scenario d exercises.',
  'Long-context, truncation and token-limit behaviour: responses are judged by shape, not by size.',
  "Authentication failures and rate limiting: those cannot be produced on demand against somebody else's endpoint, so they are modelled in the bundled fake server only.",
  'Endpoints other than the Responses API (Chat Completions, embeddings, Realtime) are out of scope entirely.',
  /*
   * 0.1.6, four-way audit (GPT): disclosed, not fixed. The URL policy classify-
   * and-never-discover rule means the endpoint is judged by the name as written,
   * so a hostname whose DNS answer changes between classification and connection
   * — or resolves into loopback or private space — defeats the class it was given.
   * Closing that needs a resolved-address check with its own consent model, and
   * the audit asked for disclosure first (the severity change needs Bob's sign-off).
   */
  'DNS: the URL policy classifies the endpoint as written and never resolves it, so a hostname whose answer changes — or one that resolves into loopback or private address space — can defeat that classification. The name you pass is the name you vouch for; check the DNS answer yourself when the name is not yours.',
];

const NOT_TESTED_CLI_LINE =
  'A real Codex CLI session. Until `codex-smoke` produces a recorded run, this report speaks about the wire format only.';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function warn(message: string): void {
  process.stderr.write(`warning: ${message}\n`);
}

/**
 * Notes are progress, not product: they go to stderr so that `--format json` can leave stdout carrying
 * nothing but the JSON document (see the jsonOnly rule below).
 */
function info(message: string): void {
  process.stderr.write(`note: ${message}\n`);
}

function fail(message: string): void {
  process.stderr.write(`error: ${message}\n`);
}

/** Colour on a real terminal, off when piped or when NO_COLOR is set. */
function shouldUseColor(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return process.env.FORCE_COLOR !== '0';
  return Boolean(process.stdout.isTTY) && process.env.TERM !== 'dumb';
}

function numberOption(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function isScenarioId(value: string): value is ScenarioId {
  return (SCENARIOS as readonly string[]).includes(value);
}

function parseMinLevel(value: string | undefined): VerdictLevel {
  const wanted = (value ?? 'RESPONSES-COMPATIBLE').toUpperCase();
  const match = LEVELS.find((level) => level === wanted);
  if (!match) throw new ConfigError(`unknown --min-level "${value}"; expected one of ${LEVELS.join('|')}`);
  return match;
}

/* ------------------------------------------------------------------ */
/* check                                                               */
/* ------------------------------------------------------------------ */

interface CheckOptions {
  baseUrl?: string;
  model?: string;
  mock?: string;
  port?: string;
  format?: string[];
  out?: string;
  outBase?: string;
  fixtures?: string;
  only?: string;
  apiKeyEnv?: string;
  maxRequests?: string;
  timeout?: string;
  idleTimeout?: string;
  maxResponseBytes?: string;
  includeRawSnippets?: boolean;
  allowPrivate?: boolean;
  allowRemote?: boolean;
  minLevel?: string;
  baseline?: string;
  codexSmoke?: boolean;
  keepLogs?: boolean;
  dryRun?: boolean;
  verbose?: boolean;
  quiet?: boolean;
  allowPartialExit0?: boolean;
}

/**
 * Records what must never appear in a report: the operator's API key, and the
 * host of the endpoint they tested. A loopback host is the exception — it names
 * nobody, and masking it would turn every sample report into
 * `http://[REDACTED-HOST]/v1/responses`, which teaches a reader nothing.
 */
function registerRedactionTargets(redactor: Redactor, endpoint: string, apiKey: string | undefined): void {
  if (apiKey) redactor.addLiteral(apiKey);
  try {
    const klass = evaluateUrlPolicy(endpoint).class;
    if (klass === 'localhost-http' || klass === 'localhost-https') return;
    /*
     * Both spellings, in this order. `URL.host` keeps the port, so it is what the
     * URL mentions carry and must be replaced first (`…:8443` would otherwise be
     * left dangling after a portless match). But a transport failure names the host
     * *without* the port — Node's own text is `getaddrinfo ENOTFOUND <hostname>` —
     * and a redactor that registers only `host` writes the operator's hostname into
     * `actual`, `skippedReason` and `reasons` while every URL around it looks masked.
     * The GUI already registers both (scripts/gui-run.mjs `hostNamesOf`); this is the
     * CLI side of the same rule.
     */
    const parsed = new URL(endpoint);
    redactor.addHost(parsed.host);
    if (parsed.hostname !== parsed.host) redactor.addHost(parsed.hostname);
  } catch {
    /* an endpoint the policy module rejects never reaches a request */
  }
}

async function commandCheck(options: CheckOptions): Promise<number> {
  // WKBD P3: validate the floor before building a config or spending requests.
  // Parsing it at the end let a bogus --min-level produce a complete, credible
  // report and only then fail — a CI consumer could mistake stdout for a verdict.
  const floor = parseMinLevel(options.minLevel);
  if (options.only !== undefined && !isScenarioId(options.only)) {
    throw new ConfigError(`unknown --only "${options.only}"; expected one of ${SCENARIOS.join('|')}`);
  }
  const onlyId: ScenarioId | null = options.only === undefined ? null : options.only;

  const config = buildConfig({
    baseUrl: options.baseUrl,
    model: options.model,
    mock: options.mock,
    formats: options.format,
    outDir: options.out,
    outBase: options.outBase,
    maxRequests: numberOption(options.maxRequests),
    timeout: numberOption(options.timeout),
    idleTimeout: numberOption(options.idleTimeout),
    maxResponseBytes: numberOption(options.maxResponseBytes),
    apiKeyEnv: options.apiKeyEnv,
    includeRawSnippets: options.includeRawSnippets,
    allowRemote: options.allowRemote,
    allowPrivate: options.allowPrivate,
    dryRun: options.dryRun,
    quiet: options.quiet,
    allowPartialExit0: options.allowPartialExit0,
    env: process.env,
  });

  /*
   * Scope-1 (P0): no usable credential is a configuration problem, not a judgement about the
   * endpoint. The run stops here, before the first request, with exit 2 and no verdict — warning
   * it and proceeding reported the gateway's rejection of an empty key as a NOT-READY finding.
   */
  /*
   * R1: `--dry-run` sends nothing, so it does not need a credential. The refusal below is about a
   * run that would otherwise measure the gateway's rejection of an empty key; a plan-only run has
   * no such risk, and it has to work without a key or the plan cannot be inspected before the key
   * exists.
   */
  if (config.mock === 'off' && config.keySource === 'none' && !config.dryRun) {
    const named =
      options.apiKeyEnv === undefined
        ? 'no API key was found'
        : `--api-key-env ${options.apiKeyEnv} is set but that variable is empty or missing`;
    fail(
      `${named}; export it or name another variable with --api-key-env <NAME>. Nothing was sent: ` +
        "a run without a credential would only measure the gateway's rejection of an empty one.",
    );
    return EXIT_UNUSABLE;
  }

  /*
   * 0.1.6, four-way audit (GPT audit + 6.3): `--mock` with `--codex-smoke` is
   * refused rather than silently producing CODEX-READY.
   *
   * One reason is mechanical: the bundled fake endpoint is served by this same
   * process and the CLI session is driven synchronously, so the smoke run blocks
   * the event loop that would answer it — the run sits there timing out against
   * itself. The other is the verdict: a CLI session recorded against the fixture
   * proves the fixture, not a gateway, so a mock run must never reach a CLI rung
   * even where the plumbing happens to work.
   *
   * Exit 2 (usage): nothing about any endpoint was decided here.
   */
  if (config.mock !== 'off' && options.codexSmoke === true) {
    throw new ConfigError(
      '--mock and --codex-smoke cannot be combined: the bundled fake endpoint is served by this process and the CLI session is driven synchronously, so the smoke run would block the very server it is talking to. Point --codex-smoke at a real endpoint, or run --mock without it — a CLI session against the fixture proves nothing about a gateway either way.',
    );
  }

  const store = FixtureStore.create(options.fixtures);
  const fixtureNotes = store.integrityReport();
  const order: ScenarioId[] = onlyId ? [onlyId] : [...SCENARIOS];

  if (config.dryRun) {
    // The status comes from the plan: a plan that cannot fit the request budget
    // is a refusal, not a successful dry run.
    return printPlan(order, store, config, fixtureNotes);
  }

  const warnings: string[] = [];
  for (const note of [...config.configWarnings, ...fixtureNotes]) {
    warnings.push(note);
    warn(note);
  }

  const mockMode = config.mock !== 'off';
  let mock: MockEndpoint | null = null;
  let endpoint: string;
  let decision: UrlPolicyDecision;

  if (mockMode) {
    const tracesByScenario = new Map<string, FixtureScenario[]>();
    for (const id of order) {
      const selection = selectLiveTraces(scenarioDefinition(id), store.load(id).traces);
      if (selection.ok) tracesByScenario.set(id, selection.traces);
    }
    mock = await MockEndpoint.start({
      mode: config.mock,
      queues: buildQueues({ mode: config.mock, tracesByScenario, order: [...order] }),
      port: parsePort(options.port, '--port'),
      canary: config.apiKey ?? undefined,
    });
    endpoint = `${mock.baseUrl}/v1/responses`;
    decision = {
      class: 'localhost-http',
      normalizedUrl: endpoint,
      notes: [
        `bundled fake Responses endpoint (mode ${config.mock}); it never talks to the internet`,
        `point a client at ${mock.baseUrl}/v1 as its base URL`,
      ],
      requiresConfirmation: false,
      normalization: 'as-is',
    };
  } else {
    endpoint = config.baseUrl as string;
    decision = config.urlDecision as UrlPolicyDecision;
  }
  for (const note of decision.notes) info(note);
  if (decision.requiresConfirmation) {
    // The policy module only records that confirmation is owed; refusing here is
    // what turns that record into a guard, because the next step would spend the
    // operator's API key against a host nobody has vouched for yet.
    throw new ConfigError(
      `refusing to send requests to ${decision.normalizedUrl}: it is a ${decision.class.replace(/-/g, ' ')} endpoint. ${decision.notes.join(' ')}`,
    );
  }

  const captures: HttpCapture[] = [];
  /**
   * Every collector built during this run, in order.
   *
   * The run needs them for one reason: when it stops itself (budget) or a
   * scenario throws before `finish()`, the assertions produced up to that point
   * still exist, and dropping them would report an empty scenario where the run
   * had already learned something (P0).
   */
  const collectors: AssertionCollector[] = [];
  const budget = new RequestBudget(config.limits.maxRequests);
  const redactor = new Redactor();
  registerRedactionTargets(redactor, endpoint, config.apiKey ?? undefined);
  const runner = new Runner(
    budget,
    config.limits,
    redactor,
    // The same flags that let the base URL through are what a redirect hop is
    // measured against, so a chain can never walk past the operator's consent.
    makeRedirectGuard({
      allowPrivate: Boolean(options.allowPrivate),
      allowRemote: Boolean(options.allowRemote),
    }),
  );

  const context: ScenarioContext = {
    runner,
    redactor,
    limits: config.limits,
    model: config.model,
    apiKey: config.apiKey ?? undefined,
    includeRawSnippets: config.includeRawSnippets,
    endpoint,
    only: onlyId,
    mock: mockMode,
    requestsBefore: () => runner.stats.requests,
    captures,
    collectors,
  };

  let scope: ReportScope;
  let realCliTested = false;
  const results: ScenarioResult[] = [];

  try {
    for (const id of order) {
      // Progress goes to stderr: stdout is reserved for the report itself, so a pipeline that asks for
      // JSON can parse the whole stream without stripping a scenario banner out of it first.
      if (!config.quiet) process.stderr.write(`  ${id}  ${scenarioDefinition(id).title} … `);
      const result = await runScenario(id, store.load(id).traces, context);
      results.push(result);
      if (!config.quiet) process.stderr.write(`${result.status} (${result.requests} request(s))\n`);
      /*
       * B1 supplement / P0-3: a credential that was rejected once will be rejected for every
       * later scenario too, so the run stops instead of spending the rest of its budget on the
       * same answer. The scenarios that did not run are recorded as **skipped with that reason**
       * — they used to be left out of `results` entirely, which made the completeness arithmetic
       * read as "everything ran" and left the reviewer to notice the missing rows.
       */
      const rejected = result.assertions.find((assertion) => assertion.httpStatus === 401 || assertion.httpStatus === 403);
      if (rejected !== undefined) {
        const remaining = order.slice(order.indexOf(id) + 1);
        warnings.push(
          `the credential was rejected at scenario ${id} (HTTP ${rejected.httpStatus}): the run stopped there instead of ` +
            `spending the remaining ${remaining.length} scenario(s) on the same answer`,
        );
        for (const later of remaining) {
          results.push({
            id: later,
            title: scenarioDefinition(later).title,
            status: 'skipped',
            assertions: [],
            requests: 0,
            skippedReason: `the credential was rejected at scenario ${id} (HTTP ${rejected.httpStatus}), so this scenario was not requested`,
          });
        }
        break;
      }
    }

    if (options.codexSmoke) {
      const smoke = await smokeAgainst(endpoint, config.model, config.apiKey, options.keepLogs === true);
      scope = buildScope(results, decision, warnings, smoke);
      realCliTested = smoke.attempted && smoke.ok;
    } else {
      scope = buildScope(results, decision, warnings, null);
    }
  } finally {
    if (mock) await mock.stop();
  }

  const assertions = results.flatMap((result) => result.assertions);
  const registry = checkRegistryIntegrity(assertions.map((assertion) => assertion.id));
  if (registry.unknown.length > 0) {
    warn(`internal: assertion id(s) emitted outside the registry: ${registry.unknown.join(', ')} — failing closed`);
  }
  // A budget stop is recognised from the reason a scenario was skipped, not
  // from its status: a scenario can also be skipped for reasons that have
  // nothing to do with the budget ("stateless style not advertised").
  const budgetExhausted =
    budget.remaining === 0 && results.some((result) => (result.skippedReason ?? '').startsWith(BUDGET_STOP_PREFIX));
  const verdict = computeVerdict({
    scenarios: results,
    assertions,
    mock: mockMode,
    realCliTested,
    budgetExhausted,
    // A `--only` run measured part of the surface on purpose; the verdict has to
    // say so rather than read as a complete pass (BUGHUNT B7 / 0.1.4 group 2).
    only: onlyId === null ? undefined : [onlyId],
  });
  /*
   * Scope-1 (P0), second half: a rejected credential is a configuration problem, not a
   * compatibility result. The status comes from the rows themselves — the runner tags every
   * response — so a 401 or 403 that arrived anywhere in the run is visible without asking the
   * verdict to guess. The report carries the same sentence so the document and the exit code agree.
   *
   * B1 adds a second source: a gateway can answer 401 and then drop the connection, and those rows
   * carry the status only in their text (the capture, and with it the tag, never completed). Reading
   * both keeps the refusal honest in either shape instead of reporting "not ready" for a bad key.
   */
  const captureAuthStatus = captures.reduce<number | null>((found, capture) => {
    if (found !== null) return found;
    return capture.status === 401 || capture.status === 403 ? capture.status : null;
  }, null);
  /*
   * P0-2.4: both sources are structured — the status a row carries and the status a
   * capture recorded — and the regular expression over `actual` is gone. It stood in
   * for the missing status and could fire on a fixture whose text merely mentioned
   * 401, which is a fact about the fixture rather than about this endpoint.
   */
  const authRejected =
    assertions.find((assertion) => assertion.httpStatus === 401 || assertion.httpStatus === 403)?.httpStatus ??
    captureAuthStatus;
  /*
   * P0-2 / P0-2.2: which hints this run may not give, decided once and applied to the rows
   * themselves so every format inherits the same answer.
   *
   * A refused run recommends nothing (B1). A 5xx is an operational failure, so route, base-url
   * and envelope hints point at the wrong thing (B2). P0-2 adds the third case: when no HTTP
   * response arrived at all, "the base address does not exist" is not something this tool
   * established — a missing response is a reachability fact — so the hints that assume a
   * protocol answer go with it. B2-1 shipped a per-row `fixId` while the document said the
   * hint was withdrawn, because each renderer decided for itself; suppression therefore
   * happens here, on the data, in one place.
   */
  /**
   * Facts that mean "the endpoint was never graded" (P0).
   *
   * This set used to be `server-error` plus `no-response` alone, because every
   * unreached exchange was reported as `no-response`. Now that a budget stop, a
   * timeout, a transport reset, a refused redirect and an over-large body are
   * their own facts, each of them has to withdraw the same hints — an endpoint
   * that was never reached must not be told to fix its Responses route.
   */
  const unreachedFactKinds = new Set<HttpFactKind>(['no-response', 'timeout', 'transport', 'redirect', 'unsupported', 'too-large', 'budget-stopped']);
  /*
   * 0.2: the facts are read once and reused. Suppression (below) and the
   * connection-layer advice (at the envelope) are two answers to two questions
   * about the same facts, and re-deriving them in two places is how they drift
   * apart.
   */
  const facts = httpFacts(assertions);
  const suppressedFixIds: string[] =
    verdict.finalState === 'refused' || facts.some((fact) => fact.kind === 'server-error' || unreachedFactKinds.has(fact.kind))
      ? ['F-V1-RESPONSES-ROUTE', 'F-ENDPOINT-BASE-URL', 'F-ERROR-SHAPE-INCONSISTENT']
      : [];
  const withoutSuppressedFixId = (row: AssertionResult): AssertionResult => {
    if (row.fixId === undefined || !suppressedFixIds.includes(row.fixId)) return row;
    const copy: AssertionResult = { ...row };
    delete copy.fixId;
    return copy;
  };
  if (authRejected !== null) {
    /*
     * B1: an auth rejection is not a finding. The report used to print `VERDICT NOT-READY` and
     * suggest `F-V1-RESPONSES-ROUTE` / `F-ENDPOINT-BASE-URL` — "this gateway may be incompatible,
     * try this route" — for what is a wrong or missing credential. The verdict withdraws its
     * judgement instead, and the reason travels in one shape that terminal and JSON both read.
     */
    verdict.finalState = 'refused';
    verdict.refusal = {
      kind: 'credential-rejected',
      status: authRejected,
      note:
        `the endpoint answered HTTP ${authRejected} during this run: the credential was rejected, so no judgement was reached ` +
        'about the endpoint. Fix the credential (--api-key-env) and run again — an auth rejection is not an incompatibility finding.',
    };
    /*
     * B1, full withdrawal: a refused run recommends nothing and ranks nothing. The rungs themselves
     * (`level`, `protocolCeiling`, `evidenceCeiling`) stay in place in memory but are omitted by
     * every renderer — terminal, JSON, markdown and HTML — so no reader of any channel finds a
     * `NOT-READY` finding for what was a bad credential. The assertion rows stay: they are the
     * run's raw evidence, and the refusal is about what may be concluded from them.
     */
    verdict.tiers = [];
    verdict.criticalFailures = [];
    verdict.reasons = [verdict.refusal.note];
  }
  const failedIds = assertions.filter((assertion) => assertion.status === 'fail').map((assertion) => assertion.id);

  /*
   * `--baseline` turns a one-report question into a two-report one: not "does this endpoint speak the
   * dialect?" but "did anything get worse since the report I saved last week?". An unusable baseline
   * stops the run with a clear message rather than silently comparing nothing — a comparison that means
   * nothing is worse than no comparison, because it looks like evidence.
   */
  let baselineComparison: BaselineComparison | undefined;
  if (options.baseline) {
    baselineComparison = compareToBaseline(readBaseline(resolve(options.baseline)), {
      assertions,
      verdict,
      // The mode travels with the comparison: a mock baseline and a live run describe different
      // endpoints, and BUGHUNT B7 asks for that line to be checked rather than assumed.
      mode: mockMode ? 'mock' : 'live',
    });
  }

  const collected: ReportEnvelope = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    tool: { name: TOOL_NAME, version: VERSION },
    generatedAt: new Date().toISOString(),
    model: config.model,
    endpoint: {
      display: decision.normalizedUrl,
      normalized: decision.normalizedUrl,
      class: decision.class,
      notes: [...decision.notes, ...warnings],
    },
    mode: mockMode ? 'mock' : 'live',
    verdict,
    scenarios: results,
    assertions: suppressedFixIds.length === 0 ? assertions : assertions.map(withoutSuppressedFixId),
    /*
     * Scope-2 / B2: a 5xx is an operational failure. Advice about mounting the Responses route,
     * normalising the base URL or the error envelope points the operator at the wrong thing when
     * the endpoint (or its upstream) simply failed, so those hints are withheld whenever a 5xx came
     * back. B1 goes further: a refused run recommends nothing at all, because every hint is derived
     * from a judgement this run did not reach. P0-2.2 adds "no HTTP response arrived": reachability
     * is not a protocol finding either, so the same hints are withheld. The list itself is built
     * once, above, from the structured facts.
     */
    /*
     * 0.2 (DB-005): the connection-layer advice is listed first, because when
     * every recorded failure happened below HTTP it is the only advice that fits
     * — and the protocol hints an unreached fact withdraws must not reappear
     * beside it. The two lists cannot overlap: the connection entries are
     * reachable through their facts alone, and nothing in CHECK_REGISTRY points
     * at them.
     */
    fixes:
      verdict.finalState === 'refused'
        ? []
        : [...connectionAdvice(facts), ...fixesForFailures(failedIds, [], suppressedFixIds)],
    scope,
    counters: {
      requests: runner.stats.requests,
      maxRequests: config.limits.maxRequests,
      timeouts: runner.stats.timeouts,
      skippedScenarios: results.filter((result) => result.status === 'skipped').length,
    },
    rawSnippets: config.includeRawSnippets ? collectRawSnippets(captures) : undefined,
    baseline: baselineComparison,
  };

  // T2 choke point: the envelope is complete here and every renderer below is
  // fed the redacted copy, so all four formats inherit the guarantee by
  // construction. `--include-raw-snippets` had already been redacted inside the
  // runner; the assertion text, endpoint notes and smoke `configDir` had not.
  const envelope = redactEnvelope(collected, redactor);

  const formats: OutputFormat[] = config.formats.length > 0 ? config.formats : ['terminal'];
  // JSON mode means what it says on stdout: when `json` is the only requested format, stdout carries
  // exactly that document, and the quiet summary below moves to stderr instead of trailing the JSON.
  const jsonOnly = formats.length === 1 && formats[0] === 'json';
  const terminalOptions = { width: process.stdout.columns, color: shouldUseColor(), verbose: Boolean(options.verbose) };
  let wrote = 0;
  for (const format of formats) {
    const content = renderReport(envelope, format, terminalOptions);
    if (format === 'terminal') {
      if (!config.quiet) process.stdout.write(content);
      continue;
    }
    if (config.outDir) {
      const dir = resolve(config.outDir);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, reportFileName(config.outBase, format));
      writeFileSync(target, content, 'utf8');
      wrote += 1;
      info(`wrote ${target}`);
    } else {
      // The report *is* the result: `--quiet` silences progress lines, not the document that was asked
      // for. The terminal rendering was handled above and is the only one `--quiet` suppresses —
      // dropping a requested JSON document because the run was quiet turned "give me the JSON" into no
      // output at all. (The branch is only reached for the machine-readable formats.)
      process.stdout.write(`\n${content}`);
    }
  }

  if (config.quiet) {
    const passed = assertions.filter((assertion) => assertion.status === 'pass').length;
    /*
     * DB-003: a restricted or partial run's level is a lower bound, and under `--quiet` this one
     * line is the whole report a CI reads. It used to print `codex-compat: RESPONSES-COMPATIBLE (…)`
     * with no marker at all — the same sentence a complete pass prints. The token and the condition
     * match the terminal rendering (`report/terminal.ts`), so one word greps the same in every
     * channel.
     */
    const partial = verdict.finalState !== 'refused' && verdict.incomplete ? ' · PARTIAL' : '';
    // In JSON mode this line is a diagnostic, not the result: it goes to stderr so that stdout stays
    // parseable as one document. CI reads the exit code, not this sentence.
    const sink = jsonOnly ? process.stderr : process.stdout;
    sink.write(
      `${TOOL_NAME}: ${verdict.level} (${passed}/${assertions.length} assertions, ` +
        `${runner.stats.requests}/${config.limits.maxRequests} requests${wrote > 0 ? `, ${wrote} report file(s)` : ''}` +
        `${baselineComparison ? `, baseline: ${baselineComparison.direction}` : ''})${partial}\n`,
    );
  }

  if (budgetExhausted) {
    fail(
      `the request budget of ${config.limits.maxRequests} ran out before every scenario finished; the report above covers a partial run`,
    );
  }

  /*
   * Exit-code contract, in precedence order:
   *   1 beats 2. A run that already established critical failures has decided
   *   something about the endpoint, even if the budget then ran out, and CI has
   *   to read that as "below the bar" rather than "could not decide". Only a run
   *   with nothing critical established is allowed to report 2.
   */
  /*
   * Fail closed first. If this run emitted an assertion id the registry does not
   * declare, the report describes the checker's own bug rather than the endpoint,
   * so it must never be read as a decided "below the bar". Exit 2 is the "could
   * not decide" code, and that is exactly what happened.
   */
  if (registry.unknown.length > 0) {
    fail('internal: this report carries assertion ids the registry does not declare, so no verdict is reported');
    return EXIT_UNUSABLE;
  }
  if (verdict.finalState === 'refused') {
    fail(
      `${verdict.refusal?.note ?? 'the run was refused'}` +
        ' The exit code is 2: this run measured no protocol behaviour, so there is no verdict to read.',
    );
    return EXIT_UNUSABLE;
  }
  if (verdict.criticalFailures.length > 0) return EXIT_BELOW_FLOOR;
  if (budgetExhausted) return EXIT_UNUSABLE;

  /*
   * A regression is a decided finding about the endpoint — "this used to work" — so it exits 1 like any
   * other decided-but-broken result. Two cases are deliberately exempt: runs on different rungs (a
   * smoke-tested baseline against a protocol-only run is a different measurement, not a regression), and
   * partial runs, where part of the diff is coverage rather than behaviour. Both stay undecided and the
   * report says why in `baseline.summary` instead of the exit code claiming a regression it cannot prove.
   */
  const baselineRegressed =
    baselineComparison !== undefined &&
    baselineComparison.comparable &&
    !verdict.incomplete &&
    (baselineComparison.direction === 'regressed' || baselineComparison.direction === 'mixed');
  if (baselineComparison && baselineRegressed) {
    fail(`compared to the baseline of ${baselineComparison.baselineGeneratedAt}: ${baselineComparison.summary}`);
    return EXIT_BELOW_FLOOR;
  }

  /*
   * Scope-3: a restricted (`--only`) or otherwise partial run measured part of the surface on
   * purpose. Its level is a lower bound, so by default it is not a decided pass — exit 2 says
   * "this run does not answer the question" instead of "the endpoint passed". A run that
   * established critical failures already returned 1 above, and a decided regression returned 1
   * just before this.
   */
  if (verdict.incomplete) {
    fail(
      `this run is partial (${verdict.completenessNote ?? 'no verdict was claimed for the whole surface'}), so no pass is ` +
        'reported: a restricted or partial run is triage evidence, and the ladder speaks about complete runs.' +
        (config.allowPartialExit0
          ? " --allow-partial-exit-0 was given, so the exit code follows this run's own level instead of 2; the report still says PARTIAL."
          : ''),
    );
    /*
     * DB-003: the escape hatch a CI that runs part of the surface on purpose can ask for. It moves
     * the code only — the sentence above still says PARTIAL, and a level below the floor still exits
     * 1, so the hatch cannot turn a failing partial run into a pass.
     */
    if (!config.allowPartialExit0) return EXIT_UNUSABLE;
    return verdictRank(verdict.level) >= verdictRank(floor) ? EXIT_OK : EXIT_BELOW_FLOOR;
  }

  return verdictRank(verdict.level) >= verdictRank(floor) ? EXIT_OK : EXIT_BELOW_FLOOR;
}

/* ------------------------------------------------------------------ */
/* check helpers                                                       */
/* ------------------------------------------------------------------ */

/** The shape the report carries for a CLI smoke attempt, once "maybe null" is ruled out. */
type CliSmoke = NonNullable<ReportScope['cliSmoke']>;

function buildScope(
  results: ScenarioResult[],
  decision: UrlPolicyDecision,
  warnings: string[],
  smoke: CliSmoke | null,
): ReportScope {
  const tested = results
    .filter((result) => result.status !== 'skipped')
    .map(
      (result) =>
        `${result.id} — ${result.title} (${result.assertions.length} assertion(s) over ${result.requests} request(s))`,
    );
  const notTested = [...NOT_TESTED_BASE];
  if (!(smoke?.attempted && smoke.ok)) notTested.push(NOT_TESTED_CLI_LINE);
  for (const result of results) {
    if (result.status === 'skipped' && result.skippedReason) {
      tested.push(`${result.id} — skipped: ${result.skippedReason}`);
    }
  }
  notTested.push(
    `Assertion ids that did not apply to this run are recorded as not-tested segments and are never counted as passes; ${warnings.length} configuration note(s) sit with the endpoint section.`,
  );
  return { tested, notTested, endpointType: endpointTypeLabel(decision.class), cliSmoke: smoke };
}

function collectRawSnippets(captures: HttpCapture[]): NonNullable<ReportEnvelope['rawSnippets']> {
  const out: NonNullable<ReportEnvelope['rawSnippets']> = [];
  captures.forEach((capture, index) => {
    if (capture.rawRequestSnippet) {
      out.push({
        id: `${capture.url}#${index}/request`,
        snippet: capture.rawRequestSnippet,
        warning: 'request body as sent, after redaction; it carries fixture content when the fixture carries any',
      });
    }
    if (capture.rawResponseSnippet) {
      out.push({
        id: `${capture.url}#${index}/response`,
        snippet: capture.rawResponseSnippet,
        warning: 'response body as received, after redaction; it may contain model output',
      });
    }
  });
  return out;
}

async function smokeAgainst(
  endpoint: string,
  model: string,
  apiKey: string | null,
  keepLogs: boolean,
): Promise<CliSmoke> {
  const probe = probeCodexCli();
  if (!probe.found) {
    warn(`--codex-smoke asked for a CLI session but ${probe.command} is not on PATH; the report records the attempt as unsuccessful`);
    return {
      attempted: false,
      ok: false,
      cliVersion: null,
      model,
      configDir: null,
      configDirKept: false,
      notes: probe.notes,
    };
  }
  const redactor = new Redactor();
  registerRedactionTargets(redactor, endpoint, apiKey ?? undefined);
  const outcome = await runCodexSmoke({ model, baseUrl: endpoint, apiKey, redactor, keepLogs });
  return {
    attempted: outcome.attempted,
    ok: outcome.ok,
    cliVersion: outcome.cliVersion,
    model: outcome.model,
    configDir: outcome.configDir,
    configDirKept: outcome.configDirKept,
    notes: outcome.notes,
  };
}

function printPlan(
  order: ScenarioId[],
  store: FixtureStore,
  config: { model: string; mock: string; baseUrl: string | null; limits: { maxRequests: number; timeoutMs: number } },
  notes: string[],
): number {
  const lines: string[] = [];
  let planned = 0;
  for (const id of order) {
    const selection = selectLiveTraces(scenarioDefinition(id), store.load(id).traces);
    if (!selection.ok) {
      lines.push(`  ${id}  SKIP — ${selection.reason}`);
      continue;
    }
    planned += selection.traces.length;
    lines.push(`  ${id}  ${selection.traces.length} request(s): ${selection.traces.map((trace) => trace.name).join(', ')}`);
  }
  process.stdout.write(
    `${TOOL_NAME} ${VERSION} — dry run, nothing was sent\n` +
      `  model:     ${config.model}\n` +
      `  mode:      ${config.mock === 'off' ? 'live endpoint' : `bundled fake server (${config.mock})`}\n` +
      // The URL the run would actually use, after the scheme is assumed and the display is
      // normalized — the point of a dry run is to see this before spending a request on it.
      `  url:       ${config.baseUrl ?? '(the bundled fake server, chosen at run time)'}\n` +
      `  budget:    ${planned} planned request(s), ${config.limits.maxRequests} allowed, ${config.limits.timeoutMs} ms timeout\n` +
      `  scenarios:\n${lines.join('\n')}\n`,
  );
  for (const note of notes) warn(note);
  if (planned > config.limits.maxRequests) {
    fail(
      `the plan needs ${planned} request(s) but --max-requests is ${config.limits.maxRequests}: short by ${planned - config.limits.maxRequests}; raise the budget or narrow the run with --only`,
    );
    // Exit 2, not 0: a dry run whose plan does not fit must not read as a
    // successful check in CI.
    return EXIT_UNUSABLE;
  }
  return EXIT_OK;
}

/* ------------------------------------------------------------------ */
/* mock                                                                */
/* ------------------------------------------------------------------ */

/** The address the `mock` command will bind, and whether that exposes it. */
export interface MockBindDecision {
  readonly host: string;
  /** True when a machine other than this one could connect to the fake endpoint. */
  readonly exposed: boolean;
}

/**
 * Resolve `--host` / `--bind` for the `mock` command.
 *
 * The fake endpoint replays traces and rejects the caller's own key, so it is not
 * a credential risk — it is a "who can watch what you are testing" risk, and the
 * default therefore stays loopback. `--bind` is accepted as a synonym because it
 * is the word most people reach for; passing both with different values is an
 * error rather than a silent precedence rule, because the two names cannot both
 * be what the operator meant.
 */
export function resolveMockBind(options: { host?: string; bind?: string }): MockBindDecision {
  if (options.host !== undefined && options.bind !== undefined && options.host !== options.bind) {
    throw new ConfigError(`--host and --bind disagree ("${options.host}" vs "${options.bind}"); pass one of them`);
  }
  const host = options.bind ?? options.host ?? '127.0.0.1';
  return { host, exposed: !isLoopbackBind(host) };
}

/**
 * Parse a `--port` value for either command.
 *
 * Shared so `check` and `mock` cannot drift apart: a non-numeric or out-of-range
 * port is a configuration error, not a silently random bind — which matters most
 * for `check`, where the resulting address ends up in a sample report.
 */
function parsePort(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new ConfigError(`${flag} must be an integer between 0 and 65535 (got "${value}")`);
  }
  return port;
}

/**
 * Does this bind address stay on this machine?
 *
 * The classifier is the one the live path already uses, so "loopback" means a
 * single thing in this tool. Anything it rejects — a malformed address, an
 * interface name such as `eth0` — counts as exposed: when the answer is only
 * going to be printed as a warning, the safe direction is to speak up.
 */
function isLoopbackBind(host: string): boolean {
  const literal = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  try {
    return evaluateUrlPolicy(`http://${literal}:1`).class === 'localhost-http';
  } catch {
    return false;
  }
}

interface MockOptions {
  scenario: string;
  port?: string;
  host?: string;
  bind?: string;
  fixtures?: string;
  model?: string;
}

async function commandMock(options: MockOptions): Promise<number> {
  const requested = options.scenario;
  if (requested === 'off' || !(MOCK_SCENARIOS as readonly string[]).includes(requested)) {
    throw new ConfigError(
      `unknown --scenario "${requested}"; expected one of ${MOCK_SCENARIOS.filter((name) => name !== 'off').join('|')}`,
    );
  }
  const mode: MockScenarioName = requested as MockScenarioName;
  const bind = resolveMockBind(options);
  const store = FixtureStore.create(options.fixtures);
  const tracesByScenario = new Map<string, FixtureScenario[]>();
  for (const id of SCENARIOS) {
    const selection = selectLiveTraces(scenarioDefinition(id), store.load(id).traces);
    if (selection.ok) tracesByScenario.set(id, selection.traces);
  }
  const queues = buildQueues({ mode, tracesByScenario, order: [...SCENARIOS] });
  const mock = await MockEndpoint.start({
    mode,
    queues,
    port: parsePort(options.port, '--port'),
    host: bind.host,
  });
  if (bind.exposed) {
    // Loud on purpose: the default is loopback, so reaching this line means
    // somebody asked for an interface other machines can reach.
    warn(
      `the fake endpoint is binding ${bind.host}, not 127.0.0.1 — anything that can reach that address can watch the ` +
        "traces it replays. It never receives a real key (the mock rejects the caller's own key), but stop it when " +
        'you are done and do not leave it running on a shared network.',
    );
  }
  process.stdout.write(
    `${TOOL_NAME} mock endpoint (mode ${mode})\n` +
      `  base URL:  ${mock.baseUrl}/v1\n` +
      `  endpoint:  ${mock.baseUrl}/v1/responses\n` +
      `  meta:      ${mock.baseUrl}/v1/meta\n` +
      `  bind:      ${bind.host}\n` +
      `  model:     ${options.model ?? DEFAULT_MODEL}\n` +
      `  queued:    ${queues.map((queue) => `${queue.scenario}=${queue.responses.length - queue.cursor}`).join(' ')}\n` +
      `  stop:      Ctrl-C\n`,
  );
  await new Promise<void>((resolvePromise) => {
    const stop = (): void => {
      void mock.stop().then(() => resolvePromise());
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  const lines = mock.requestLog.map(
    (entry) => `${entry.scenario ?? '-'} ${entry.path} -> ${entry.status} (${entry.bytes} byte(s), ${entry.mode})`,
  );
  process.stdout.write(`\nrequests served (${lines.length}):\n${lines.length > 0 ? `  ${lines.join('\n  ')}\n` : ''}`);
  return EXIT_OK;
}

/* ------------------------------------------------------------------ */
/* codex-smoke                                                         */
/* ------------------------------------------------------------------ */

interface SmokeOptions {
  baseUrl?: string;
  model?: string;
  apiKeyEnv?: string;
  timeout?: string;
  out?: string;
  detect?: boolean;
  keepLogs?: boolean;
  /** Operator explicitly confirmed a private-network (non-loopback) target. */
  allowPrivate?: boolean;
  /** Operator explicitly confirmed a third-party (public) target. */
  allowRemote?: boolean;
}

/** The probe block both `codex-smoke` paths print before they do anything else. */
function printProbeBlock(probe: ReturnType<typeof probeCodexCli>): void {
  process.stdout.write(
    `${TOOL_NAME} codex-smoke\n` +
      `  command:   ${probe.command}\n` +
      `  found:     ${probe.found ? 'yes' : 'no'}\n` +
      `  version:   ${probe.version ?? 'unknown'}\n` +
      `  drivable:  ${probe.drivable ? 'yes' : 'no'}\n`,
  );
  for (const note of probe.notes) warn(note);
}

async function commandCodexSmoke(options: SmokeOptions): Promise<number> {
  if (options.detect) {
    const detectProbe = probeCodexCli();
    printProbeBlock(detectProbe);
    if (!detectProbe.found) {
      fail('the Codex CLI is not installed or not on PATH');
      // The remediation goes to stderr with the error it belongs to: `info` writes to
      // stdout, where it would be lost the moment anyone redirects the report stream.
      warn('the Codex CLI is not installed; install it with `npm i -g @openai/codex` (https://github.com/openai/codex) and rerun this command');
      return EXIT_UNUSABLE;
    }
    if (!detectProbe.drivable) {
      fail('the installed CLI does not expose the subcommand shape this probe understands; refusing to guess flags');
      return EXIT_UNUSABLE;
    }
    info(
      'probe only: --detect reads `codex --version` and its help text and nothing else, so nothing was configured, ' +
        'installed or written — rerun without --detect to drive one real session',
    );
    return EXIT_OK;
  }

  if (!options.baseUrl) {
    throw new ConfigError('--base-url is required: the smoke test needs an endpoint to point the CLI at');
  }

  /*
   * 0.1.6, four-way audit (6.3): `check` guarded its endpoint with the URL policy
   * but this command did not, so `codex-smoke --base-url <anything>` handed the
   * Codex CLI — and the operator's API key with it — to a host that `check` would
   * have refused for want of `--allow-remote` or `--allow-private`.
   *
   * The classifier now runs here, and it runs *before* the CLI is looked for: the
   * refusal is a property of the URL and nothing else. A machine without `codex`
   * installed must not be able to mask it, and a test on such a machine must still
   * be able to exercise the gate.
   */
  const config = buildConfig({
    baseUrl: options.baseUrl,
    model: options.model,
    apiKeyEnv: options.apiKeyEnv,
    timeout: numberOption(options.timeout),
    allowRemote: options.allowRemote,
    allowPrivate: options.allowPrivate,
    quiet: true,
    env: process.env,
  });
  const decision = config.urlDecision;
  for (const note of decision?.notes ?? []) warn(note);
  if (decision?.requiresConfirmation) {
    // Exit 2: nothing was decided about any endpoint, the operator simply has not
    // vouched for this one yet.
    throw new ConfigError(
      `refusing to point the Codex CLI at ${decision.normalizedUrl}: it is a ${decision.class.replace(/-/g, ' ')} endpoint. ${decision.notes.join(' ')}`,
    );
  }

  const probe = probeCodexCli();
  printProbeBlock(probe);
  if (!probe.found) {
    fail('the Codex CLI is not installed or not on PATH');
    warn('the Codex CLI is not installed; install it with `npm i -g @openai/codex` (https://github.com/openai/codex) and rerun this command');
    return EXIT_UNUSABLE;
  }
  if (!probe.drivable) {
    fail('the installed CLI does not expose the subcommand shape this probe understands; refusing to guess flags');
    return EXIT_UNUSABLE;
  }
  const redactor = new Redactor();
  if (config.apiKey) redactor.addLiteral(config.apiKey);
  const outcome = await runCodexSmoke({
    model: config.model,
    baseUrl: config.baseUrl as string,
    apiKey: config.apiKey,
    redactor,
    keepLogs: options.keepLogs === true,
  });
  process.stdout.write(
    `  attempted: ${outcome.attempted ? 'yes' : 'no'}\n` +
      `  success:   ${outcome.ok ? 'yes' : 'no'}\n` +
      `  config dir:${outcome.configDir === null ? ' not created' : ` ${outcome.configDir} (${outcome.configDirKept ? 'kept' : 'deleted after the run'})`}\n`,
  );
  if (outcome.configDirKept && outcome.configDir !== null) {
    // Only the basename goes into the report; the absolute path (which carries the user
    // name) is printed here, on the operator's own terminal, and nowhere else.
    info(`the throwaway CODEX_HOME ${outcome.configDir} is under the system temp directory (--keep-logs); delete it yourself when done`);
  }
  for (const note of outcome.notes) warn(note);
  if (outcome.stdout) info(`CLI stdout:\n${outcome.stdout}`);
  if (outcome.stderr) info(`CLI stderr:\n${outcome.stderr}`);
  if (options.out) {
    const target = resolve(options.out);
    writeFileSync(target, `${JSON.stringify(outcome, null, 2)}\n`, 'utf8');
    info(`wrote ${target}`);
  }
  return outcome.attempted && outcome.ok ? EXIT_OK : EXIT_UNUSABLE;
}

/* ------------------------------------------------------------------ */
/* fixes listing                                                       */
/* ------------------------------------------------------------------ */

function commandFixes(): number {
  for (const fix of allFixes()) {
    process.stdout.write(
      `${fix.id}\n  ${fix.title}\n  confidence: ${fix.confidence}\n` +
        `  applies to: ${fix.appliesTo.join(', ') || '—'}\n  triggered by: ${fix.triggeredBy.join(', ') || '—'}\n\n`,
    );
  }
  /*
   * The connection-layer entries are listed here rather than added to `allFixes()`: the registry contract
   * (`tests/registry.test.ts`) requires every entry of that list to be reachable from a check, and
   * `docs/fixes.md` documents exactly those 18 (`tests/docs.test.ts`). These three advise about reaching the
   * endpoint instead of about what it speaks, and they are picked by the failure layer, not by a check id —
   * so they are printed with the fact ids that trigger them and with their layer made explicit.
   */
  process.stdout.write('— advice about the connection layer, not about the protocol —\n\n');
  for (const fix of connectionFixIndex()) {
    process.stdout.write(
      `${fix.id}\n  ${fix.title}\n  confidence: ${fix.confidence} · layer: ${fix.layer}\n` +
        `  applies to: ${fix.appliesTo.join(', ') || '—'}\n  triggered by: ${fix.triggeredByFacts.join(', ') || '—'}\n\n`,
    );
  }
  return EXIT_OK;
}

/* ------------------------------------------------------------------ */
/* doctor                                                              */
/* ------------------------------------------------------------------ */

interface DoctorOptions {
  config?: string;
}

/**
 * The offline half of the tool: read the operator's existing Codex config and say what
 * it would do. Nothing here touches the network or a key value — a doctor that phoned
 * home would be a worse diagnostic than the file it describes.
 */
function commandDoctor(options: DoctorOptions): number {
  const { path, source } = resolveDoctorConfigPath(options.config);
  const report = buildDoctorReport(path, source);
  process.stdout.write(`${formatDoctorReport(report)}\n`);
  return doctorExitCode(report);
}

/* ------------------------------------------------------------------ */
/* gui                                                                 */
/* ------------------------------------------------------------------ */

/** The port the GUI binds when nobody says otherwise: memorable, and rarely taken. */
const GUI_DEFAULT_PORT = '4517';

interface GuiOptions {
  port?: string;
  open?: boolean;
}

/**
 * Where the GUI server lives, in both shipped layouts:
 *  - published package: `dist/gui/server.js`, written by `npm run build:gui-server`.
 *    The tarball carries no `src/` and no `scripts/`, so this is the only entry that works;
 *  - a checkout: `scripts/gui-run.mjs`, started through the dev-only `tsx` loader. The
 *    loader is a devDependency and is deliberately NOT used when the bundle exists.
 */
function resolveGuiServer(): { command: string; args: string[] } | null {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const bundled = join(here, 'gui', 'server.js');
  if (existsSync(bundled)) return { command: process.execPath, args: [bundled] };
  const script = join(resolve(here, '..'), 'scripts', 'gui-run.mjs');
  if (existsSync(script)) return { command: process.execPath, args: ['--import', 'tsx', script] };
  return null;
}

/** `--open`: the same three commands every tool uses, and nothing is awaited. */
function openInBrowser(url: string): void {
  const command = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    spawn(command, args, { detached: true, stdio: 'ignore' }).unref();
  } catch {
    // Opening a browser is a convenience: if the platform has no opener, the printed
    // address is still the deliverable.
  }
}

/**
 * `codex-compat gui`: start the local page on 127.0.0.1 and print its address.
 *
 * The server is a separate process on purpose — it is the same process `npm run gui`
 * starts, so the checkout and the published package run identical code. It binds the
 * loopback interface only, sends nothing anywhere, and keeps a typed-in key in memory
 * for the lifetime of the run it belongs to.
 */
async function commandGui(options: GuiOptions): Promise<number> {
  const port = options.port ?? GUI_DEFAULT_PORT;
  if (!/^\d+$/.test(port) || Number(port) > 65535) {
    fail(`--port 需要一个 0-65535 的端口号（0 表示让系统挑一个），收到 ${port}`);
    return EXIT_UNUSABLE;
  }
  const server = resolveGuiServer();
  if (server === null) {
    fail(
      'GUI 服务端入口不存在。发布包应当带 dist/gui/server.js（由 npm run build:gui-server 生成）；' +
        '源码检出应当带 scripts/gui-run.mjs。',
    );
    return EXIT_UNUSABLE;
  }

  info('本地页面只绑定 127.0.0.1，不发遥测；输入的 Key 只在内存里交给本次运行的子进程。');
  const child = spawn(server.command, [...server.args, '--port', port], { stdio: ['ignore', 'pipe', 'inherit'] });

  let announced = false;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    process.stdout.write(chunk);
    if (announced) return;
    const match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(chunk);
    if (match === null) return;
    announced = true;
    if (options.open === true) openInBrowser(match[0]);
  });

  // Ctrl+C reaches the child through the terminal's process group as well; this handler
  // exists so the parent waits for the child instead of racing it out of the terminal.
  const forward = (): void => {
    child.kill('SIGINT');
  };
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  const code = await new Promise<number | null>((settle) => {
    child.on('exit', (exitCode) => settle(exitCode));
  });
  process.off('SIGINT', forward);
  process.off('SIGTERM', forward);
  // A signal leaves no exit code; Ctrl+C after a served session is a normal stop, not a
  // failure, and reporting it as one would make Ctrl+C look like a crash.
  return code === null ? EXIT_OK : code;
}

/* ------------------------------------------------------------------ */
/* gateway (0.5)                                                       */
/* ------------------------------------------------------------------ */

const GATEWAY_DEFAULT_PORT = '4570';

interface GatewayCliOptions {
  port?: string;
  routes?: string;
  upstreamUrl?: string;
  upstreamProtocol?: string;
  model?: string[];
  upstreamModel?: string;
  alias?: string[];
  keyEnv?: string;
  defaultModel?: string;
  anthropicVersion?: string;
  timeoutMs?: string;
  allowRemote?: boolean;
  allowPrivate?: boolean;
}

function collectOption(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function gatewayRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseGatewayRoute(value: unknown): GatewayRoute | string {
  if (!gatewayRecord(value)) return 'each route must be a JSON object';
  const model = value['model'];
  const upstreamUrl = value['upstreamUrl'];
  const protocol = value['protocol'];
  const upstreamModel = value['upstreamModel'];
  if (typeof model !== 'string' || model.length === 0) return 'route.model must be a non-empty string';
  if (typeof upstreamUrl !== 'string' || upstreamUrl.length === 0) return `route ${model}: upstreamUrl must be a non-empty string`;
  if (protocol !== 'anthropic-messages' && protocol !== 'openai-responses' && protocol !== 'openai-chat-completions') {
    return `route ${model}: protocol must be "anthropic-messages", "openai-responses" or "openai-chat-completions"`;
  }
  if (typeof upstreamModel !== 'string' || upstreamModel.length === 0) return `route ${model}: upstreamModel must be a non-empty string`;
  const keyEnv = value['keyEnv'];
  if (keyEnv !== undefined && typeof keyEnv !== 'string') return `route ${model}: keyEnv must be a string`;
  const route: GatewayRoute = { model, upstreamUrl, protocol, upstreamModel };
  if (typeof keyEnv === 'string' && keyEnv.length > 0) route.keyEnv = keyEnv;
  return route;
}

function parseGatewayRoutes(raw: string): GatewayRoute[] | string {
  let text = raw.trim();
  if (!text.startsWith('[')) {
    try {
      text = readFileSync(resolve(raw), 'utf8');
    } catch {
      return `cannot read --routes file: ${raw}`;
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return '--routes is neither a JSON array nor a readable JSON file';
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return '--routes must be a non-empty JSON array';
  const routes: GatewayRoute[] = [];
  for (const item of parsed) {
    const route = parseGatewayRoute(item);
    if (typeof route === 'string') return route;
    routes.push(route);
  }
  return routes;
}

function parseGatewayAliases(values: string[] | undefined): Record<string, string> | string {
  const aliases: Record<string, string> = {};
  for (const value of values ?? []) {
    const eq = value.indexOf('=');
    if (eq <= 0 || eq === value.length - 1) return `--alias must be alias=model, got: ${value}`;
    aliases[value.slice(0, eq).trim()] = value.slice(eq + 1).trim();
  }
  return aliases;
}

function buildGatewayRoutesFromFlags(options: GatewayCliOptions): GatewayRoute[] | string {
  if (options.upstreamUrl === undefined || options.upstreamUrl.length === 0) {
    return 'gateway needs a route: pass --routes <file|json> or --upstream-url with --model';
  }
  if (
    options.upstreamProtocol !== 'anthropic-messages' &&
    options.upstreamProtocol !== 'openai-responses' &&
    options.upstreamProtocol !== 'openai-chat-completions'
  ) {
    return '--upstream-protocol must be "anthropic-messages", "openai-responses" or "openai-chat-completions"';
  }
  const models = (options.model ?? []).flatMap((m) => m.split(',')).map((m) => m.trim()).filter((m) => m.length > 0);
  if (models.length === 0) return 'gateway needs at least one --model';
  const routes: GatewayRoute[] = [];
  for (const model of models) {
    const route: GatewayRoute = {
      model,
      upstreamUrl: options.upstreamUrl,
      protocol: options.upstreamProtocol,
      upstreamModel: options.upstreamModel !== undefined && options.upstreamModel.length > 0 ? options.upstreamModel : model,
    };
    if (options.keyEnv !== undefined && options.keyEnv.length > 0) route.keyEnv = options.keyEnv;
    routes.push(route);
  }
  return routes;
}

async function commandGateway(options: GatewayCliOptions): Promise<number> {
  const portText = options.port ?? GATEWAY_DEFAULT_PORT;
  if (!/^\d+$/.test(portText) || Number(portText) > 65535) {
    fail(`--port must be an integer in 0-65535, got: ${portText}`);
    return EXIT_UNUSABLE;
  }
  const routesResult = options.routes !== undefined ? parseGatewayRoutes(options.routes) : buildGatewayRoutesFromFlags(options);
  if (typeof routesResult === 'string') {
    fail(routesResult);
    return EXIT_UNUSABLE;
  }
  const aliasesResult = parseGatewayAliases(options.alias);
  if (typeof aliasesResult === 'string') {
    fail(aliasesResult);
    return EXIT_UNUSABLE;
  }
  const aliasTargets = Object.values(aliasesResult);
  for (const target of aliasTargets) {
    if (!routesResult.some((route) => route.model === target)) {
      fail(`--alias target has no route: ${target}`);
      return EXIT_UNUSABLE;
    }
  }
  let timeoutMs: number | undefined;
  if (options.timeoutMs !== undefined) {
    timeoutMs = Number(options.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      fail(`--timeout-ms must be a positive number, got: ${options.timeoutMs}`);
      return EXIT_UNUSABLE;
    }
  }
  for (const route of routesResult) {
    try {
      evaluateUrlPolicy(route.upstreamUrl, { allowRemote: options.allowRemote === true, allowPrivate: options.allowPrivate === true });
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
      return EXIT_UNUSABLE;
    }
  }
  const defaultModel = options.defaultModel ?? routesResult[0]?.model ?? '';
  if (!routesResult.some((route) => route.model === defaultModel)) {
    fail(`--default-model has no route: ${defaultModel}`);
    return EXIT_UNUSABLE;
  }

  let handle;
  try {
    handle = await createGateway({
      port: Number(portText),
      defaultModel,
      routes: routesResult,
      aliases: aliasesResult,
      anthropicVersion: options.anthropicVersion,
      upstreamTimeoutMs: timeoutMs,
      log: (line) => process.stderr.write(`${line}\n`),
    });
  } catch (err) {
    fail(`gateway could not start: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT_UNUSABLE;
  }

  process.stdout.write(`codex-compat gateway listening on ${handle.url}\n`);
  process.stdout.write(`  entry Anthropic Messages : ${handle.url}/v1/messages\n`);
  process.stdout.write(`  entry OpenAI Responses   : ${handle.url}/v1/responses\n`);
  for (const route of routesResult) {
    process.stdout.write(`  route ${route.model} -> ${route.protocol} (upstream model ${route.upstreamModel})\n`);
  }
  // R3-B4: a short credential cannot be replaced without colliding with ordinary
  // prose, so responses containing it are withheld. Say so at startup, once per
  // variable, instead of letting the first such response look like a broken upstream.
  const warned = new Set<string>();
  for (const route of routesResult) {
    if (route.keyEnv === undefined || warned.has(route.keyEnv)) continue;
    warned.add(route.keyEnv);
    const value = process.env[route.keyEnv]?.trim() ?? '';
    if (value.length > 0 && value.length < MIN_SCRUBBABLE_SECRET) {
      process.stdout.write(
        `  warning: ${route.keyEnv} is shorter than ${MIN_SCRUBBABLE_SECRET} characters; any response that contains it is withheld instead of redacted\n`,
      );
    }
  }
  process.stdout.write('  loopback only; Ctrl+C to stop.\n');

  await new Promise<void>((settle) => {
    const stop = (): void => settle();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  await handle.close();
  return EXIT_OK;
}

/* ------------------------------------------------------------------ */
/* wiring                                                              */
/* ------------------------------------------------------------------ */

function buildProgram(): Command {
  const program = new Command();
  program
    .name(TOOL_NAME)
    .description(
      'Check whether an OpenAI Responses API endpoint speaks the dialect the Codex CLI needs.\n' +
        'Third-party tool. Not affiliated with OpenAI.',
    )
    .version(VERSION, '-v, --version')
    // WKBD P2: commander's default parse-error exit code is 1, which this tool
    // reserves for "the endpoint was judged and is below the floor". Converting
    // the throw into our own exit code keeps a typo in CI from reading as a
    // compatibility finding. --help/--version still exit 0 (see `main`).
    .exitOverride()
    .showHelpAfterError(true)
    .showSuggestionAfterError(true)
    .configureHelp({ sortSubcommands: true });

  program.addHelpText(
    'after',
    `
Examples:
  $ codex-compat check --base-url https://gateway.example.com/v1 --allow-remote
  $ codex-compat check --mock pass --format json | jq .verdict.level
  $ codex-compat check --base-url https://gateway.example.com/v1 --only a --dry-run
  $ codex-compat doctor --config ~/.codex/config.toml`,
  );

  program
    .command('check', { isDefault: true })
    .description('run the protocol scenarios against an endpoint and write a compatibility report')
    .option('--base-url <url>', 'Responses API base URL; the /responses path is appended when missing')
    .option('--model <name>', `model to request (default ${DEFAULT_MODEL})`)
    .option(
      '--mock <scenario>',
      'use the bundled fake endpoint instead: pass, fail-missing-events, fail-no-tools, fail-bad-stream, fail-http, fail-streaming-continuation, or off (pass is used when no --base-url is given); any other name is refused with exit 2',
    )
    .option('--port <n>', 'port for the bundled fake endpoint, so a sample report can quote a stable address (default: a free one)')
    .option(
      '--format <formats>',
      'terminal, md, html or json; repeatable and comma-separated both work (default terminal)',
      (value: string, previous: string[] | undefined) => (previous ?? []).concat(value.split(',')),
    )
    .option('--out <dir>', 'write the non-terminal formats into this directory')
    .option('--out-base <name>', 'base file name for written reports')
    .option('--fixtures <dir>', 'directory holding the fixture files')
    .option('--only <scenario>', 'run a single scenario: a, b, c, d or e')
    .option('--api-key-env <name>', 'environment variable holding the key (a key is never passed as an argument)')
    .option('--max-requests <n>', 'request budget for this run, up to the hard ceiling of 64 (default 8)')
    .option('--timeout <ms>', 'overall deadline for one exchange, headers and body included (default 30000, ceiling 300000)')
    .option('--idle-timeout <ms>', 'give up when no response data arrives for this long (default 30000, ceiling 300000)')
    .option('--max-response-bytes <n>', 'reject responses larger than this (default 2 MiB)')
    .option('--include-raw-snippets', 'attach redacted request and response snippets to the report')
    .option('--allow-private', 'allow a private-network (non-loopback) endpoint')
    .option('--allow-remote', 'allow a public endpoint')
    .option('--min-level <level>', 'exit 1 when the verdict is below this level (default RESPONSES-COMPATIBLE)')
    .option('--baseline <file>', 'compare this run against an earlier JSON report and exit 1 on a regression')
    .option('--codex-smoke', 'also drive one real Codex CLI session and fold it into the verdict (cannot be combined with --mock)')
    .option('--keep-logs', "keep a smoke run's throwaway CODEX_HOME for inspection instead of deleting it")
    .option('--dry-run', 'print what would be sent, then stop')
    .option('--verbose', 'print every assertion, not just failures and warnings')
    .option(
      '--allow-partial-exit-0',
      'exit 0 for a restricted (--only) or otherwise partial run that passed, for a CI that runs part of the surface on purpose; the report still says PARTIAL, and a level below the floor still exits 1',
    )
    .option('--quiet', 'print one summary line instead of the full report')
    .action(async (options: CheckOptions) => {
      process.exitCode = await commandCheck(options);
    });

  program
    .command('mock')
    .description('serve the bundled fake Responses endpoint for manual testing')
    .option('--scenario <scenario>', 'behaviour to serve: pass, fail-missing-events, fail-no-tools, fail-bad-stream, fail-http', 'pass')
    .option('--port <n>', 'port to listen on (0 picks a free one)')
    .option('--host <host>', 'interface to bind (default 127.0.0.1; anything else exposes the fake endpoint)')
    .option('--bind <host>', 'synonym for --host; 0.0.0.0 exposes the fake endpoint to your network')
    .option('--fixtures <dir>', 'directory holding the fixture files')
    .option('--model <name>', `model name to advertise (default ${DEFAULT_MODEL})`)
    .action(async (options: MockOptions) => {
      process.exitCode = await commandMock(options);
    });

  program
    .command('codex-smoke')
    .description('drive one real Codex CLI session against an endpoint (experimental; needs `codex` already installed — this tool never installs or upgrades it)')
    .option('--detect', 'only probe for the Codex CLI and report; sends nothing and needs no --base-url')
    .option('--base-url <url>', 'endpoint to point the CLI at (required)')
    .option('--model <name>', `model to request (default ${DEFAULT_MODEL})`)
    .option('--api-key-env <name>', 'environment variable holding the key')
    .option('--timeout <ms>', 'timeout for the CLI run in milliseconds')
    .option('--keep-logs', "keep the throwaway CODEX_HOME for inspection instead of deleting it")
    .option('--out <file>', 'write the outcome as JSON to this file')
    // The smoke path drives the real CLI at this endpoint, so it goes through the
    // same consent gate `check` uses (0.1.6, four-way audit 6.3).
    .option('--allow-private', 'allow a private-network (non-loopback) endpoint')
    .option('--allow-remote', 'allow a public endpoint')
    .action(async (options: SmokeOptions) => {
      process.exitCode = await commandCodexSmoke(options);
    });

  program
    .command('fixes')
    .description('list every fix this tool knows how to recommend')
    .action(() => {
      process.exitCode = commandFixes();
    });

  program
    .command('gui')
    .description(
      'start the local page (127.0.0.1 only) and print its address: first flow, run progress, result, workspace — no telemetry, no key on disk',
    )
    .option('--port <port>', `port to bind (default ${GUI_DEFAULT_PORT}); if it is taken, a free one is used and printed`)
    .option('--open', 'open the printed address in the default browser')
    .action(async (options: GuiOptions) => {
      process.exitCode = await commandGui(options);
    });

  program
    .command('gateway')
    .description(
      'local protocol gateway on 127.0.0.1: /v1/messages (Anthropic Messages), /v1/responses (OpenAI Responses) and /v1/chat/completions (OpenAI Chat Completions), routed per model to an upstream',
    )
    .option('--port <port>', `port to bind (default ${GATEWAY_DEFAULT_PORT}); 0 picks a free port`)
    .option('--routes <file|json>', 'gateway routes as a JSON array or a JSON file: [{model, upstreamUrl, protocol, upstreamModel, keyEnv?}]')
    .option('--upstream-url <url>', 'upstream base URL (flag mode for one shared upstream)')
    .option('--upstream-protocol <protocol>', 'upstream protocol: anthropic-messages | openai-responses | openai-chat-completions (flag mode)')
    .option('--model <model>', 'inbound model to accept, comma-separated or repeated (flag mode)', collectOption, [])
    .option('--upstream-model <name>', 'model name sent upstream (flag mode; default: the inbound model)')
    .option('--alias <alias=model>', 'map an inbound alias to a configured route model', collectOption, [])
    .option(
      '--key-env <name>',
      `environment variable holding the upstream key (flag mode; default: forward the inbound key). A key shorter than ${MIN_SCRUBBABLE_SECRET} characters cannot be redacted without touching ordinary text: it is withheld with a warning instead`,
    )
    .option('--default-model <model>', 'model used when a request omits one (default: first route)')
    .option('--anthropic-version <version>', 'anthropic-version sent upstream when the inbound request has none')
    .option('--timeout-ms <ms>', 'upstream timeout in milliseconds')
    .option('--allow-remote', 'allow a public upstream host')
    .option('--allow-private', 'allow a private-network upstream host')
    .action(async (options: GatewayCliOptions) => {
      process.exitCode = await commandGateway(options);
    });

  program
    .command('doctor')
    .description(
      'offline check of a Codex CLI config file (~/.codex/config.toml): the base URL, the URL the CLI composes from it, wire_api, and whether the key variable is set — reads no key value and sends no request',
    )
    .option('--config <path>', 'config file to read (default: $CODEX_HOME/config.toml, else ~/.codex/config.toml)')
    .action((options: DoctorOptions) => {
      process.exitCode = commandDoctor(options);
    });

  return program;
}

async function main(argv: string[]): Promise<number> {
  assertNoPlaintextKey(argv);
  // Zero-config first run: no arguments replays the suite against the fake endpoint.
  const effective = argv.length === 0 ? ['check', '--mock', 'pass'] : argv;
  try {
    await buildProgram().parseAsync(effective, { from: 'user' });
  } catch (cause) {
    if (cause instanceof CommanderError) {
      // Commander already printed the error (stderr) or the help/version text
      // (stdout). Only the process status needs translating: 0 stays 0, every
      // parse refusal becomes "could not run" instead of "below the bar".
      const code = cause.exitCode === 0 ? EXIT_OK : EXIT_UNUSABLE;
      process.exitCode = code;
      return code;
    }
    throw cause;
  }
  return typeof process.exitCode === 'number' ? process.exitCode : EXIT_OK;
}

/**
 * Run only when this file *is* the process entry point. Without the guard,
 * importing the module (tests, programmatic embedding, `import('./cli.js')`)
 * would execute a full check run against whatever argv the importer happens to
 * have — and `commander` would then call process.exit on a parse error, killing
 * the host process.
 *
 * The comparison has to survive being started through a link. npm installs
 * `node_modules/.bin/codex-compat` as a **symlink** to this file; the shell hands
 * the *link* path to Node as argv[1], while Node resolves this module's own URL
 * through that link. Comparing the two as plain paths therefore says "not the
 * entry point", main never runs, and `npx codex-compat-cli check --mock pass`
 * exits 0 printing nothing at all — version 0.1.0 shipped exactly that on Linux.
 * Comparing realpaths is what makes the `npx` link behave like `node dist/cli.js`.
 */
function invokedAsEntryPoint(entry: string | undefined, moduleUrl: string): boolean {
  if (entry === undefined) return false;
  const self = fileURLToPath(moduleUrl);
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    // A path that cannot be resolved still gets the plain comparison, which is what
    // this check did before links were considered at all.
    return resolve(entry) === resolve(self);
  }
}

if (invokedAsEntryPoint(process.argv[1], import.meta.url)) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((cause: unknown) => {
      if (
        cause instanceof ConfigError ||
        cause instanceof UrlPolicyError ||
        cause instanceof FixtureError ||
        cause instanceof BaselineError
      ) {
        fail(cause.message);
      } else if (cause instanceof Error) {
        fail(`unexpected failure: ${cause.message}`);
        if (process.env.CODEX_COMPAT_DEBUG) process.stderr.write(`${cause.stack ?? ''}\n`);
      } else {
        fail(`unexpected failure: ${String(cause)}`);
      }
      process.exitCode = EXIT_UNUSABLE;
    });
}

export { buildProgram, main, EXIT_OK, EXIT_BELOW_FLOOR, EXIT_UNUSABLE };
