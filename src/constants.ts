/**
 * Import order is deliberate: nothing in this file may import the CLI layer.
 */

export const TOOL_NAME = 'codex-compat';

/** Bumped whenever the *report* JSON shape changes in a breaking way. */
export const REPORT_SCHEMA_VERSION = '1.0';

/** Bumped whenever the fixture/trace format changes in a breaking way. */
export const FIXTURE_SCHEMA_VERSION = 1;

/** Protocol surface this build was written against. Informational only. */
export const TARGET_PROTOCOL = 'OpenAI Responses API (SSE event stream)';

export const DEFAULT_MODEL = 'gpt-5-codex';

export const DEFAULT_RESPONSES_PATH = 'responses';

export const VERSION = '0.1.4';

/** Environment variable lookup order for the API key. */
export const KEY_ENV_CANDIDATES = ['CODEX_COMPAT_API_KEY', 'OPENAI_API_KEY'] as const;

/**
 * Scenario identifiers. Anything user-visible keys off these strings so that
 * reports stay stable across releases.
 */
export const SCENARIOS = ['a', 'b', 'c', 'd', 'e'] as const;

export type ScenarioId = (typeof SCENARIOS)[number];
