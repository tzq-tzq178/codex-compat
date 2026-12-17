import { describe, expect, it } from 'vitest';

import { parseSseString } from '../src/sse.js';
import {
  TERMINAL_EVENT_TYPES,
  isKnownEventType,
  parseFunctionCallItem,
  parseMessageItem,
  parseResponseEnvelope,
  safeJsonParse,
} from '../src/validators/schemas.js';
import {
  analyzeStream,
  classifyTerminal,
  extractMessageText,
  extractOutputText,
  isTerminalType,
} from '../src/validators/state.js';

const sse = (events: Array<[string, unknown]>): string =>
  events.map(([event, payload]) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`).join('');

const factsOf = (text: string) => analyzeStream(parseSseString(text).frames);

const created = (id: string) => ['response.created', { type: 'response.created', response: { id } }] as [string, unknown];
const completed = (id: string, extra: Record<string, unknown> = {}) =>
  [
    'response.completed',
    { type: 'response.completed', response: { id, status: 'completed', ...extra } },
  ] as [string, unknown];

describe('analyzeStream on a clean text stream', () => {
  const text = sse([
    created('resp_1'),
    ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_1' } }],
    ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: 'Hello' }],
    ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: ' world' }],
    ['response.output_text.done', { type: 'response.output_text.done', output_index: 0, text: 'Hello world' }],
    completed('resp_1', { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello world' }] }] }),
  ]);

  it('reconstructs the text, the ordering and the terminal event', () => {
    const facts = factsOf(text);
    expect(facts.frames).toBe(6);
    expect(facts.types[0]).toBe('response.created');
    expect(facts.createdSeen).toBe(true);
    expect(facts.createdIsFirstDecoded).toBe(true);
    expect(facts.firstType).toBe('response.created');
    expect(facts.outputItemAddedCount).toBe(1);
    expect(facts.outputItemTypes).toEqual(['message']);
    expect(facts.textDeltaCount).toBe(2);
    expect(facts.assembledText).toBe('Hello world');
    expect(facts.reportedText).toBe('Hello world');
    expect(facts.terminalSuccess).toBe(true);
    expect(facts.terminated).toBe(true);
    expect(facts.truncated).toBe(false);
    expect(facts.empty).toBe(false);
    expect(facts.toolCalls).toHaveLength(0);
    expect(facts.anomalies).toEqual([]);
    expect(facts.replacementCharacters).toBe(0);
    expect(classifyTerminal(facts)).toBe('success');
  });
});

describe('analyzeStream on function calls', () => {
  it('keeps name, call_id and parsed arguments when the call is added and then done', () => {
    const facts = factsOf(
      sse([
        created('resp_2'),
        ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_1', name: 'get_weather', arguments: '' } }],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"city":' }],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '"Beijing"}' }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'call_abc', name: 'get_weather', arguments: '{"city":"Beijing"}' } }],
        completed('resp_2'),
      ]),
    );
    const call = facts.toolCalls[0];
    expect(facts.toolCalls).toHaveLength(1);
    expect(call?.outputIndex).toBe(0);
    expect(call?.itemId).toBe('fc_1');
    expect(call?.callId).toBe('call_abc');
    expect(call?.name).toBe('get_weather');
    expect(call?.argsText).toBe('{"city":"Beijing"}');
    expect(call?.deltaCount).toBe(2);
    expect(call?.completeWithoutDeltas).toBe(false);
    expect(call?.missingName).toBe(false);
    expect(call?.missingCallId).toBe(false);
    expect(call?.parsedArgs).toEqual({ ok: true, value: { city: 'Beijing' } });
  });

  it('takes the call_id from the done item when the added item never carried one', () => {
    const facts = factsOf(
      sse([
        created('resp_3'),
        ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_2', name: 'lookup' } }],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"q":"x"}' }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_2', name: 'lookup', call_id: 'call_xyz' } }],
        completed('resp_3'),
      ]),
    );
    const call = facts.toolCalls[0];
    expect(call?.name).toBe('lookup');
    expect(call?.callId).toBe('call_xyz');
    expect(call?.deltaCount).toBe(1);
    expect(call?.parsedArgs).toEqual({ ok: true, value: { q: 'x' } });
  });

  it('flags a call that never received a call_id', () => {
    const facts = factsOf(
      sse([
        created('resp_4'),
        ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_3', name: 'get_weather', arguments: '' } }],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"city":"Beijing"}' }],
        completed('resp_4'),
      ]),
    );
    const call = facts.toolCalls[0];
    expect(call?.missingCallId).toBe(true);
    expect(call?.missingName).toBe(false);
    expect(call?.callId).toBeUndefined();
    expect(call?.deltaCount).toBe(1);
  });

  it('flags a call that never named a tool, even when it arrived complete', () => {
    const facts = factsOf(
      sse([
        created('resp_5'),
        ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_4', call_id: 'call_noname' } }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_4', call_id: 'call_noname', arguments: '{}' } }],
        completed('resp_5'),
      ]),
    );
    const call = facts.toolCalls[0];
    expect(call?.missingName).toBe(true);
    expect(call?.missingCallId).toBe(false);
    expect(call?.deltaCount).toBe(0);
    expect(call?.completeWithoutDeltas).toBe(true);
    expect(call?.initialArgs).toBe('{}');
    expect(call?.parsedArgs).toEqual({ ok: true, value: {} });
  });
});

describe('analyzeStream on broken streams', () => {
  it('counts the replacement characters that a bad chunk boundary leaves behind', () => {
    const facts = factsOf(
      sse([
        created('resp_6'),
        ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: '北京\uFFFD天气' }],
        completed('resp_6'),
      ]),
    );
    expect(facts.replacementCharacters).toBeGreaterThan(0);
    expect(facts.assembledText).toContain('\uFFFD');
  });

  it('classifies every terminal event and reports its detail', () => {
    const failed = factsOf(sse([created('resp_7'), ['response.failed', { type: 'response.failed', response: { id: 'resp_7', status: 'failed', error: { code: 'server_error', message: 'upstream exploded' } } }]]));
    expect(failed.terminal?.type).toBe('response.failed');
    expect(failed.terminal?.status).toBe('failed');
    expect(failed.terminal?.errorMessage).toBe('upstream exploded');
    expect(failed.terminalSuccess).toBe(false);
    expect(failed.terminated).toBe(true);
    expect(classifyTerminal(failed)).toBe('failed');

    const incomplete = factsOf(sse([['response.incomplete', { type: 'response.incomplete', response: { id: 'resp_8', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }]]));
    expect(incomplete.terminal?.incompleteReason).toBe('max_output_tokens');
    expect(classifyTerminal(incomplete)).toBe('incomplete');

    const errored = factsOf(sse([['error', { type: 'error', code: 'invalid_api_key', message: 'bad key', param: null }]]));
    expect(errored.terminal?.errorType).toBe('invalid_api_key');
    expect(errored.terminal?.errorMessage).toBe('bad key');
    expect(classifyTerminal(errored)).toBe('error');
  });

  it('treats a stream that never terminated as truncated and explains why', () => {
    const facts = factsOf(
      sse([
        created('resp_9'),
        ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: 'partial' }],
      ]),
    );
    expect(facts.terminal).toBeNull();
    expect(facts.terminated).toBe(false);
    expect(facts.truncated).toBe(true);
    expect(facts.assembledText).toBe('partial');
    expect(facts.anomalies.join(' ')).toContain('without a terminal event');
    expect(classifyTerminal(facts)).toBe('missing');
  });

  it('reports duplicates and a response.created that did not come first', () => {
    const facts = factsOf(
      sse([
        ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_a' } }],
        created('resp_a'),
        ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_a' } }],
        ['response.quantum_flux', { type: 'response.quantum_flux', output_index: 0 }],
        completed('resp_a'),
      ]),
    );
    expect(facts.createdIsFirstDecoded).toBe(false);
    expect(facts.anomalies.join(' ')).toContain('duplicate');
    // The unknown event is recorded as unknown, either in its own list or as an anomaly.
    expect(facts.unknownEventTypes.includes('response.quantum_flux') || facts.anomalies.join(' ').includes('quantum_flux')).toBe(true);
    expect(facts.types).toContain('response.quantum_flux');
  });

  it('handles the [DONE] sentinel, heartbeats and an empty stream', () => {
    const withSentinel = factsOf(
      ': heartbeat\n\n' +
        sse([created('resp_b'), completed('resp_b')]) +
        'data: [DONE]\n\n',
    );
    expect(withSentinel.doneSentinelSeen).toBe(true);
    expect(withSentinel.commentFrames).toBe(1);
    expect(withSentinel.types).toEqual(['response.created', 'response.completed']);

    const empty = factsOf('');
    expect(empty.empty).toBe(true);
    expect(empty.terminated).toBe(false);
    expect(factsOf('event: a\ndata: {"a":1}\n\n').empty).toBe(false);
  });
});

describe('event vocabulary and payload schemas', () => {
  it('knows the terminal types and rejects unknown event names', () => {
    expect(isTerminalType('response.completed')).toBe(true);
    expect(isTerminalType('response.output_text.delta')).toBe(false);
    expect(TERMINAL_EVENT_TYPES.has('response.failed')).toBe(true);
    expect(isKnownEventType('response.output_item.added')).toBe(true);
    expect(isKnownEventType('response.quantum_flux')).toBe(false);
  });

  it('parses a response envelope and refuses non-objects', () => {
    const good = parseResponseEnvelope({ id: 'resp_1', object: 'response', status: 'completed', model: 'gpt-5-codex', output: [] });
    expect(good.ok).toBe(true);
    expect(good.ok && good.value.id).toBe('resp_1');
    expect(parseResponseEnvelope(null).ok).toBe(false);
    expect(parseResponseEnvelope('not an envelope').ok).toBe(false);
    expect(parseResponseEnvelope(42).ok).toBe(false);
  });

  it('accepts a function_call item with and without a call_id', () => {
    const withId = parseFunctionCallItem({ type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' });
    expect(withId.ok).toBe(true);
    expect(withId.ok && withId.value.call_id).toBe('c1');
    // call_id is optional at the schema level: the missing-call_id defect is a
    // state-machine finding, not a parse failure.
    expect(parseFunctionCallItem({ type: 'function_call', name: 'f', arguments: '{}' }).ok).toBe(true);
    expect(parseFunctionCallItem({ type: 'not_a_function_call' }).ok).toBe(false);
  });

  it('parses a message item and rejects a bare type tag', () => {
    const good = parseMessageItem({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] });
    expect(good.ok).toBe(true);
    expect(parseMessageItem(null).ok).toBe(false);
  });

  it('parses JSON defensively', () => {
    expect(safeJsonParse('{"a":1}')).toEqual({ a: 1 });
    expect(safeJsonParse('  [1,2]  ')).toEqual([1, 2]);
    expect(safeJsonParse('{oops')).toBeUndefined();
    expect(safeJsonParse('')).toBeUndefined();
  });
});

describe('text extraction helpers', () => {
  it('joins the text and refusal parts of a message item', () => {
    const text = extractMessageText({ type: 'message', content: [{ type: 'output_text', text: 'hi 中文' }, { type: 'refusal', refusal: 'no' }] });
    expect(text).toContain('hi 中文');
    expect(text).toContain('no');
  });

  it('prefers the flat output_text field when the envelope carries one', () => {
    expect(extractOutputText({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }], output_text: 'flat' })).toBe('flat');
  });
});
