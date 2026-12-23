/**
 * 0.2.1 repair — permanent regressions for the two critical misses found in
 * Doubao's acceptance re-run:
 *
 *  - C-FUNCTION-CALL-ITEM passed a closed function_call item whose required
 *    fields were missing or null (`status` in particular). The closed item is
 *    the executable tool call, so every required field is graded on the item
 *    itself: presence, type and value.
 *  - B-OUTPUT-ITEM-DONE passed a done-only ghost item and a duplicated
 *    output_item.added. The per-item lifecycle now records how often an item
 *    was announced and how often it was closed; a close without a prior add, a
 *    duplicate add, a duplicate close, an out-of-order close, a missing item id
 *    or an unknown item type all fail.
 *
 * Each case states its own expectation in the table and every fail case pins
 * the failure reason, not only the status.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { runScenario } from '../src/scenarios.js';
import { parseSseString } from '../src/sse.js';
import type { AssertionResult, FixtureScenario, ScenarioResult } from '../src/types.js';
import { analyzeStream } from '../src/validators/state.js';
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

function worst(result: ScenarioResult, id: string): AssertionResult | undefined {
  return result.assertions
    .filter((row) => row.id === id)
    .sort((a, b) => SEVERITY[b.status] - SEVERITY[a.status])[0];
}

function allRows(result: ScenarioResult, id: string): AssertionResult[] {
  return result.assertions.filter((row) => row.id === id);
}

/* ------------------------------------------------------------------ */
/* Scenario B: output-item lifecycle                                   */
/* ------------------------------------------------------------------ */

const B_RESPONSE_ID = 'resp_repair_b';
const B_MESSAGE = {
  id: 'msg_repair_b',
  type: 'message',
  status: 'completed',
  role: 'assistant',
  content: [{ type: 'output_text', text: 'pong', annotations: [] }],
};
const B_GHOST = {
  id: 'msg_repair_ghost',
  type: 'message',
  status: 'completed',
  role: 'assistant',
  content: [{ type: 'output_text', text: 'ghost', annotations: [] }],
};

function bCreated(seq: number): string {
  return sse('response.created', { type: 'response.created', sequence_number: seq, response: responseEnvelope(B_RESPONSE_ID, 'in_progress', []) });
}
function bAdded(item: Record<string, unknown>, seq: number, outputIndex = 0): string {
  return sse('response.output_item.added', { type: 'response.output_item.added', sequence_number: seq, output_index: outputIndex, item });
}
function bDelta(seq: number, outputIndex = 0, itemId = 'msg_repair_b'): string {
  return sse('response.output_text.delta', {
    type: 'response.output_text.delta',
    sequence_number: seq,
    item_id: itemId,
    output_index: outputIndex,
    content_index: 0,
    delta: 'pong',
  });
}
function bDone(item: Record<string, unknown>, seq: number, outputIndex = 0): string {
  return sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: seq, output_index: outputIndex, item });
}
function bCompleted(seq: number): string {
  return sse('response.completed', {
    type: 'response.completed',
    sequence_number: seq,
    response: { ...responseEnvelope(B_RESPONSE_ID, 'completed', [B_MESSAGE]), output_text: 'pong', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
  });
}

const B_ADDED_ITEM = { id: 'msg_repair_b', type: 'message', status: 'in_progress', role: 'assistant', content: [] };

async function runB(body: string): Promise<ScenarioResult> {
  const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body }));
  return runScenario('b', tracesOf('scenario-b.json'), contextFor('b', gateway.url));
}

interface BCase {
  name: string;
  expect: 'pass' | 'fail';
  body: string;
  contains?: string;
}

const A_ITEM = { id: 'msg_repair_a', type: 'message', status: 'in_progress', role: 'assistant', content: [] };
const A_DONE = {
  id: 'msg_repair_a',
  type: 'message',
  status: 'completed',
  role: 'assistant',
  content: [{ type: 'output_text', text: 'alpha', annotations: [] }],
};
const C_ITEM = { id: 'msg_repair_c', type: 'message', status: 'in_progress', role: 'assistant', content: [] };
const C_DONE = {
  id: 'msg_repair_c',
  type: 'message',
  status: 'completed',
  role: 'assistant',
  content: [{ type: 'output_text', text: 'beta', annotations: [] }],
};

