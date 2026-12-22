/**
 * 0.2.1 contract calibration — permanent regressions.
 *
 * Each block pins one calibration item from the work order:
 *  - the HTTP boundary: `previous_response_id` is stripped, `store:false` forced;
 *  - A-USAGE-OBJECT-SHAPE: usage must be an object with numeric token fields;
 *  - B-TERMINAL-RESPONSE-ID: the terminal envelope must carry a response id;
 *  - B-OUTPUT-ITEM-DONE (critical): added → done exactly once, no delta after
 *    done, no done after response.completed;
 *  - C-FUNCTION-CALL-ITEM: a tool call only counts once closed by
 *    `output_item.done`;
 *  - D-HTTP-STATELESS-REPLAY: the replay must be the full ordered transcript.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { enforceHttpBoundary } from '../src/http-boundary.js';
import { runScenario } from '../src/scenarios.js';
import type { AssertionResult, FixtureScenario, ScenarioResult } from '../src/types.js';
import { closeGateways, contextFor, responseEnvelope, sse, withGateway } from './support/stub-gateway.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function tracesOf(file: string): FixtureScenario[] {
  const raw = readFileSync(join(REPO_ROOT, 'fixtures', file), 'utf8');
  return (JSON.parse(raw) as { traces: FixtureScenario[] }).traces;
}

afterEach(async () => {
  await closeGateways();
});

const SEVERITY: Record<AssertionResult['status'], number> = { pass: 0, skip: 1, warn: 2, fail: 3 };

/** The worst row for an id, across every scenario leg. */
function worst(result: ScenarioResult, id: string): AssertionResult | undefined {
  return result.assertions
    .filter((row) => row.id === id)
    .sort((a, b) => SEVERITY[b.status] - SEVERITY[a.status])[0];
}

/* ------------------------------------------------------------------ */
/* HTTP boundary                                                       */
/* ------------------------------------------------------------------ */

describe('the HTTP boundary (0.2.1)', () => {
  it('strips a non-null previous_response_id and forces store:false without mutating the input', () => {
    const input = { model: 'gpt-5-codex', previous_response_id: 'resp_x', store: true };
    const out = enforceHttpBoundary(input);
    expect(out.body).toEqual({ model: 'gpt-5-codex', store: false });
    expect(out.stripped).toEqual(['previous_response_id']);
    expect(out.storeForced).toBe(true);
    expect(input).toEqual({ model: 'gpt-5-codex', previous_response_id: 'resp_x', store: true });
  });

  it('leaves an explicit null previous_response_id alone and still forces store:false', () => {
    const out = enforceHttpBoundary({ previous_response_id: null, store: false });
    expect(out.body).toEqual({ previous_response_id: null, store: false });
    expect(out.stripped).toEqual([]);
    expect(out.storeForced).toBe(false);
  });

  it('returns non-object bodies unchanged', () => {
    for (const value of ['string', 42, [1, 2], undefined, null]) {
      const out = enforceHttpBoundary(value);
      expect(out.body).toBe(value);
      expect(out.stripped).toEqual([]);
      expect(out.storeForced).toBe(false);
    }
  });

  it('makes every scenario-a and scenario-b request on the wire carry store:false and no previous_response_id', async () => {
    const gateway = await withGateway((_body, index) => {
      if (index === 0) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(textResponse()),
        };
      }
      return { status: 200, contentType: 'text/event-stream', body: happyStream() };
    });

    const tracesA = tracesOf('scenario-a.json');
    const first = tracesA[0];
    if (first) {
      first['request-body'] = { ...first['request-body'], previous_response_id: 'resp_handwritten', store: true };
    }
    await runScenario('a', tracesA, contextFor('a', gateway.url));
    const result = await runScenario('b', tracesOf('scenario-b.json'), contextFor('b', gateway.url));
    expect(result.assertions.length).toBeGreaterThan(0);

    for (const body of gateway.bodies) {
      expect(body['store']).toBe(false);
      expect(body['previous_response_id']).toBeUndefined();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Scenario A: JSON envelope shape                                     */
/* ------------------------------------------------------------------ */

function textResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'resp_contract_1',
    object: 'response',
    created_at: 1700000000,
    status: 'completed',
    model: 'gpt-5-codex',
    output: [
      {
        id: 'msg_contract_1',
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'hello from the contract test', annotations: [] }],
      },
    ],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    ...overrides,
  };
}

async function runA(body: string): Promise<ScenarioResult> {
  const gateway = await withGateway(() => ({ status: 200, contentType: 'application/json', body }));
  return runScenario('a', tracesOf('scenario-a.json'), contextFor('a', gateway.url));
}

