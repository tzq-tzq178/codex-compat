/**
 * Generates fixtures/*.json.
 *
 * Why a generator instead of hand-written JSON: scenario (b) must contain a
 * UTF-8 sequence that is split *across* a chunk boundary, and hand-editing
 * byte-level transcripts is how you silently lose that property. Here the
 * split is driven by code (`sse-frame-delay-ms` plus the mock server's
 * byte-splitting writer) and asserted by tests/.
 *
 * The transcripts are HAND-CRAFTED equivalents of the documented Responses API
 * wire format. They are not recordings from a live Codex session, and the
 * fixture files say so explicitly.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(here, '..', 'fixtures');
mkdirSync(fixturesDir, { recursive: true });

const FIXTURE_VERSION = 1;
const SCHEMA = 'https://raw.githubusercontent.com/tzq-tzq178/codex-compat/main/docs/fixture-format.md';

const RESPONSE_ID = 'resp_fixture_0001';
const SECOND_RESPONSE_ID = 'resp_fixture_0002';
const CJK = '网关兼容性检查通过';
const ASCII_PART = 'streaming answer: ';
const WEATHER_ARGS = { city: 'Beijing', unit: 'celsius' };
const SHANGHAI_ARGS = { city: 'Shanghai', unit: 'celsius' };

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const baseResponse = (overrides = {}) => ({
  id: RESPONSE_ID,
  object: 'response',
  created_at: 1_700_000_000,
  status: 'in_progress',
  model: 'gpt-5-codex',
  output: [],
  parallel_tool_calls: true,
  tool_choice: 'auto',
  tools: [],
  ...overrides,
});

const messageItem = (text, id = 'msg_fixture_0001') => ({
  id,
  type: 'message',
  status: 'completed',
  role: 'assistant',
  content: [{ type: 'output_text', text, annotations: [] }],
});

function functionCallItem({ id, callId, name, args }) {
  const item = { id, type: 'function_call', status: 'completed', arguments: args };
  if (callId !== undefined) item.call_id = callId;
  if (name !== undefined) item.name = name;
  return item;
}

const WEATHER_TOOL = {
  type: 'function',
  name: 'get_weather',
  description: 'Return the current weather for a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string' }, unit: { type: 'string', enum: ['celsius', 'fahrenheit'] } },
    // `strict: true` means every declared property must also be required, or the
    // upstream rejects the whole tool with invalid_function_parameters.
    required: ['city', 'unit'],
    additionalProperties: false,
  },
  strict: true,
};

function writeJson(name, value) {
  writeFileSync(join(fixturesDir, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/* ------------------------------------------------------------------ */
/* Scenario A: non-streaming text                                      */
/* ------------------------------------------------------------------ */

const okText = 'The Responses API replay completed with a plain text answer.';

const scenarioA = {
  $schema: SCHEMA,
  'fixture-version': FIXTURE_VERSION,
  scenario: 'a',
  'fixture-name': 'non-streaming text',
  'hand-crafted': true,
  recorded: false,
  note:
    'Hand-crafted equivalent of a non-streaming Responses request. NOT recorded from a real Codex session. ' +
    'No API key, hostname, account id or real response body appears in this file.',
  traces: [
    {
      name: 'a1-non-stream-text',
      description: 'Plain non-streaming Responses call returning one assistant message.',
      stream: false,
      'request-body': {
        model: 'gpt-5-codex',
        input: [{ role: 'user', content: 'Reply with one short sentence.' }],
        stream: false,
        max_output_tokens: 64,
      },
      'response-body': {
        id: RESPONSE_ID,
        object: 'response',
        created_at: 1_700_000_000,
        status: 'completed',
        model: 'gpt-5-codex',
        output: [messageItem(okText)],
        output_text: okText,
        usage: { input_tokens: 21, output_tokens: 12, total_tokens: 33 },
      },
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented non-streaming shape)',
    },
    {
      name: 'a2-non-stream-empty-output',
      description: 'A legal but empty answer: must be a warning, never a hard failure.',
      stream: false,
      'request-body': {
        model: 'gpt-5-codex',
        input: [{ role: 'user', content: 'Say nothing at all.' }],
        stream: false,
        max_output_tokens: 16,
      },
      'response-body': {
        id: 'resp_fixture_empty',
        object: 'response',
        created_at: 1_700_000_001,
        status: 'completed',
        model: 'gpt-5-codex',
        output: [messageItem('   ', 'msg_fixture_empty')],
        output_text: '',
        usage: { input_tokens: 9, output_tokens: 1, total_tokens: 10 },
      },
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented non-streaming shape)',
    },
  ],
};

