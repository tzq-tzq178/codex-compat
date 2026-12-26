/**
 * 0.5 acceptance T01-T07: tool_use / tool_result through the Messages entry.
 */
import { describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway/server.js';
import type { GatewayHandle, GatewayOptions, GatewayRoute } from '../src/gateway/types.js';
import {
  functionCallItem,
  jsonReply,
  parseSseText,
  responsesEnvelope,
  sseFrame,
  startUpstream,
  textItem,
  toolStreamEvents,
  writeSseHead,
  type StubUpstream,
} from './support/gateway-stub.js';

interface Fixture {
  upstream: StubUpstream;
  gateway: GatewayHandle;
}

async function fixture(
  handler: Parameters<typeof startUpstream>[0],
  extra: Partial<GatewayOptions> = {},
  routes: GatewayRoute[] | null = null,
): Promise<Fixture> {
  const upstream = await startUpstream(handler);
  const resolved: GatewayRoute[] = routes ?? [
    { model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' },
  ];
  const gateway = await createGateway({ port: 0, defaultModel: 'claude-sonnet', routes: resolved, ...extra });
  return { upstream, gateway };
}

async function teardown(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

const READ_TOOL = {
  name: 'read_file',
  description: 'Read a file',
  input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

function toolUseBlock(id: string, name: string, input: Record<string, unknown>): Record<string, unknown> {
  return { type: 'tool_use', id, name, input };
}

function toolResultBlock(id: string, content: string, isError = false): Record<string, unknown> {
  return { type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: content }], is_error: isError };
}

async function postMessages(gateway: GatewayHandle, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${gateway.url}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('T01 single tool call (non-streaming)', () => {
  it('returns one tool_use block with the upstream call_id, name and parsed input', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, responsesEnvelope('resp_t01', 'completed', [functionCallItem('read_file', 'call_1', '{"path":"a.txt"}')]));
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, tools: [READ_TOOL], messages: [{ role: 'user', content: 'read a.txt' }] });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['stop_reason']).toBe('tool_use');
      expect(body['content']).toEqual([{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } }]);
      expect(f.upstream.requests[0]?.body?.['tools']).toEqual([
        { type: 'function', name: 'read_file', description: 'Read a file', parameters: READ_TOOL.input_schema },
      ]);
    } finally {
      await teardown(f);
    }
  });

  it('rejects upstream arguments that are not valid JSON instead of inventing an empty object', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, responsesEnvelope('resp_badargs', 'completed', [functionCallItem('read_file', 'call_1', '{"path":')]));
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, messages: [{ role: 'user', content: 'x' }] });
      expect(response.status).toBe(502);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['content']).toBeUndefined();
    } finally {
      await teardown(f);
    }
  });
});