const B_CASES: BCase[] = [
  {
    name: 'added then done passes',
    expect: 'pass',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDelta(2), bDone(B_MESSAGE, 3), bCompleted(4)].join(''),
  },
  {
    name: 'multiple items, each added then done, interleaved, passes',
    expect: 'pass',
    body: [
      bCreated(0),
      bAdded(A_ITEM, 1, 0),
      bAdded(C_ITEM, 2, 1),
      bDelta(3, 0, 'msg_repair_a'),
      bDelta(4, 1, 'msg_repair_c'),
      bDone(A_DONE, 5, 0),
      bDone(C_DONE, 6, 1),
      bCompleted(7),
    ].join(''),
  },
  {
    name: 'done without any added (done-only ghost) fails',
    expect: 'fail',
    body: [bCreated(0), bDone(B_GHOST, 1), bCompleted(2)].join(''),
    contains: 'without a prior response.output_item.added',
  },
  {
    name: 'a ghost done after a valid item fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDelta(2), bDone(B_MESSAGE, 3), bDone(B_GHOST, 4, 1), bCompleted(5)].join(''),
    contains: 'msg_repair_ghost',
  },
  {
    name: 'a done in an occupied output slot under a different id cannot close another item',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDone(B_GHOST, 2, 0), bCompleted(3)].join(''),
    contains: 'msg_repair_ghost',
  },
  {
    name: 'duplicate added for the same item fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bAdded(B_ADDED_ITEM, 2), bDelta(3), bDone(B_MESSAGE, 4), bCompleted(5)].join(''),
    contains: 'response.output_item.added 2 times',
  },
  {
    name: 'done before added fails',
    expect: 'fail',
    body: [bCreated(0), bDone(B_MESSAGE, 1), bAdded(B_ADDED_ITEM, 2), bDelta(3), bCompleted(4)].join(''),
    contains: 'closed with output_item.done before it was added',
  },
  {
    name: 'added but never done fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDelta(2), bCompleted(3)].join(''),
    contains: 'never closed with output_item.done',
  },
  {
    name: 'done twice fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDelta(2), bDone(B_MESSAGE, 3), bDone(B_MESSAGE, 4), bCompleted(5)].join(''),
    contains: 'closed with output_item.done 2 times',
  },
  {
    name: 'added after done fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDone(B_MESSAGE, 2), bAdded(B_ADDED_ITEM, 3), bCompleted(4)].join(''),
    contains: 'response.output_item.added 2 times',
  },
  {
    name: 'item id missing on added fails',
    expect: 'fail',
    body: [
      bCreated(0),
      bAdded({ type: 'message', status: 'in_progress', role: 'assistant', content: [] }, 1),
      bDelta(2),
      bDone(B_MESSAGE, 3),
      bCompleted(4),
    ].join(''),
    contains: 'carried no usable item.id',
  },
  {
    name: 'item id missing on done fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDelta(2), bDone({ ...B_MESSAGE, id: undefined }, 3), bCompleted(4)].join(''),
    contains: 'carried no usable item.id',
  },
  {
    name: 'item id empty on done fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDelta(2), bDone({ ...B_MESSAGE, id: '' }, 3), bCompleted(4)].join(''),
    contains: 'carried no usable item.id',
  },
  {
    name: 'item id of the wrong type on done fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(B_ADDED_ITEM, 1), bDelta(2), bDone({ ...B_MESSAGE, id: 42 }, 3), bCompleted(4)].join(''),
    contains: 'carried no usable item.id',
  },
  {
    name: 'item type missing on added fails',
    expect: 'fail',
    body: [
      bCreated(0),
      bAdded({ id: 'msg_repair_b', status: 'in_progress', role: 'assistant', content: [] }, 1),
      bDelta(2),
      bDone(B_MESSAGE, 3),
      bCompleted(4),
    ].join(''),
    contains: 'carried no usable item.type',
  },
  {
    name: 'unknown item type fails',
    expect: 'fail',
    body: [
      bCreated(0),
      bAdded({ ...B_ADDED_ITEM, type: 'quantum_item' }, 1),
      bDelta(2),
      bDone({ ...B_MESSAGE, type: 'quantum_item' }, 3),
      bCompleted(4),
    ].join(''),
    contains: 'not a known Responses item type',
  },
  {
    name: 'two items claiming the same output_index fails (done in add order)',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bAdded(C_ITEM, 2, 0), bDone(A_DONE, 3, 0), bDone(C_DONE, 4, 0), bCompleted(5)].join(''),
    contains: 'output_index 0 claimed by item ids msg_repair_a and msg_repair_c',
  },
  {
    name: 'two items claiming the same output_index fails (reverse done order)',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bAdded(C_ITEM, 2, 0), bDone(C_DONE, 3, 0), bDone(A_DONE, 4, 0), bCompleted(5)].join(''),
    contains: 'output_index 0 claimed by item ids msg_repair_a and msg_repair_c',
  },
  {
    name: 'a second item reusing a closed item output_index fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone(A_DONE, 2, 0), bAdded(C_ITEM, 3, 0), bDone(C_DONE, 4, 0), bCompleted(5)].join(''),
    contains: 'output_index 0 claimed by item ids msg_repair_a and msg_repair_c',
  },
  {
    name: 'unknown item type on done only fails (same output_index)',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone({ ...A_DONE, type: 'quantum_item' }, 2, 0), bCompleted(3)].join(''),
    contains: 'item.type changed between output_item.added ("message") and output_item.done ("quantum_item")',
  },
  {
    name: 'item type changed between added and done fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone({ ...A_DONE, type: 'function_call' }, 2, 0), bCompleted(3)].join(''),
    contains: 'item.type changed between output_item.added ("message") and output_item.done ("function_call")',
  },
  {
    name: 'unknown item type on added only fails',
    expect: 'fail',
    body: [bCreated(0), bAdded({ ...A_ITEM, type: 'quantum_item' }, 1, 0), bDone(A_DONE, 2, 0), bCompleted(3)].join(''),
    contains: 'item.type changed between output_item.added ("quantum_item") and output_item.done ("message")',
  },
  {
    name: 'the same item id closing on a different output_index fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone(A_DONE, 2, 1), bCompleted(3)].join(''),
    contains: 'item id msg_repair_a appeared at output_index 0 and output_index 1',
  },
  {
    name: 'the same item id claiming two output_index slots fails',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bAdded(A_ITEM, 2, 1), bDone(A_DONE, 3, 0), bDone(A_DONE, 4, 1), bCompleted(5)].join(''),
    contains: 'item id msg_repair_a appeared at output_index 0 and output_index 1',
  },
  {
    name: 'item type null on done fails (same output_index)',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone({ ...A_DONE, type: null }, 2, 0), bCompleted(3)].join(''),
    contains: 'carried no usable item.type',
  },
  {
    name: 'item type missing on done fails (same output_index)',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone({ ...A_DONE, type: undefined }, 2, 0), bCompleted(3)].join(''),
    contains: 'carried no usable item.type',
  },
  {
    name: 'item type of the wrong type on done fails (same output_index)',
    expect: 'fail',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone({ ...A_DONE, type: 42 }, 2, 0), bCompleted(3)].join(''),
    contains: 'carried no usable item.type',
  },
  {
    name: 'two items on different output_index slots in sequence passes',
    expect: 'pass',
    body: [bCreated(0), bAdded(A_ITEM, 1, 0), bDone(A_DONE, 2, 0), bAdded(C_ITEM, 3, 1), bDone(C_DONE, 4, 1), bCompleted(5)].join(''),
  },
  {
    name: 'a legal reasoning item and a completed function_call on different slots pass',
    expect: 'pass',
    body: [
      bCreated(0),
      bAdded({ id: 'rs_repair_a', type: 'reasoning', summary: [] }, 1, 0),
      bDone({ id: 'rs_repair_a', type: 'reasoning', summary: [] }, 2, 0),
      bAdded({ id: 'fc_repair_b', type: 'function_call', status: 'in_progress', arguments: '', call_id: 'call_repair_b', name: 'get_weather' }, 3, 1),
      bDone({ id: 'fc_repair_b', type: 'function_call', status: 'completed', arguments: '{}', call_id: 'call_repair_b', name: 'get_weather' }, 4, 1),
      bCompleted(5),
    ].join(''),
  },
];