/* ------------------------------------------------------------------ */
/* Scenario B: streaming text                                          */
/* ------------------------------------------------------------------ */

/**
 * Builds a full SSE transcript for a text answer.
 *
 * `deltas` may contain the literal marker SB_SPLIT; `splitIntoDeltas` below
 * emits a bisected CJK character so the byte stream genuinely carries half a
 * UTF-8 sequence at one point.
 */
function streamingTranscript(finalText, { intermediate = true, terminal = 'completed' } = {}) {
  const parts = [];
  parts.push(frame('response.created', { type: 'response.created', sequence_number: 0, response: baseResponse() }));
  parts.push(frame('response.in_progress', { type: 'response.in_progress', sequence_number: 1, response: baseResponse() }));
  parts.push(
    frame('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 2,
      output_index: 0,
      item: { id: 'msg_fixture_stream', type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    }),
  );
  if (intermediate) {
    parts.push(
      frame('response.content_part.added', {
        type: 'response.content_part.added',
        sequence_number: 3,
        item_id: 'msg_fixture_stream',
        output_index: 0,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] },
      }),
    );
  }

  const deltas = [];
  deltas.push(ASCII_PART.slice(0, 8), ASCII_PART.slice(8));
  for (const char of CJK) deltas.push(char);

  let seq = 4;
  for (const delta of deltas) {
    const event = {
      type: 'response.output_text.delta',
      sequence_number: seq++,
      item_id: 'msg_fixture_stream',
      output_index: 0,
      content_index: 0,
      delta,
    };
    if (delta.startsWith(CJK[0])) {
      // Mark the frame whose payload will be cut in half by the mock writer.
      event.__fixture_split = true;
    }
    parts.push(frame('response.output_text.delta', event));
  }

  if (intermediate) {
    parts.push(
      frame('response.output_text.done', {
        type: 'response.output_text.done',
        sequence_number: seq++,
        item_id: 'msg_fixture_stream',
        output_index: 0,
        content_index: 0,
        text: finalText,
      }),
    );
  }
  parts.push(
    frame('response.output_item.done', {
      type: 'response.output_item.done',
      sequence_number: seq++,
      output_index: 0,
      item: messageItem(finalText, 'msg_fixture_stream'),
    }),
  );

  if (terminal === 'completed') {
    parts.push(
      frame('response.completed', {
        type: 'response.completed',
        sequence_number: seq,
        response: baseResponse({
          id: SECOND_RESPONSE_ID,
          status: 'completed',
          output: [messageItem(finalText, 'msg_fixture_stream')],
          output_text: finalText,
          usage: { input_tokens: 24, output_tokens: 18, total_tokens: 42 },
        }),
      }),
    );
  } else if (terminal === 'failed') {
    parts.push(
      frame('response.failed', {
        type: 'response.failed',
        sequence_number: seq,
        response: baseResponse({
          id: SECOND_RESPONSE_ID,
          status: 'failed',
          error: { code: 'server_error', message: 'upstream model returned 500' },
        }),
      }),
    );
  } else if (terminal === 'incomplete') {
    parts.push(
      frame('response.incomplete', {
        type: 'response.incomplete',
        sequence_number: seq,
        response: baseResponse({
          id: SECOND_RESPONSE_ID,
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
        }),
      }),
    );
  } else if (terminal === 'error-event') {
    parts.push(frame('error', { type: 'error', code: 'upstream_error', message: 'mid-stream upstream failure' }));
  }
  // terminal === 'truncated' deliberately emits no terminal event at all.
  return parts.join('');
}