describe('T02 streaming tool arguments', () => {
  it('streams input_json_delta chunks that concatenate to valid JSON under one stable index', async () => {
    const chunks = ['{"pa', 'th":', '"a.txt"}'];
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      for (const frame of toolStreamEvents([{ name: 'read_file', callId: 'call_1', argsChunks: chunks }])) res.write(frame);
      res.end();
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, stream: true, tools: [READ_TOOL], messages: [{ role: 'user', content: 'read' }] });
      expect(response.status).toBe(200);
      const events = parseSseText(await response.text());
      expect(events.map((e) => e.event)).toEqual([
        'message_start',
        'content_block_start',
        'content_block_delta',
        'content_block_delta',
        'content_block_delta',
        'content_block_stop',
        'message_delta',
        'message_stop',
      ]);
      expect(events[1]?.json?.['index']).toBe(0);
      expect(events[1]?.json?.['content_block']).toEqual({ type: 'tool_use', id: 'call_1', name: 'read_file', input: {} });
      const deltas = events.filter((e) => e.event === 'content_block_delta').map((e) => e.json?.['delta'] as Record<string, unknown>);
      expect(deltas.map((d) => d['type'])).toEqual(['input_json_delta', 'input_json_delta', 'input_json_delta']);
      expect(deltas.map((d) => d['partial_json'])).toEqual(chunks);
      expect(deltas.every((d) => typeof d['partial_json'] === 'string')).toBe(true);
      const joined = deltas.map((d) => String(d['partial_json'])).join('');
      expect(JSON.parse(joined)).toEqual({ path: 'a.txt' });
      expect(events[5]?.json?.['index']).toBe(0);
      expect((events[6]?.json?.['delta'] as Record<string, unknown>)['stop_reason']).toBe('tool_use');
      expect(events[6]?.json?.['usage']).toEqual({ input_tokens: 20, output_tokens: 7 });
      expect(events[7]?.json?.['type']).toBe('message_stop');
    } finally {
      await teardown(f);
    }
  });

  it('handles frames split across chunk boundaries without splitting the JSON delta', async () => {
    const f = await fixture(async (_req, res) => {
      writeSseHead(res);
      const all = toolStreamEvents([{ name: 'read_file', callId: 'call_1', argsChunks: ['{"path":', '"a.txt"}'] }]).join('');
      // Write in tiny slices so frame boundaries never align with chunk boundaries.
      for (let offset = 0; offset < all.length; offset += 7) {
        res.write(all.slice(offset, offset + 7));
        await new Promise((resolve) => setImmediate(resolve));
      }
      res.end();
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'x' }] });
      const events = parseSseText(await response.text());
      const joined = events
        .filter((e) => e.event === 'content_block_delta')
        .map((e) => String((e.json?.['delta'] as Record<string, unknown>)['partial_json'] ?? ''))
        .join('');
      expect(JSON.parse(joined)).toEqual({ path: 'a.txt' });
      expect(events.filter((e) => e.event === 'message_start')).toHaveLength(1);
      expect(events.filter((e) => e.event === 'content_block_stop')).toHaveLength(1);
      expect(events.filter((e) => e.event === 'message_stop')).toHaveLength(1);
      expect(events[events.length - 1]?.event).toBe('message_stop');
    } finally {
      await teardown(f);
    }
  });
});

describe('T03 tool_result round trip', () => {
  it('maps a tool_result block back to a function_call_output keyed by the original call_id', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, responsesEnvelope('resp_t03', 'completed', [textItem('The file says hello.')]));
    });
    try {
      const response = await postMessages(f.gateway, {
        model: 'claude-sonnet',
        max_tokens: 64,
        tools: [READ_TOOL],
        messages: [
          { role: 'user', content: 'read a.txt' },
          { role: 'assistant', content: [toolUseBlock('toolu_1', 'read_file', { path: 'a.txt' })] },
          { role: 'user', content: [toolResultBlock('toolu_1', 'hello from file')] },
        ],
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['stop_reason']).toBe('end_turn');
      expect(body['content']).toEqual([{ type: 'text', text: 'The file says hello.' }]);

      const input = f.upstream.requests[0]?.body?.['input'] as Array<Record<string, unknown>>;
      expect(input).toEqual([
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'read a.txt' }] },
        { type: 'function_call', call_id: 'toolu_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
        { type: 'function_call_output', call_id: 'toolu_1', output: 'hello from file' },
      ]);
    } finally {
      await teardown(f);
    }
  });

  it('never lets the assistant tool call id and the tool result id drift apart', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, responsesEnvelope('resp_ids', 'completed', [textItem('ok')]));
    });
    try {
      await postMessages(f.gateway, {
        model: 'claude-sonnet',
        max_tokens: 64,
        messages: [
          { role: 'user', content: 'x' },
          { role: 'assistant', content: [toolUseBlock('call_abc', 'calc', { n: 2 })] },
          { role: 'user', content: [toolResultBlock('call_abc', '4')] },
        ],
      });
      const input = f.upstream.requests[0]?.body?.['input'] as Array<Record<string, unknown>>;
      const call = input.find((i) => i['type'] === 'function_call');
      const output = input.find((i) => i['type'] === 'function_call_output');
      expect(call?.['call_id']).toBe('call_abc');
      expect(output?.['call_id']).toBe('call_abc');
    } finally {
      await teardown(f);
    }
  });
});