describe('B-OUTPUT-ITEM-DONE repair coverage (0.2.1)', () => {
  for (const testCase of B_CASES) {
    it(testCase.name, async () => {
      const result = await runB(testCase.body);
      const row = worst(result, 'B-OUTPUT-ITEM-DONE');
      expect(row, 'B-OUTPUT-ITEM-DONE row exists').toBeDefined();
      expect(row?.level).toBe('critical');
      expect(row?.status).toBe(testCase.expect);
      if (testCase.expect === 'fail') {
        expect(row?.actual).toContain(testCase.contains ?? '');
        expect(row?.actual).not.toContain('no output items were announced');
      }
    });
  }
});

describe('B-OUTPUT-ITEM-DONE frozen boundary guards (0.2.1)', () => {
  it('an unknown SSE event name does not disturb the lifecycle (B row passes, unknown event warns)', async () => {
    const body = [
      bCreated(0),
      sse('response.future_event', { type: 'response.future_event', sequence_number: 1 }),
      bAdded(A_ITEM, 2, 0),
      bDone(A_DONE, 3, 0),
      bCompleted(4),
    ].join('');
    const result = await runB(body);
    const row = worst(result, 'B-OUTPUT-ITEM-DONE');
    expect(row?.status).toBe('pass');
    const unknown = worst(result, 'B-UNKNOWN-EVENT-TOLERATED');
    expect(unknown?.status).toBe('warn');
  });

  it('an empty stream skips the lifecycle row and fails B-EMPTY-STREAM', async () => {
    const result = await runB('');
    const row = worst(result, 'B-OUTPUT-ITEM-DONE');
    expect(row?.status).toBe('skip');
    const empty = worst(result, 'B-EMPTY-STREAM');
    expect(empty?.status).toBe('fail');
  });
});