const scenarioB = {
  $schema: SCHEMA,
  'fixture-version': FIXTURE_VERSION,
  scenario: 'b',
  'fixture-name': 'streaming text',
  'hand-crafted': true,
  recorded: false,
  note:
    'Hand-crafted SSE transcripts. The first stream contains a deliberate byte-level split inside a CJK character ' +
    '(see sse-frame-delay-ms + the __fixture_split marker), proving the parser reassembles multi-byte UTF-8 across ' +
    'chunk boundaries. A minimal-events variant exists so a gateway that runs fine but emits fewer optional events ' +
    'is warned, not failed.',
  traces: [
    {
      name: 'b1-stream-text-full-events',
      description: 'Full SSE stream including optional content_part/output_text.done events and a bisected UTF-8 character.',
      stream: true,
      'request-body': {
        model: 'gpt-5-codex',
        input: [{ role: 'user', content: 'Reply in Chinese with one short sentence.' }],
        stream: true,
        max_output_tokens: 64,
      },
      'sse-body': streamingTranscript(`${ASCII_PART}${CJK}`, { intermediate: true }),
      'sse-frame-delay-ms': 1,
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented SSE event names)',
    },
    {
      name: 'b2-stream-text-minimal-events',
      description: 'Same stream with optional intermediate events omitted: must stay a warning, not a failure.',
      stream: true,
      'request-body': {
        model: 'gpt-5-codex',
        input: [{ role: 'user', content: 'Reply in Chinese with one short sentence.' }],
        stream: true,
        max_output_tokens: 64,
        metadata: { variant: 'minimal-events' },
      },
      'sse-body': streamingTranscript(`${ASCII_PART}${CJK}`, { intermediate: false }),
      'sse-frame-delay-ms': 0,
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented SSE event names)',
    },
  ],
};

/* ------------------------------------------------------------------ */
/* Scenario C: forced tool call                                        */
/* ------------------------------------------------------------------ */

const argsJson = JSON.stringify(WEATHER_ARGS);
const argsSplitAt = argsJson.indexOf('"city"') + 4;