describe('T04 parallel tool calls', () => {
  it('returns multiple tool_use blocks preserving order and ids', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(
        res,
        200,
        responsesEnvelope('resp_parallel', 'completed', [
          functionCallItem('read_file', 'call_a', '{"path":"a.txt"}', 'fc_a'),
          functionCallItem('read_file', 'call_b', '{"path":"b.txt"}', 'fc_b'),
        ]),
      );
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, messages: [{ role: 'user', content: 'read both' }] });
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['stop_reason']).toBe('tool_use');
      expect(body['content']).toEqual([
        { type: 'tool_use', id: 'call_a', name: 'read_file', input: { path: 'a.txt' } },
        { type: 'tool_use', id: 'call_b', name: 'read_file', input: { path: 'b.txt' } },
      ]);
    } finally {
      await teardown(f);
    }
  });

  it('streams sequential tool blocks with stable distinct indexes and parseable arguments', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      const events = toolStreamEvents([
        { name: 'read_file', callId: 'call_a', argsChunks: ['{"path":', '"a.txt"}'] },
        { name: 'list_dir', callId: 'call_b', argsChunks: ['{"dir":', '"/tmp"}'] },
      ]);
      for (const frame of events) res.write(frame);
      res.end();
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'x' }] });
      const events = parseSseText(await response.text());
      const starts = events.filter((e) => e.event === 'content_block_start');
      expect(starts.map((e) => e.json?.['index'])).toEqual([0, 1]);
      expect(starts.map((e) => (e.json?.['content_block'] as Record<string, unknown>)['id'])).toEqual(['call_a', 'call_b']);
      const stops = events.filter((e) => e.event === 'content_block_stop');
      expect(stops.map((e) => e.json?.['index'])).toEqual([0, 1]);
      const deltaByIndex = new Map<number, string>();
      for (const e of events.filter((ev) => ev.event === 'content_block_delta')) {
        const index = e.json?.['index'] as number;
        const delta = e.json?.['delta'] as Record<string, unknown>;
        expect(delta['type']).toBe('input_json_delta');
        deltaByIndex.set(index, (deltaByIndex.get(index) ?? '') + String(delta['partial_json']));
      }
      expect(JSON.parse(deltaByIndex.get(0) ?? '')).toEqual({ path: 'a.txt' });
      expect(JSON.parse(deltaByIndex.get(1) ?? '')).toEqual({ dir: '/tmp' });
      const delta = events.find((e) => e.event === 'message_delta')?.json?.['delta'] as Record<string, unknown>;
      expect(delta['stop_reason']).toBe('tool_use');
    } finally {
      await teardown(f);
    }
  });

  it('returns two tool_result blocks as two function_call_outputs in order', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, responsesEnvelope('resp_par_out', 'completed', [textItem('a=1, b=2')]));
    });
    try {
      await postMessages(f.gateway, {
        model: 'claude-sonnet',
        max_tokens: 64,
        messages: [
          { role: 'user', content: 'both' },
          { role: 'assistant', content: [toolUseBlock('call_a', 'read_file', { path: 'a.txt' }), toolUseBlock('call_b', 'read_file', { path: 'b.txt' })] },
          { role: 'user', content: [toolResultBlock('call_a', 'a=1'), toolResultBlock('call_b', 'b=2')] },
        ],
      });
      const input = f.upstream.requests[0]?.body?.['input'] as Array<Record<string, unknown>>;
      expect(input.filter((i) => i['type'] === 'function_call_output')).toEqual([
        { type: 'function_call_output', call_id: 'call_a', output: 'a=1' },
        { type: 'function_call_output', call_id: 'call_b', output: 'b=2' },
      ]);
    } finally {
      await teardown(f);
    }
  });
});

