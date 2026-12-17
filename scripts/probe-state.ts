/**
 * Temporary probe (not part of the shipped tool): prints what `analyzeStream`
 * and `classifyTerminal` really report for a set of hand-written streams, so the
 * unit tests can assert ground truth instead of my guesses.
 */
import { parseSseString } from '../src/sse.js';
import { analyzeStream, classifyTerminal, extractMessageText, extractOutputText } from '../src/validators/state.js';
import { parseFunctionCallItem, parseResponseEnvelope, safeJsonParse } from '../src/validators/schemas.js';

function sse(events: Array<[string, unknown]>): string {
  return events
    .map(([event, payload]) => `event: ${event}\ndata: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`)
    .join('');
}

const CASES: Array<[string, string]> = [
  [
    'clean',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_1', model: 'gpt-5-codex' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_1', role: 'assistant' } }],
      ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: 'Hello' }],
      ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: ' world' }],
      ['response.output_text.done', { type: 'response.output_text.done', output_index: 0, text: 'Hello world' }],
      ['response.completed', { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello world' }] }], usage: { input_tokens: 11, output_tokens: 2, total_tokens: 13 } } }],
    ]),
  ],
  [
    'tool-call-with-deltas',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_2' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_1', name: 'get_weather', arguments: '' } }],
      ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"city":' }],
      ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '"Beijing"}' }],
      ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'call_abc', name: 'get_weather', arguments: '{"city":"Beijing"}' } }],
      ['response.completed', { type: 'response.completed', response: { id: 'resp_2', status: 'completed', output: [{ type: 'function_call', call_id: 'call_abc', name: 'get_weather', arguments: '{"city":"Beijing"}' }] } }],
    ]),
  ],
  [
    'done-item-only-name-and-call-id',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_3' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_2', name: 'lookup' } }],
      ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"q":"x"}' }],
      ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_2', name: 'lookup', call_id: 'call_xyz' } }],
      ['response.completed', { type: 'response.completed', response: { id: 'resp_3', status: 'completed' } }],
    ]),
  ],
  [
    'never-done-no-call-id',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_4' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_3', name: 'get_weather', arguments: '' } }],
      ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"city":"Beijing"}' }],
      ['response.completed', { type: 'response.completed', response: { id: 'resp_4', status: 'completed' } }],
    ]),
  ],
  [
    'no-name-at-all',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_5' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_4', call_id: 'call_noname' } }],
      ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_4', call_id: 'call_noname', arguments: '{}' } }],
      ['response.completed', { type: 'response.completed', response: { id: 'resp_5', status: 'completed' } }],
    ]),
  ],
  [
    'replacement-char',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_6' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_6' } }],
      ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: '北京\uFFFD天气' }],
      ['response.completed', { type: 'response.completed', response: { id: 'resp_6', status: 'completed' } }],
    ]),
  ],
  [
    'failed',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_7' } }],
      ['response.failed', { type: 'response.failed', response: { id: 'resp_7', status: 'failed', error: { code: 'server_error', message: 'upstream exploded' } } }],
    ]),
  ],
  ['incomplete', sse([['response.incomplete', { type: 'response.incomplete', response: { id: 'resp_8', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }]])],
  ['error-event', sse([['error', { type: 'error', code: 'invalid_api_key', message: 'bad key', param: null }]])],
  [
    'no-terminal',
    sse([
      ['response.created', { type: 'response.created', response: { id: 'resp_9' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_9' } }],
      ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: 'partial' }],
    ]),
  ],
  [
    'anomalies',
    sse([
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_a' } }],
      ['response.created', { type: 'response.created', response: { id: 'resp_a' } }],
      ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_a' } }],
      ['response.quantum_flux', { type: 'response.quantum_flux', output_index: 0 }],
      ['response.completed', { type: 'response.completed', response: { id: 'resp_a', status: 'completed' } }],
    ]),
  ],
  [
    'done-sentinel-and-comment',
    ': heartbeat\n\n' + sse([['response.created', { type: 'response.created', response: { id: 'resp_b' } }], ['response.completed', { type: 'response.completed', response: { id: 'resp_b', status: 'completed' } }]]) + 'data: [DONE]\n\n',
  ],
];

for (const [name, text] of CASES) {
  const parsed = parseSseString(text);
  const facts = analyzeStream(parsed.frames);
  console.log(
    JSON.stringify(
      {
        name,
        frames: facts.frames,
        types: facts.types,
        firstType: facts.firstType,
        createdSeen: facts.createdSeen,
        createdIsFirstDecoded: facts.createdIsFirstDecoded,
        addedCount: facts.outputItemAddedCount,
        itemTypes: facts.outputItemTypes,
        textDeltaCount: facts.textDeltaCount,
        assembledText: facts.assembledText,
        reportedText: facts.reportedText,
        terminal: facts.terminal,
        terminalSuccess: facts.terminalSuccess,
        terminated: facts.terminated,
        truncated: facts.truncated,
        empty: facts.empty,
        doneSentinelSeen: facts.doneSentinelSeen,
        commentFrames: facts.commentFrames,
        multilineDataFrames: facts.multilineDataFrames,
        seqIssues: facts.sequenceNumberIssues,
        reasoningItems: facts.reasoningItems,
        toolCalls: facts.toolCalls.map((call) => ({
          outputIndex: call.outputIndex,
          itemId: call.itemId,
          callId: call.callId,
          name: call.name,
          argsText: call.argsText,
          deltaCount: call.deltaCount,
          initialArgs: call.initialArgs,
          completeWithoutDeltas: call.completeWithoutDeltas,
          missingName: call.missingName,
          missingCallId: call.missingCallId,
          parsedArgs: call.parsedArgs,
        })),
        anomalies: facts.anomalies,
        undecodableFrames: facts.undecodableFrames,
        replacementCharacters: facts.replacementCharacters,
        parseIssues: parsed.issues,
        classify: classifyTerminal(facts),
      },
      null,
      0,
    ),
  );
}

console.log('--- helpers');
console.log(
  'extractMessageText:',
  JSON.stringify(extractMessageText({ type: 'message', content: [{ type: 'output_text', text: 'hi 中文' }, { type: 'refusal', refusal: 'no' }] })),
);
console.log('extractOutputText:', JSON.stringify(extractOutputText({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }], output_text: 'flat' })));
console.log('safeJsonParse ok:', JSON.stringify(safeJsonParse('{"a":1}')));
console.log('safeJsonParse bad:', JSON.stringify(safeJsonParse('{oops')));
console.log(
  'parseResponseEnvelope good:',
  JSON.stringify(
    parseResponseEnvelope({ id: 'resp_1', object: 'response', status: 'completed', model: 'gpt-5-codex', output: [] }),
  ),
);
console.log('parseResponseEnvelope bad:', JSON.stringify(parseResponseEnvelope({ object: 'response' })));
console.log('parseFunctionCallItem good:', JSON.stringify(parseFunctionCallItem({ type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' })));
console.log('parseFunctionCallItem no call_id:', JSON.stringify(parseFunctionCallItem({ type: 'function_call', name: 'f', arguments: '{}' })));