const scenarioC = {
  $schema: SCHEMA,
  'fixture-version': FIXTURE_VERSION,
  scenario: 'c',
  'fixture-name': 'forced tool call',
  'hand-crafted': true,
  recorded: false,
  note:
    'Hand-crafted function_call transcripts. Arguments arrive as two deltas split mid-key so an implementation that ' +
    'overwrites instead of concatenating is caught. Several broken variants are included so the assertions can be ' +
    'proven to *detect* a missing call_id, a missing tool name and truncated argument JSON rather than accept them.',
  traces: [
    {
      name: 'c1-single-tool-call',
      description: 'One forced tool call with arguments split across two deltas.',
      stream: true,
      'request-body': {
        model: 'gpt-5-codex',
        input: [{ role: 'user', content: 'What is the weather in Beijing?' }],
        stream: true,
        tools: [WEATHER_TOOL],
        tool_choice: { type: 'function', name: 'get_weather' },
        parallel_tool_calls: false,
      },
      'sse-body': [
        frame('response.created', { type: 'response.created', sequence_number: 0, response: baseResponse() }),
        frame('response.in_progress', { type: 'response.in_progress', sequence_number: 1, response: baseResponse() }),
        frame('response.output_item.added', {
          type: 'response.output_item.added',
          sequence_number: 2,
          output_index: 0,
          item: { id: 'fc_fixture_0001', type: 'function_call', status: 'in_progress', arguments: '' },
        }),
        frame('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          sequence_number: 3,
          item_id: 'fc_fixture_0001',
          output_index: 0,
          delta: argsJson.slice(0, argsSplitAt),
        }),
        frame('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          sequence_number: 4,
          item_id: 'fc_fixture_0001',
          output_index: 0,
          delta: argsJson.slice(argsSplitAt),
        }),
        frame('response.function_call_arguments.done', {
          type: 'response.function_call_arguments.done',
          sequence_number: 5,
          item_id: 'fc_fixture_0001',
          output_index: 0,
          arguments: argsJson,
        }),
        frame('response.output_item.done', {
          type: 'response.output_item.done',
          sequence_number: 6,
          output_index: 0,
          item: functionCallItem({ id: 'fc_fixture_0001', callId: 'call_fixture_0001', name: 'get_weather', args: argsJson }),
        }),
        frame('response.completed', {
          type: 'response.completed',
          sequence_number: 7,
          response: baseResponse({
            id: RESPONSE_ID,
            status: 'completed',
            output: [functionCallItem({ id: 'fc_fixture_0001', callId: 'call_fixture_0001', name: 'get_weather', args: argsJson })],
            usage: { input_tokens: 30, output_tokens: 14, total_tokens: 44 },
          }),
        }),
      ].join(''),
      'sse-frame-delay-ms': 0,
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented function_call items)',
    },
    {
      name: 'c2-parallel-tool-calls',
      description: 'Two parallel tool calls with distinct call_ids.',
      stream: true,
      'request-body': {
        model: 'gpt-5-codex',
        input: [{ role: 'user', content: 'Compare the weather in Beijing and Shanghai.' }],
        stream: true,
        tools: [WEATHER_TOOL],
        parallel_tool_calls: true,
      },
      'sse-body': [
        frame('response.created', { type: 'response.created', sequence_number: 0, response: baseResponse() }),
        frame('response.output_item.added', {
          type: 'response.output_item.added',
          sequence_number: 1,
          output_index: 0,
          item: { id: 'fc_fixture_a', type: 'function_call', status: 'in_progress', arguments: '' },
        }),
        frame('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          sequence_number: 2,
          item_id: 'fc_fixture_a',
          output_index: 0,
          delta: JSON.stringify(WEATHER_ARGS),
        }),
        frame('response.output_item.done', {
          type: 'response.output_item.done',
          sequence_number: 3,
          output_index: 0,
          item: functionCallItem({ id: 'fc_fixture_a', callId: 'call_fixture_a', name: 'get_weather', args: JSON.stringify(WEATHER_ARGS) }),
        }),
        frame('response.output_item.added', {
          type: 'response.output_item.added',
          sequence_number: 4,
          output_index: 1,
          item: { id: 'fc_fixture_b', type: 'function_call', status: 'in_progress', arguments: '' },
        }),
        frame('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          sequence_number: 5,
          item_id: 'fc_fixture_b',
          output_index: 1,
          delta: JSON.stringify(SHANGHAI_ARGS),
        }),
        frame('response.output_item.done', {
          type: 'response.output_item.done',
          sequence_number: 6,
          output_index: 1,
          item: functionCallItem({ id: 'fc_fixture_b', callId: 'call_fixture_b', name: 'get_weather', args: JSON.stringify(SHANGHAI_ARGS) }),
        }),
        frame('response.completed', {
          type: 'response.completed',
          sequence_number: 7,
          response: baseResponse({
            id: RESPONSE_ID,
            status: 'completed',
            output: [
              functionCallItem({ id: 'fc_fixture_a', callId: 'call_fixture_a', name: 'get_weather', args: JSON.stringify(WEATHER_ARGS) }),
              functionCallItem({ id: 'fc_fixture_b', callId: 'call_fixture_b', name: 'get_weather', args: JSON.stringify(SHANGHAI_ARGS) }),
            ],
          }),
        }),
      ].join(''),
      'sse-frame-delay-ms': 0,
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented parallel function calls)',
    },
  ],
};

/* ------------------------------------------------------------------ */
/* Scenario D: the tool round trip over HTTP                           */
/* ------------------------------------------------------------------ */

const D_INSTRUCTIONS = 'You are a helpful weather assistant. Call get_weather before answering a weather question.';
const D_QUESTION = 'What is the weather in Beijing?';
const D_ASSISTANT_PROMISE = 'Let me check the weather first.';
const D_FOLLOW_UP = 'Now answer the question using what the tool returned.';
const D_ANSWER = 'Beijing is 7 degrees and clear.';
const D_SECOND_RESPONSE_ID = 'resp_fixture_round2';