describe('T05 multi-round tool loop', () => {
  it('supports two consecutive tool rounds and finishes with end_turn text', async () => {
    let call = 0;
    const f = await fixture((_req, res) => {
      call += 1;
      if (call === 1) {
        jsonReply(res, 200, responsesEnvelope('resp_1', 'completed', [functionCallItem('list_files', 'call_1', '{"dir":"."}')]));
      } else if (call === 2) {
        jsonReply(res, 200, responsesEnvelope('resp_2', 'completed', [functionCallItem('read_file', 'call_2', '{"path":"a.txt"}')]));
      } else {
        jsonReply(res, 200, responsesEnvelope('resp_3', 'completed', [textItem('Done: a.txt contains hello.')]));
      }
    });
    try {
      const tools = [
        { name: 'list_files', input_schema: { type: 'object', properties: { dir: { type: 'string' } } } },
        READ_TOOL,
      ];
      const r1 = (await (await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, tools, messages: [{ role: 'user', content: 'Fix the greeting.' }] })).json()) as Record<string, unknown>;
      expect(r1['stop_reason']).toBe('tool_use');
      const r1Content = r1['content'] as Array<Record<string, unknown>>;
      expect(r1Content[0]?.['id']).toBe('call_1');

      const history2 = [
        { role: 'user', content: 'Fix the greeting.' },
        { role: 'assistant', content: r1Content },
        { role: 'user', content: [toolResultBlock('call_1', 'a.txt')] },
      ];
      const r2 = (await (await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, tools, messages: history2 })).json()) as Record<string, unknown>;
      expect(r2['stop_reason']).toBe('tool_use');
      const r2Content = r2['content'] as Array<Record<string, unknown>>;
      expect(r2Content[0]?.['id']).toBe('call_2');

      const history3 = [...history2, { role: 'assistant', content: r2Content }, { role: 'user', content: [toolResultBlock('call_2', 'hello')] }];
      const r3 = (await (await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, tools, messages: history3 })).json()) as Record<string, unknown>;
      expect(r3['stop_reason']).toBe('end_turn');
      expect(r3['content']).toEqual([{ type: 'text', text: 'Done: a.txt contains hello.' }]);

      expect(f.upstream.requests).toHaveLength(3);
      const third = f.upstream.requests[2]?.body?.['input'] as Array<Record<string, unknown>>;
      expect(third.map((i) => i['type'])).toEqual([
        'message',
        'function_call',
        'function_call_output',
        'function_call',
        'function_call_output',
      ]);
      expect(third.filter((i) => i['type'] === 'function_call_output').map((i) => i['call_id'])).toEqual(['call_1', 'call_2']);
    } finally {
      await teardown(f);
    }
  });
});