describe('A-USAGE-OBJECT-SHAPE and B-TERMINAL-RESPONSE-ID on JSON answers (0.2.1)', () => {
  it('passes both on a well-formed envelope', async () => {
    const result = await runA(JSON.stringify(textResponse()));
    expect(worst(result, 'A-USAGE-OBJECT-SHAPE')?.status).toBe('pass');
    expect(worst(result, 'B-TERMINAL-RESPONSE-ID')?.status).toBe('pass');
  });

  it('fails A-USAGE-OBJECT-SHAPE as critical when total_tokens is missing', async () => {
    const result = await runA(
      JSON.stringify(textResponse({ usage: { input_tokens: 10, output_tokens: 5 } })),
    );
    const row = worst(result, 'A-USAGE-OBJECT-SHAPE');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('total_tokens is missing');
  });

  it('fails A-USAGE-OBJECT-SHAPE as critical when a details field is not an object', async () => {
    const result = await runA(
      JSON.stringify(textResponse({ usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: [] } })),
    );
    const row = worst(result, 'A-USAGE-OBJECT-SHAPE');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('input_tokens_details is not an object');
  });

  it('skips A-USAGE-OBJECT-SHAPE when the envelope carries no usage block', async () => {
    const body = textResponse();
    delete body['usage'];
    const result = await runA(JSON.stringify(body));
    expect(worst(result, 'A-USAGE-OBJECT-SHAPE')?.status).toBe('skip');
  });

  it('fails B-TERMINAL-RESPONSE-ID as critical when response.id is missing', async () => {
    const body = textResponse();
    delete body['id'];
    const result = await runA(JSON.stringify(body));
    const row = worst(result, 'B-TERMINAL-RESPONSE-ID');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('the non-streaming response carries no response.id');
  });
});

/* ------------------------------------------------------------------ */
/* Scenario B: streaming lifecycle and terminal id                     */
/* ------------------------------------------------------------------ */

const STREAM_ID = 'resp_cal_1';
const STREAM_ITEM = 'msg_cal_1';
const STREAM_TEXT = 'pong';
const MESSAGE_ITEM = {
  id: STREAM_ITEM,
  type: 'message',
  status: 'completed',
  role: 'assistant',
  content: [{ type: 'output_text', text: STREAM_TEXT, annotations: [] }],
};

function created(seq: number, id: string | null = STREAM_ID): string {
  return sse('response.created', { type: 'response.created', sequence_number: seq, response: responseEnvelope(id, 'in_progress', []) });
}
function added(seq: number): string {
  return sse('response.output_item.added', {
    type: 'response.output_item.added',
    sequence_number: seq,
    output_index: 0,
    item: { id: STREAM_ITEM, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
  });
}
function delta(seq: number): string {
  return sse('response.output_text.delta', {
    type: 'response.output_text.delta',
    sequence_number: seq,
    item_id: STREAM_ITEM,
    output_index: 0,
    content_index: 0,
    delta: STREAM_TEXT,
  });
}
function done(seq: number): string {
  return sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: seq, output_index: 0, item: MESSAGE_ITEM });
}
function completed(seq: number, id: string | null = STREAM_ID, usage: unknown = { input_tokens: 41, output_tokens: 12, total_tokens: 53 }): string {
  return sse('response.completed', {
    type: 'response.completed',
    sequence_number: seq,
    response: { ...responseEnvelope(id, 'completed', [MESSAGE_ITEM]), output_text: STREAM_TEXT, usage },
  });
}
function happyStream(): string {
  return [created(0), added(1), delta(2), done(3), completed(4)].join('');
}

async function runB(body: string): Promise<ScenarioResult> {
  const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body }));
  return runScenario('b', tracesOf('scenario-b.json'), contextFor('b', gateway.url));
}

