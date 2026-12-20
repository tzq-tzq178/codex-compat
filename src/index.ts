/**
 * Library entry point.
 *
 * The CLI is the product, but nothing in it is more than a function of these
 * pieces, so they are exported as well: an embedder can drive the same
 * pipeline, and a report can be produced from a plain object graph without
 * spawning a process. `dist/index.js` is what `package.json` advertises as
 * `main`, so this file has to exist for the package to be importable at all.
 *
 * Nothing here touches the network, the filesystem, or `process.argv` at import
 * time — the CLI's entry-point side effects stay inside `cli.ts`.
 */

export {
  DEFAULT_MODEL,
  DEFAULT_RESPONSES_PATH,
  FIXTURE_SCHEMA_VERSION,
  KEY_ENV_CANDIDATES,
  REPORT_SCHEMA_VERSION,
  SCENARIOS,
  TARGET_PROTOCOL,
  TOOL_NAME,
  VERSION,
} from './constants.js';
export type { ScenarioId } from './constants.js';

export {
  ConfigError,
  FORBIDDEN_KEY_FLAGS,
  MOCK_SCENARIOS,
  assertNoPlaintextKey,
  buildConfig,
  parseFormats,
  resolveApiKey,
} from './config.js';
export type { BuildConfigInput, Config, KeyResolution, MockScenarioName } from './config.js';

export { FixtureError, FixtureStore } from './fixtures.js';
export { allFixes, fixesForFailures } from './fixes.js';
export { MockEndpoint, buildQueues, sliceBytes } from './mock/server.js';
export type { MockServerOptions, ScenarioQueue } from './mock/server.js';
export { redactEnvelope, renderHtml, renderJson, renderMarkdown, renderReport, renderTerminal, reportFileName } from './report/index.js';
export { BaselineError, baselineHeadline, compareToBaseline, readBaseline } from './report/index.js';
export type { BaselineReport } from './report/index.js';
export type { TerminalOptions } from './report/index.js';
export { Runner, RunnerError } from './runner.js';
export { BUDGET_STOP_PREFIX, runScenario, scenarioDefinition, selectLiveTraces } from './scenarios.js';
export type { ScenarioContext } from './scenarios.js';
export { ABSOLUTE_LIMITS, BudgetExceededError, DEFAULT_LIMITS, RequestBudget, clampLimit } from './security/limits.js';
export type { Limits } from './security/limits.js';
export { PLACEHOLDER, Redactor, maskValue } from './security/redact.js';
export type { RedactedHeaders, RedactorOptions } from './security/redact.js';
export { UrlPolicyError, endpointTypeLabel, evaluateUrlPolicy, isPrivateNetworkAddress, normalizeBaseUrl } from './security/url-policy.js';
export type { UrlPolicyOptions } from './security/url-policy.js';
export { SseParser, looksLikeJson, parseSseString } from './sse.js';
export { AssertionCollector, checkRegistryIntegrity } from './validators/assert.js';
export { CHECK_REGISTRY } from './validators/registry.js';
export {
  OPTIONAL_INTERMEDIATE_EVENT_TYPES,
  TERMINAL_EVENT_TYPES,
  isKnownEventType,
  parseFunctionCallItem,
  parseResponseEnvelope,
  safeJsonParse,
} from './validators/schemas.js';
export {
  analyzeStream,
  classifyTerminal,
  extractMessageText,
  extractOutputText,
  isTerminalType,
} from './validators/state.js';
export type { DecodedEvent, StreamFacts, TerminalOutcome, ToolCallAccumulator } from './validators/state.js';
export { PROTOCOL_CEILING_NOTE, compareVerdicts, computeCoverage, computeVerdict, verdictRank } from './verdict.js';
export type { Coverage, VerdictInput } from './verdict.js';
export { probeCodexCli, runCodexSmoke } from './codex-smoke/index.js';
export type { CodexProbe } from './codex-smoke/index.js';

export type {
  AppliesTo,
  AssertionResult,
  BaselineAssertionChange,
  BaselineChangeKind,
  BaselineComparison,
  Confidence,
  FixRecommendation,
  FixtureFile,
  FixtureScenario,
  HttpCapture,
  Level,
  OutputFormat,
  RawSnippet,
  ReportEnvelope,
  ReportScope,
  ScenarioModeResult,
  ScenarioResult,
  SseFrame,
  SseParseIssue,
  Status,
  UrlClass,
  UrlPolicyDecision,
  Verdict,
  VerdictLevel,
} from './types.js';

/**
 * The offline half belongs to the public surface too: `doctor` reads a Codex config
 * file and reports what the CLI would do with it — no key value read, no request sent.
 */
export {
  buildDoctorReport,
  doctorExitCode,
  formatDoctorReport,
  resolveDoctorConfigPath,
  type DoctorFinding,
  type DoctorPathSource,
  type DoctorReport,
  type DoctorStatus,
} from './doctor/index.js';
export { parseToml, tomlString, type TomlDocument, type TomlProblem, type TomlValue } from './doctor/toml.js';