/* ------------------------------------------------------------------ */
/* Scenario C: function_call item contract                             */
/* ------------------------------------------------------------------ */

const C_CALL_ID = 'call_repair_c';
const C_ITEM_ID = 'fc_repair_c';
const C_ARGS = '{"city":"Beijing","unit":"celsius"}';

function cDoneItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: C_ITEM_ID, type: 'function_call', status: 'completed', arguments: C_ARGS, call_id: C_CALL_ID, name: 'get_weather', ...overrides };
}

function cStream(doneItem: Record<string, unknown>): string {
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope('resp_repair_c', 'in_progress', []) }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: C_ITEM_ID, type: 'function_call', status: 'in_progress', arguments: '' },
    }),
    sse('response.function_call_arguments.delta', {
      type: 'response.function_call_arguments.delta',
      sequence_number: 2,
      item_id: C_ITEM_ID,
      output_index: 0,
      delta: C_ARGS,
    }),
    sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item: doneItem }),
    sse('response.completed', {
      type: 'response.completed',
      sequence_number: 4,
      response: { ...responseEnvelope('resp_repair_c', 'completed', [doneItem]), usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    }),
  ].join('');
}

async function runC(body: string): Promise<ScenarioResult> {
  const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body }));
  return runScenario('c', tracesOf('scenario-c.json'), contextFor('c', gateway.url));
}

function without(item: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...item };
  delete copy[key];
  return copy;
}

interface CCase {
  name: string;
  expect: 'pass' | 'fail';
  done: Record<string, unknown>;
  contains?: string;
}