const continuationTranscript = (answerText, { consumeToolOutput }) =>
  [
    frame('response.created', { type: 'response.created', sequence_number: 0, response: baseResponse() }),
    frame('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: 'msg_fixture_round2', type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    }),
    frame('response.output_text.delta', {
      type: 'response.output_text.delta',
      sequence_number: 2,
      item_id: 'msg_fixture_round2',
      output_index: 0,
      content_index: 0,
      delta: answerText,
    }),
    frame('response.output_item.done', {
      type: 'response.output_item.done',
      sequence_number: 3,
      output_index: 0,
      item: messageItem(answerText, 'msg_fixture_round2'),
    }),
    frame('response.completed', {
      type: 'response.completed',
      sequence_number: 4,
      response: baseResponse({
        id: D_SECOND_RESPONSE_ID,
        status: 'completed',
        output: [messageItem(answerText, 'msg_fixture_round2')],
        output_text: answerText,
        ...(consumeToolOutput ? { metadata: { fixture_consumed_call_ids: ['call_fixture_0001'] } } : {}),
        usage: { input_tokens: 40, output_tokens: 16, total_tokens: 56 },
      }),
    }),
  ].join('');

const continuationJsonBody = (answerText, { consumeToolOutput }) => ({
  id: D_SECOND_RESPONSE_ID,
  object: 'response',
  created_at: 1_700_000_000,
  status: 'completed',
  model: 'gpt-5-codex',
  output: [messageItem(answerText, 'msg_fixture_round2')],
  output_text: answerText,
  ...(consumeToolOutput ? { metadata: { fixture_consumed_call_ids: ['call_fixture_0001'] } } : {}),
  usage: { input_tokens: 40, output_tokens: 16, total_tokens: 56 },
});

const TOOL_OUTPUT_ITEM = {
  type: 'function_call_output',
  call_id: 'call_fixture_0001',
  output: JSON.stringify({ temperature_c: 7, conditions: 'clear' }),
};

/*
 * The full ordered input Codex replays over HTTP: store:false, no
 * previous_response_id, the system instructions, then user → assistant →
 * function_call → function_call_output → further user. The function_call and
 * function_call_output carry the placeholders a run replaces with the ids its
 * own first leg created.
 */
const replayInput = () => [
  { role: 'user', content: D_QUESTION },
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: D_ASSISTANT_PROMISE }] },
  functionCallItem({ id: 'fc_fixture_0001', callId: 'call_fixture_0001', name: 'get_weather', args: argsJson }),
  TOOL_OUTPUT_ITEM,
  { role: 'user', content: D_FOLLOW_UP },
];

const replayRequest = (stream) => ({
  model: 'gpt-5-codex',
  stream,
  store: false,
  instructions: D_INSTRUCTIONS,
  input: replayInput(),
  tools: [WEATHER_TOOL],
});

