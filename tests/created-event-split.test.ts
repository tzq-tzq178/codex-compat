/**
 * `response.created`: presence is critical, position is a warning (0.1.6).
 *
 * A stream that opens with another event and carries `response.created` a frame
 * later still speaks the dialect: ordering is metadata, and it must not block a
 * verdict. A stream that never carries the event is a different claim — the
 * frame the response id, status and model hang on is absent — and that stays
 * critical. The two conditions shared one critical id (`B-FIRST-EVENT-CREATED`)
 * until the four-way audit split them, which made "arrived out of order" read
 * exactly like "never arrived".
 *
 * Scenario b is driven against a stub gateway whose SSE body this test owns, so
 * both halves are exercised through a real scenario run rather than by calling
 * the collector in isolation.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { runScenario } from '../src/scenarios.js';
import { CHECK_REGISTRY } from '../src/validators/registry.js';
import type { AssertionResult, FixtureScenario, ScenarioResult } from '../src/types.js';
import { assertion, closeGateways, contextFor, responseEnvelope, sse, withGateway, type StubAnswer } from './support/stub-gateway.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function tracesOf(file: string): FixtureScenario[] {
  const raw = readFileSync(join(REPO_ROOT, 'fixtures', file), 'utf8');
  return (JSON.parse(raw) as { traces: FixtureScenario[] }).traces;
}

afterEach(async () => {
  await closeGateways();
});

const RESPONSE_ID = 'resp_created_split_1';
const ITEM_ID = 'msg_created_split_1';
const TEXT = 'created split';

function createdFrame(sequence: number): string {
  return sse('response.created', {
    type: 'response.created',
    sequence_number: sequence,
    response: responseEnvelope(RESPONSE_ID, 'in_progress', []),
  });
}

function addedFrame(sequence: number): string {
  return sse('response.output_item.added', {
    type: 'response.output_item.added',
    sequence_number: sequence,
    output_index: 0,
    item: { id: ITEM_ID, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
  });
}

function deltaFrame(sequence: number): string {
  return sse('response.output_text.delta', {
    type: 'response.output_text.delta',
    sequence_number: sequence,
    item_id: ITEM_ID,
    output_index: 0,
    content_index: 0,
    delta: TEXT,
  });
}

function doneFrame(sequence: number): string {
  return sse('response.output_item.done', {
    type: 'response.output_item.done',
    sequence_number: sequence,
    output_index: 0,
    item: {
      id: ITEM_ID,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: TEXT, annotations: [] }],
    },
  });
}

function completedFrame(sequence: number): string {
  return sse('response.completed', {
    type: 'response.completed',
    sequence_number: sequence,
    response: responseEnvelope(RESPONSE_ID, 'completed', [
      {
        id: ITEM_ID,
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: TEXT, annotations: [] }],
      },
    ]),
  });
}

async function runStream(body: string): Promise<ScenarioResult> {
  const gateway = await withGateway((): StubAnswer => ({ status: 200, contentType: 'text/event-stream', body }));
  return runScenario('b', tracesOf('scenario-b.json'), contextFor('b', gateway.url));
}

function row(result: ScenarioResult, id: string): AssertionResult {
  const found = assertion(result, id);
  if (!found) throw new Error(`scenario b did not report ${id}`);
  return found;
}

const criticalFailureIds = (result: ScenarioResult): string[] =>
  result.assertions.filter((entry) => entry.level === 'critical' && entry.status === 'fail').map((entry) => entry.id);

describe('response.created: presence vs position (0.1.6)', () => {
  it('grades a stream that opens with another event as a warning, not a failure', async () => {
    const result = await runStream(addedFrame(0) + createdFrame(1) + deltaFrame(2) + doneFrame(3) + completedFrame(4));

    expect(row(result, 'B-CREATED-EVENT-MISSING').status).toBe('pass');

    const position = row(result, 'B-FIRST-EVENT-CREATED');
    expect(position.status).toBe('fail');
    expect(position.level).toBe('warning');
    expect(position.actual).toContain('response.created arrived later');

    // The point of the split: this body raises no critical failure at all.
    expect(criticalFailureIds(result)).toEqual([]);
  });

  it('keeps a stream that never carries the event a critical failure', async () => {
    const result = await runStream(addedFrame(0) + deltaFrame(1) + doneFrame(2) + completedFrame(3));

    const missing = row(result, 'B-CREATED-EVENT-MISSING');
    expect(missing.status).toBe('fail');
    expect(missing.level).toBe('critical');
    expect(missing.evidence).toContain('events=');

    const position = row(result, 'B-FIRST-EVENT-CREATED');
    expect(position.status).toBe('skip');
    expect(position.skipKind).toBe('not-applicable');

    expect(criticalFailureIds(result)).toContain('B-CREATED-EVENT-MISSING');
  });

  it('passes both halves when the stream opens with the event', async () => {
    const result = await runStream(createdFrame(0) + addedFrame(1) + deltaFrame(2) + doneFrame(3) + completedFrame(4));

    expect(row(result, 'B-CREATED-EVENT-MISSING').status).toBe('pass');
    expect(row(result, 'B-FIRST-EVENT-CREATED').status).toBe('pass');
  });

  it('declares the two levels the split promises', () => {
    expect(CHECK_REGISTRY['B-CREATED-EVENT-MISSING'].level).toBe('critical');
    expect(CHECK_REGISTRY['B-FIRST-EVENT-CREATED'].level).toBe('warning');
  });
});
