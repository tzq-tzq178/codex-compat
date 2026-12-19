import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { FIXTURE_SCHEMA_VERSION } from '../src/constants.js';
import { FixtureError, FixtureStore } from '../src/fixtures.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codex-compat-strict-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A minimal, loader-valid fixture whose single trace carries the tool under test. */
function fixtureWithTool(tool: Record<string, unknown>): string {
  return `${JSON.stringify(
    {
      'fixture-version': FIXTURE_SCHEMA_VERSION,
      scenario: 'c',
      'fixture-name': 'strict schema probe',
      'hand-crafted': true,
      recorded: false,
      note: 'A hand-crafted probe fixture owned by tests/fixture-strict.test.ts; it is never shipped.',
      traces: [
        {
          name: 'probe',
          description: 'probe trace',
          stream: false,
          'request-body': { model: 'gpt-5-codex', input: 'hi', tools: [tool] },
          'response-body': { id: 'resp_probe', object: 'response', output: [] },
        },
      ],
    },
    null,
    2,
  )}\n`;
}

function loadProbe(tool: Record<string, unknown>): unknown {
  const dir = tempDir();
  writeFileSync(join(dir, 'scenario-c.json'), fixtureWithTool(tool), 'utf8');
  return new FixtureStore(dir).load('c');
}

const WEATHER_PROPERTIES = { city: { type: 'string' }, unit: { type: 'string', enum: ['celsius', 'fahrenheit'] } };

describe('strict tool schemas in fixtures', () => {
  it('refuses a strict tool whose required list misses a declared property', () => {
    // The defect that made a supported gateway look unsupported in 0.1.5: strict
    // tools must require every declared property, or the upstream answers
    // invalid_function_parameters and the turn ends in response.failed.
    expect(() =>
      loadProbe({
        type: 'function',
        name: 'get_weather',
        parameters: { type: 'object', properties: WEATHER_PROPERTIES, required: ['city'], additionalProperties: false },
        strict: true,
      }),
    ).toThrowError(/strict tool "get_weather" must require every declared property; required is missing unit/);
  });

  it('accepts the same tool once required covers every property', () => {
    expect(() =>
      loadProbe({
        type: 'function',
        name: 'get_weather',
        parameters: { type: 'object', properties: WEATHER_PROPERTIES, required: ['city', 'unit'], additionalProperties: false },
        strict: true,
      }),
    ).not.toThrow();
  });

  it('accepts a non-strict tool with a partial required list', () => {
    expect(() =>
      loadProbe({
        type: 'function',
        name: 'get_weather',
        parameters: { type: 'object', properties: WEATHER_PROPERTIES, required: ['city'] },
      }),
    ).not.toThrow();
  });

  it('refuses a strict tool that requires a property it does not declare', () => {
    expect(() =>
      loadProbe({
        type: 'function',
        name: 'get_weather',
        parameters: { type: 'object', properties: WEATHER_PROPERTIES, required: ['city', 'unit', 'humidity'] },
        strict: true,
      }),
    ).toThrowError(/requires properties it does not declare: humidity/);
  });

  it('refuses a strict tool whose schema is not an object schema', () => {
    expect(() =>
      loadProbe({ type: 'function', name: 'get_weather', parameters: { type: 'array' }, strict: true }),
    ).toThrowError(/must declare an object schema, not "array"/);
  });

  it('accepts a strict tool that declares no properties', () => {
    expect(() =>
      loadProbe({ type: 'function', name: 'ping', strict: true, parameters: { type: 'object', properties: {} } }),
    ).not.toThrow();
  });

  it('ships fixtures whose strict tools are fully specified', () => {
    for (const scenario of ['c', 'd'] as const) {
      const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures', `scenario-${scenario}.json`), 'utf8')) as {
        traces: Array<{ name: string; 'request-body'?: { tools?: Array<Record<string, unknown>> } }>;
      };
      const tools = raw.traces.flatMap((trace) => trace['request-body']?.tools ?? []);
      expect(tools.length, `scenario-${scenario} should carry at least one tool`).toBeGreaterThan(0);
      for (const tool of tools) {
        if (tool.strict !== true) continue;
        const spec = tool.parameters as { properties: Record<string, unknown>; required: string[] };
        expect(spec.required, `${String(tool.name)} in scenario-${scenario} must require every declared property`).toEqual(
          Object.keys(spec.properties),
        );
      }
    }
  });

  it('surfaces the refusal through FixtureError rather than a bare throw', () => {
    let caught: unknown;
    try {
      loadProbe({
        type: 'function',
        name: 'get_weather',
        parameters: { type: 'object', properties: WEATHER_PROPERTIES, required: ['city'] },
        strict: true,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FixtureError);
    expect((caught as Error).name).toBe('FixtureError');
  });
});