const C_CASES: CCase[] = [
  { name: 'a complete closed function_call passes', expect: 'pass', done: cDoneItem() },
  { name: 'status missing fails', expect: 'fail', done: without(cDoneItem(), 'status'), contains: 'status is missing' },
  { name: 'status null fails', expect: 'fail', done: cDoneItem({ status: null }), contains: 'status is null' },
  { name: 'status empty string fails', expect: 'fail', done: cDoneItem({ status: '' }), contains: 'status is an empty string' },
  { name: 'status unknown value fails', expect: 'fail', done: cDoneItem({ status: 'incomplete' }), contains: 'status="incomplete"' },
  { name: 'status in_progress fails', expect: 'fail', done: cDoneItem({ status: 'in_progress' }), contains: 'status="in_progress"' },
  { name: 'status number fails', expect: 'fail', done: cDoneItem({ status: 200 }), contains: 'status is not a string' },
  { name: 'status boolean fails', expect: 'fail', done: cDoneItem({ status: true }), contains: 'status is not a string' },
  { name: 'status object fails', expect: 'fail', done: cDoneItem({ status: {} }), contains: 'status is not a string' },
  { name: 'item id missing fails', expect: 'fail', done: without(cDoneItem(), 'id'), contains: 'item.id is missing' },
  { name: 'item id empty fails', expect: 'fail', done: cDoneItem({ id: '' }), contains: 'item.id is missing' },
  { name: 'item id wrong type fails', expect: 'fail', done: cDoneItem({ id: 5 }), contains: 'item.id is missing' },
  { name: 'name missing fails', expect: 'fail', done: without(cDoneItem(), 'name'), contains: 'name is missing' },
  { name: 'name empty fails', expect: 'fail', done: cDoneItem({ name: '' }), contains: 'name is missing' },
  { name: 'call_id missing fails', expect: 'fail', done: without(cDoneItem(), 'call_id'), contains: 'call_id is missing' },
  { name: 'call_id wrong type fails', expect: 'fail', done: cDoneItem({ call_id: ['x'] }), contains: 'call_id is missing' },
  { name: 'arguments missing fails', expect: 'fail', done: without(cDoneItem(), 'arguments'), contains: 'arguments is missing' },
  { name: 'arguments wrong type fails', expect: 'fail', done: cDoneItem({ arguments: { city: 'Beijing' } }), contains: 'arguments is missing' },
  { name: 'arguments empty fails', expect: 'fail', done: cDoneItem({ arguments: '' }), contains: 'arguments is empty' },
  { name: 'arguments invalid JSON fails', expect: 'fail', done: cDoneItem({ arguments: '{not json' }), contains: 'arguments is not valid JSON' },
  { name: 'item.type wrong fails even with valid status', expect: 'fail', done: cDoneItem({ type: 'message' }), contains: 'never closed with output_item.done' },
  { name: 'item.type missing fails even with valid status', expect: 'fail', done: without(cDoneItem(), 'type'), contains: 'never closed with output_item.done' },
];

describe('B-OUTPUT-ITEM-DONE idempotency and entry consistency (0.2.1)', () => {
  const ghostBody = [bCreated(0), bDone(B_GHOST, 1), bCompleted(2)].join('');

  it('re-analysing the same frame sequence gives the same lifecycle violations', () => {
    const frames = parseSseString(ghostBody).frames;
    const first = analyzeStream(frames);
    const second = analyzeStream(frames);
    expect(first.lifecycleViolations.length).toBeGreaterThan(0);
    expect(second.lifecycleViolations).toEqual(first.lifecycleViolations);
    expect(second.lifecycleViolations.join('; ')).toContain('without a prior response.output_item.added');
  });

  it('analyzeStream and runScenario reach the same verdict for the same event sequence', async () => {
    const facts = analyzeStream(parseSseString(ghostBody).frames);
    const result = await runB(ghostBody);
    const row = worst(result, 'B-OUTPUT-ITEM-DONE');
    expect(row?.status).toBe('fail');
    expect(facts.lifecycleViolations.join('; ')).toContain('without a prior response.output_item.added');
    expect(row?.actual).toContain('without a prior response.output_item.added');
  });
});

describe('C-FUNCTION-CALL-ITEM repair coverage (0.2.1)', () => {
  for (const testCase of C_CASES) {
    it(testCase.name, async () => {
      const result = await runC(cStream(testCase.done));
      const rows = allRows(result, 'C-FUNCTION-CALL-ITEM');
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.level).toBe('critical');
      if (testCase.expect === 'pass') {
        expect(rows.some((row) => row.status === 'pass')).toBe(true);
        expect(rows.some((row) => row.status === 'fail')).toBe(false);
      } else {
        const row = worst(result, 'C-FUNCTION-CALL-ITEM');
        expect(row?.status).toBe('fail');
        expect(row?.actual).toContain(testCase.contains ?? '');
      }
    });
  }
});