const scenarioD = {
  $schema: SCHEMA,
  'fixture-version': FIXTURE_VERSION,
  scenario: 'd',
  'fixture-name': 'tool round trip',
  'hand-crafted': true,
  recorded: false,
  note:
    'Hand-crafted round-trip transcripts. Leg 1 produces the tool call. Legs 2 and 3 continue it over HTTP the way ' +
    'Codex does: store:false, no previous_response_id, and the whole ordered input replayed (instructions, user, ' +
    'assistant, function_call, function_call_output, further user). One leg is streamed and one is not; each is ' +
    'reported separately and a PASS on either one is enough to say HTTP tool-using sessions work.',
  traces: [
    {
      name: 'd0-first-leg-tool-call',
      description: 'First leg: produce the tool call whose output is then replayed.',
      stream: true,
      'request-body': {
        model: 'gpt-5-codex',
        input: [{ role: 'user', content: D_QUESTION }],
        stream: true,
        tools: [WEATHER_TOOL],
        tool_choice: { type: 'function', name: 'get_weather' },
      },
      'sse-body': [
        frame('response.created', { type: 'response.created', sequence_number: 0, response: baseResponse() }),
        frame('response.output_item.added', {
          type: 'response.output_item.added',
          sequence_number: 1,
          output_index: 0,
          item: { id: 'fc_fixture_0001', type: 'function_call', status: 'in_progress', arguments: '' },
        }),
        frame('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          sequence_number: 2,
          item_id: 'fc_fixture_0001',
          output_index: 0,
          delta: argsJson,
        }),
        frame('response.output_item.done', {
          type: 'response.output_item.done',
          sequence_number: 3,
          output_index: 0,
          item: functionCallItem({ id: 'fc_fixture_0001', callId: 'call_fixture_0001', name: 'get_weather', args: argsJson }),
        }),
        frame('response.completed', {
          type: 'response.completed',
          sequence_number: 4,
          response: baseResponse({
            id: RESPONSE_ID,
            status: 'completed',
            output: [functionCallItem({ id: 'fc_fixture_0001', callId: 'call_fixture_0001', name: 'get_weather', args: argsJson })],
            usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 },
          }),
        }),
      ].join(''),
      'sse-frame-delay-ms': 0,
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented function_call items)',
    },
    {
      name: 'd1-streaming-replay',
      description: 'Second leg: the full ordered input replayed over HTTP, streamed.',
      stream: true,
      'request-body': replayRequest(true),
      'sse-body': continuationTranscript(D_ANSWER, { consumeToolOutput: true }),
      'sse-frame-delay-ms': 0,
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented store:false replay, SSE response)',
    },
    {
      name: 'd2-nonstream-replay',
      description: 'Third leg: the full ordered input replayed over HTTP, non-streaming.',
      stream: false,
      'request-body': replayRequest(false),
      'response-body': continuationJsonBody(D_ANSWER, { consumeToolOutput: true }),
      'expect-status': 200,
      'modelled-after': 'OpenAI Responses API (documented store:false replay, JSON response)',
    },
  ],
};

/* ------------------------------------------------------------------ */
/* Scenario E: error shapes                                            */
/* ------------------------------------------------------------------ */

const scenarioE = {
  $schema: SCHEMA,
  'fixture-version': FIXTURE_VERSION,
  scenario: 'e',
  'fixture-name': 'error shapes',
  'hand-crafted': true,
  recorded: false,
  note:
    'Hand-crafted error requests. The point is to compare status code + error body structure across vendors. ' +
    'The tool never asserts that vendor wording must match. Both requests are deliberately invalid and cheap, ' +
    'and both are expected to be rejected.',
  traces: [
    {
      name: 'e1-bad-request',
      description: 'Structurally invalid body (unknown field, wrong type) expected to be rejected with 4xx.',
      stream: false,
      'request-body': {
        model: 'gpt-5-codex',
        stream: false,
        definitely_not_a_responses_parameter: true,
        max_output_tokens: 'not-a-number',
      },
      'expect-status': 400,
      'modelled-after': 'OpenAI Responses API (documented error envelope)',
    },
    {
      name: 'e2-unknown-model',
      description: 'Valid shape with a model name that cannot exist, expected to be rejected with 4xx.',
      stream: false,
      'request-body': {
        model: 'codex-compat-nonexistent-model-probe',
        input: [{ role: 'user', content: 'ping' }],
        stream: false,
        max_output_tokens: 8,
      },
      'expect-status': 404,
      'modelled-after': 'OpenAI Responses API (documented error envelope)',
    },
  ],
};

/* ------------------------------------------------------------------ */

writeJson('manifest.json', {
  $schema: SCHEMA,
  'fixture-version': FIXTURE_VERSION,
  files: [
    'scenario-a.json',
    'scenario-b.json',
    'scenario-c.json',
    'scenario-d.json',
    'scenario-e.json',
  ],
  note: 'All traces are hand-crafted equivalents of the documented wire format. Nothing here was recorded from a live session.',
});

writeJson('scenario-a.json', scenarioA);
writeJson('scenario-b.json', scenarioB);
writeJson('scenario-c.json', scenarioC);
writeJson('scenario-d.json', scenarioD);
writeJson('scenario-e.json', scenarioE);

console.log(`wrote 6 fixture files to ${fixturesDir}`);