describe('B-OUTPUT-ITEM-DONE lifecycle and B-TERMINAL-RESPONSE-ID on streams (0.2.1)', () => {
  it('passes the lifecycle and terminal id on a well-formed stream', async () => {
    const result = await runB(happyStream());
    expect(worst(result, 'B-OUTPUT-ITEM-DONE')?.status).toBe('pass');
    expect(worst(result, 'B-TERMINAL-RESPONSE-ID')?.status).toBe('pass');
    expect(worst(result, 'A-USAGE-OBJECT-SHAPE')?.status).toBe('pass');
  });

  it('fails B-OUTPUT-ITEM-DONE as critical when an item is closed twice', async () => {
    const result = await runB([created(0), added(1), delta(2), done(3), done(4), completed(5)].join(''));
    const row = worst(result, 'B-OUTPUT-ITEM-DONE');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('closed with output_item.done 2 times');
  });

  it('fails B-OUTPUT-ITEM-DONE as critical when a delta arrives after done', async () => {
    const result = await runB([created(0), added(1), done(2), delta(3), completed(4)].join(''));
    const row = worst(result, 'B-OUTPUT-ITEM-DONE');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('delta event(s) arrived after output_item.done');
  });

  it('fails B-OUTPUT-ITEM-DONE as critical when done arrives after response.completed', async () => {
    const result = await runB([created(0), added(1), delta(2), completed(3), done(4)].join(''));
    const row = worst(result, 'B-OUTPUT-ITEM-DONE');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('closed with output_item.done after response.completed');
  });

  it('fails B-TERMINAL-RESPONSE-ID as critical when response.completed carries no response id', async () => {
    const result = await runB([created(0), added(1), delta(2), done(3), completed(4, null)].join(''));
    const row = worst(result, 'B-TERMINAL-RESPONSE-ID');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
  });

  it('fails A-USAGE-OBJECT-SHAPE as critical when the terminal usage is malformed', async () => {
    const result = await runB([created(0), added(1), delta(2), done(3), completed(4, STREAM_ID, { input_tokens: 41, output_tokens: 12 })].join(''));
    const row = worst(result, 'A-USAGE-OBJECT-SHAPE');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('total_tokens is missing');
  });

  it('skips A-USAGE-OBJECT-SHAPE when the terminal carries no usage block', async () => {
    const result = await runB([
      created(0),
      added(1),
      delta(2),
      done(3),
      sse('response.completed', { type: 'response.completed', sequence_number: 4, response: responseEnvelope(STREAM_ID, 'completed', [MESSAGE_ITEM]) }),
    ].join(''));
    expect(worst(result, 'A-USAGE-OBJECT-SHAPE')?.status).toBe('skip');
  });
});

/* ------------------------------------------------------------------ */
/* Scenario C: function call only counts once closed by done           */
/* ------------------------------------------------------------------ */

describe('C-FUNCTION-CALL-ITEM requires output_item.done (0.2.1)', () => {
  it('fails as critical when a function_call is announced but never closed', async () => {
    const call = { id: 'fc_cal_1', type: 'function_call', status: 'completed', arguments: '{"city":"Beijing"}', name: 'get_weather', call_id: 'call_cal_1' };
    const body = [
      created(0),
      sse('response.output_item.added', {
        type: 'response.output_item.added',
        sequence_number: 1,
        output_index: 0,
        item: { id: 'fc_cal_1', type: 'function_call', status: 'in_progress', arguments: '' },
      }),
      sse('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        sequence_number: 2,
        item_id: 'fc_cal_1',
        output_index: 0,
        delta: '{"city":"Beijing"}',
      }),
      sse('response.completed', { type: 'response.completed', sequence_number: 3, response: { ...responseEnvelope(STREAM_ID, 'completed', [call]), usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }),
    ].join('');
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body }));
    const result = await runScenario('c', tracesOf('scenario-c.json'), contextFor('c', gateway.url));
    const row = worst(result, 'C-FUNCTION-CALL-ITEM');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('never closed with output_item.done');
  });
});

/* ------------------------------------------------------------------ */
/* Scenario D: replay shape violations are graded as critical          */
/* ------------------------------------------------------------------ */

describe('D-HTTP-STATELESS-REPLAY on a malformed replay (0.2.1)', () => {
  it('fails as critical when the replay input is missing the assistant turn', async () => {
    const traces = tracesOf('scenario-d.json');
    const streaming = traces[1];
    if (!streaming) throw new Error('scenario-d fixture is missing the streaming replay leg');
    const body = streaming['request-body'] as { input: Array<Record<string, unknown>> };
    body.input = body.input.filter((item) => item['role'] !== 'assistant');

    const call = { id: 'fc_cal_1', type: 'function_call', status: 'completed', arguments: '{"city":"Beijing"}', name: 'get_weather', call_id: 'call_cal_1' };
    const firstLeg = [
      created(0),
      sse('response.output_item.added', {
        type: 'response.output_item.added',
        sequence_number: 1,
        output_index: 0,
        item: { id: 'fc_cal_1', type: 'function_call', status: 'in_progress', arguments: '' },
      }),
      sse('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        sequence_number: 2,
        item_id: 'fc_cal_1',
        output_index: 0,
        delta: '{"city":"Beijing"}',
      }),
      sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item: call }),
      sse('response.completed', { type: 'response.completed', sequence_number: 4, response: { ...responseEnvelope(STREAM_ID, 'completed', [call]), usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }),
    ].join('');

    const gateway = await withGateway((_b, index) => {
      if (index === 0) return { status: 200, contentType: 'text/event-stream', body: firstLeg };
      if (index === 1) return { status: 200, contentType: 'text/event-stream', body: happyStream() };
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(textResponse()),
      };
    });

    const result = await runScenario('d', traces, contextFor('d', gateway.url));
    const row = worst(result, 'D-HTTP-STATELESS-REPLAY');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('the input carries no assistant message');
  });
});