describe('T06 text mixed with tool calls', () => {
  it('non-streaming: keeps text then tool_use and sets stop_reason tool_use', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(
        res,
        200,
        responsesEnvelope('resp_mix', 'completed', [textItem('Let me check a.txt.'), functionCallItem('read_file', 'call_1', '{"path":"a.txt"}', 'fc_1')]),
      );
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, messages: [{ role: 'user', content: 'x' }] });
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['stop_reason']).toBe('tool_use');
      expect(body['content']).toEqual([
        { type: 'text', text: 'Let me check a.txt.' },
        { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } },
      ]);
    } finally {
      await teardown(f);
    }
  });

  it('streaming: text block index 0 and tool block index 1, closed before message_delta', async () => {
    const frames = [
      sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_mix_stream', 'in_progress', []) }),
      sseFrame('response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { id: 'msg_1', type: 'message', status: 'in_progress', role: 'assistant', content: [] } }),
      sseFrame('response.content_part.added', { type: 'response.content_part.added', item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }),
      sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'Let me check ' }),
      sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'a.txt.' }),
      sseFrame('response.output_text.done', { type: 'response.output_text.done', item_id: 'msg_1', output_index: 0, content_index: 0, text: 'Let me check a.txt.' }),
      sseFrame('response.content_part.done', { type: 'response.content_part.done', item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: 'Let me check a.txt.', annotations: [] } }),
      sseFrame('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: textItem('Let me check a.txt.', 'msg_1') }),
      sseFrame('response.output_item.added', { type: 'response.output_item.added', output_index: 1, item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_1', name: 'read_file', arguments: '' } }),
      sseFrame('response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 1, delta: '{"path":' }),
      sseFrame('response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 1, delta: '"a.txt"}' }),
      sseFrame('response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: 'fc_1', output_index: 1, arguments: '{"path":"a.txt"}' }),
      sseFrame('response.output_item.done', { type: 'response.output_item.done', output_index: 1, item: functionCallItem('read_file', 'call_1', '{"path":"a.txt"}', 'fc_1') }),
      sseFrame('response.completed', {
        type: 'response.completed',
        response: responsesEnvelope('resp_mix_stream', 'completed', [textItem('Let me check a.txt.', 'msg_1'), functionCallItem('read_file', 'call_1', '{"path":"a.txt"}', 'fc_1')], {
          usage: { input_tokens: 15, output_tokens: 6, total_tokens: 21 },
        }),
      }),
    ];
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      for (const frame of frames) res.write(frame);
      res.end();
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'x' }] });
      const events = parseSseText(await response.text());
      expect(events.map((e) => e.event)).toEqual([
        'message_start',
        'content_block_start',
        'content_block_delta',
        'content_block_delta',
        'content_block_stop',
        'content_block_start',
        'content_block_delta',
        'content_block_delta',
        'content_block_stop',
        'message_delta',
        'message_stop',
      ]);
      expect(events[1]?.json?.['index']).toBe(0);
      expect(events[5]?.json?.['index']).toBe(1);
      expect(events[5]?.json?.['content_block']).toEqual({ type: 'tool_use', id: 'call_1', name: 'read_file', input: {} });
      const textDeltas = events.filter((e) => e.event === 'content_block_delta' && (e.json?.['delta'] as Record<string, unknown>)['type'] === 'text_delta');
      expect(textDeltas.map((e) => (e.json?.['delta'] as Record<string, unknown>)['text']).join('')).toBe('Let me check a.txt.');
      expect(textDeltas.every((e) => e.json?.['index'] === 0)).toBe(true);
      const jsonDeltas = events.filter((e) => e.event === 'content_block_delta' && (e.json?.['delta'] as Record<string, unknown>)['type'] === 'input_json_delta');
      expect(jsonDeltas.every((e) => e.json?.['index'] === 1)).toBe(true);
      expect(JSON.parse(jsonDeltas.map((e) => String((e.json?.['delta'] as Record<string, unknown>)['partial_json'])).join(''))).toEqual({ path: 'a.txt' });
      // Every block is closed before message_delta.
      const deltaIndex = events.findIndex((e) => e.event === 'message_delta');
      const lastStop = events.map((e) => e.event).lastIndexOf('content_block_stop');
      expect(lastStop).toBeLessThan(deltaIndex);
      expect(events.filter((e) => e.event === 'message_start')).toHaveLength(1);
      expect(events[deltaIndex]?.json?.['delta']).toMatchObject({ stop_reason: 'tool_use' });
      expect(events.filter((e) => e.event === 'message_stop')).toHaveLength(1);
    } finally {
      await teardown(f);
    }
  });
});

describe('T07 tool execution failure result', () => {
  it('passes an is_error tool_result back as function_call_output without turning it into a gateway error', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, responsesEnvelope('resp_err', 'completed', [textItem('I could not read b.txt.')]));
    });
    try {
      const response = await postMessages(f.gateway, {
        model: 'claude-sonnet',
        max_tokens: 64,
        messages: [
          { role: 'user', content: 'read b.txt' },
          { role: 'assistant', content: [toolUseBlock('call_9', 'read_file', { path: 'b.txt' })] },
          { role: 'user', content: [toolResultBlock('call_9', 'Error: ENOENT no such file or directory', true)] },
        ],
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['stop_reason']).toBe('end_turn');
      const input = f.upstream.requests[0]?.body?.['input'] as Array<Record<string, unknown>>;
      const result = input.find((i) => i['type'] === 'function_call_output');
      expect(result?.['call_id']).toBe('call_9');
      expect(result?.['output']).toBe('Error: ENOENT no such file or directory');
    } finally {
      await teardown(f);
    }
  });
});
