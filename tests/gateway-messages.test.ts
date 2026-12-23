/**
 * 0.5 acceptance M01-M05 and the protocol/routing matrix for the Anthropic
 * Messages entry (docs/acceptance-0.5.md).
 */
import { describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway/server.js';
import type { GatewayHandle, GatewayOptions, GatewayRoute } from '../src/gateway/types.js';
import {
  jsonReply,
  parseSseText,
  responsesEnvelope,
  sseFrame,
  startUpstream,
  textItem,
  textStreamEvents,
  usageOf,
  writeSseHead,
  type StubRequest,
  type StubUpstream,
} from './support/gateway-stub.js';

interface Fixture {
  upstream: StubUpstream;
  gateway: GatewayHandle;
}

async function fixture(
  handler: Parameters<typeof startUpstream>[0],
  routes: GatewayRoute[] | null = null,
  extra: Partial<GatewayOptions> = {},
): Promise<Fixture> {
  const upstream = await startUpstream(handler);
  const resolved: GatewayRoute[] = routes ?? [
    { model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' },
    { model: 'claude-native', upstreamUrl: upstream.url, protocol: 'anthropic-messages', upstreamModel: 'claude-upstream' },
  ];
  const gateway = await createGateway({
    port: 0,
    defaultModel: 'claude-sonnet',
    routes: resolved,
    ...extra,
  });
  return { upstream, gateway };
}

async function teardown(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

async function postMessages(gateway: GatewayHandle, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${gateway.url}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function postJson(url: string, body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

function firstResponseUpstream(text: string, usage: Record<string, unknown> = { input_tokens: 11, output_tokens: 4, total_tokens: 15, input_tokens_details: { cached_tokens: 6 } }): Parameters<typeof startUpstream>[0] {
  return (_req: StubRequest, res) => {
    jsonReply(res, 200, responsesEnvelope('resp_m01', 'completed', [textItem(text)], { usage }));
  };
}

function userMessages(text: string): Array<Record<string, unknown>> {
  return [{ role: 'user', content: text }];
}

describe('M01 Messages non-streaming text (entry Messages, upstream Responses)', () => {
  it('translates the request to /v1/responses and returns an Anthropic message', async () => {
    const f = await fixture(firstResponseUpstream('Hello from upstream'));
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 32, messages: userMessages('Say hi') });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['type']).toBe('message');
      expect(body['role']).toBe('assistant');
      expect(body['model']).toBe('claude-sonnet');
      expect(body['id']).toBe('msg_resp_m01');
      expect(body['content']).toEqual([{ type: 'text', text: 'Hello from upstream' }]);
      expect(body['stop_reason']).toBe('end_turn');
      expect(body['stop_sequence']).toBeNull();

      expect(f.upstream.requests).toHaveLength(1);
      const sent = f.upstream.requests[0];
      expect(sent?.url).toBe('/v1/responses');
      expect(sent?.body?.['model']).toBe('gpt-upstream');
      expect(sent?.body?.['stream']).toBe(false);
      expect(sent?.body?.['store']).toBe(false);
      expect(sent?.body?.['max_output_tokens']).toBe(32);
      expect(sent?.body?.['input']).toEqual([
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Say hi' }] },
      ]);
    } finally {
      await teardown(f);
    }
  });

  it('maps incomplete max_output_tokens to stop_reason max_tokens', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(
        res,
        200,
        responsesEnvelope('resp_inc', 'incomplete', [textItem('partial')], { incomplete_details: { reason: 'max_output_tokens' } }),
      );
    });
    try {
      const result = await postJson(`${f.gateway.url}/v1/messages`, { model: 'claude-sonnet', max_tokens: 5, messages: userMessages('hi') });
      expect(result.status).toBe(200);
      expect(result.json['stop_reason']).toBe('max_tokens');
      expect(result.json['content']).toEqual([{ type: 'text', text: 'partial' }]);
    } finally {
      await teardown(f);
    }
  });
});

describe('M02 Messages streaming text (entry Messages, upstream Responses)', () => {
  it('emits the frozen Anthropic SSE sequence', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      for (const frame of textStreamEvents('Hello world')) res.write(frame);
      // Events after response.completed are ignored, never forwarded.
      res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_stream', content_index: 0, delta: 'late' }));
      res.end();
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 32, stream: true, messages: userMessages('Say hi') });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const events = parseSseText(await response.text());
      expect(events.map((e) => e.event)).toEqual([
        'message_start',
        'content_block_start',
        'content_block_delta',
        'content_block_stop',
        'message_delta',
        'message_stop',
      ]);
      expect(events[0]?.json?.['type']).toBe('message_start');
      const message = events[0]?.json?.['message'] as Record<string, unknown>;
      expect(message['id']).toBe('msg_resp_stream_text');
      expect(message['model']).toBe('claude-sonnet');
      expect(message['role']).toBe('assistant');
      expect(events[1]?.json?.['index']).toBe(0);
      expect(events[1]?.json?.['content_block']).toEqual({ type: 'text', text: '' });
      expect(events[2]?.json?.['index']).toBe(0);
      expect(events[2]?.json?.['delta']).toEqual({ type: 'text_delta', text: 'Hello world' });
      expect(events[3]?.json).toEqual({ type: 'content_block_stop', index: 0 });
      expect(events[4]?.json?.['delta']).toEqual({ stop_reason: 'end_turn', stop_sequence: null });
      expect(events[5]?.json).toEqual({ type: 'message_stop' });
      expect(events).toHaveLength(6);
    } finally {
      await teardown(f);
    }
  });
});

describe('M03 system and message history', () => {
  it('maps a string system to instructions and preserves the whole history in order', async () => {
    const f = await fixture(firstResponseUpstream('ok'));
    try {
      await postMessages(f.gateway, {
        model: 'claude-sonnet',
        max_tokens: 16,
        system: 'You are terse.',
        messages: [
          { role: 'user', content: 'first question' },
          { role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
          { role: 'user', content: [{ type: 'text', text: 'second question' }] },
        ],
      });
      const sent = f.upstream.requests[0]?.body;
      expect(sent?.['instructions']).toBe('You are terse.');
      expect(sent?.['input']).toEqual([
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'first question' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'first answer' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'second question' }] },
      ]);
    } finally {
      await teardown(f);
    }
  });

  it('joins an array system with blank lines and keeps multiple text blocks of one turn', async () => {
    const f = await fixture(firstResponseUpstream('ok'));
    try {
      await postMessages(f.gateway, {
        model: 'claude-sonnet',
        max_tokens: 16,
        system: [
          { type: 'text', text: 'Part A' },
          { type: 'text', text: 'Part B' },
        ],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] }],
      });
      const sent = f.upstream.requests[0]?.body;
      expect(sent?.['instructions']).toBe('Part A\n\nPart B');
      expect(sent?.['input']).toEqual([
        {
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: 'one' },
            { type: 'input_text', text: 'two' },
          ],
        },
      ]);
    } finally {
      await teardown(f);
    }
  });
});

describe('M04 model and parameter mapping', () => {
  it('forwards temperature, top_p and tools; maps tool_choice variants', async () => {
    const f = await fixture(firstResponseUpstream('ok'));
    try {
      await postMessages(f.gateway, {
        model: 'claude-sonnet',
        max_tokens: 100,
        temperature: 0.2,
        top_p: 0.9,
        tools: [
          {
            name: 'read_file',
            description: 'Read a file',
            input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
          },
        ],
        tool_choice: { type: 'tool', name: 'read_file', disable_parallel_tool_use: true },
        messages: userMessages('go'),
      });
      const sent = f.upstream.requests[0]?.body;
      expect(sent?.['temperature']).toBe(0.2);
      expect(sent?.['top_p']).toBe(0.9);
      expect(sent?.['tools']).toEqual([
        {
          type: 'function',
          name: 'read_file',
          description: 'Read a file',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      ]);
      expect(sent?.['tool_choice']).toEqual({ type: 'function', name: 'read_file' });
      expect(sent?.['parallel_tool_calls']).toBe(false);
    } finally {
      await teardown(f);
    }
  });

  it('maps auto / any / none tool_choice and the default when tools are absent', async () => {
    const f = await fixture(firstResponseUpstream('ok'));
    try {
      const choices: Array<[Record<string, unknown>, unknown]> = [
        [{ type: 'auto' }, 'auto'],
        [{ type: 'any' }, 'required'],
        [{ type: 'none' }, 'none'],
      ];
      for (const [choice, expected] of choices) {
        await postMessages(f.gateway, {
          model: 'claude-sonnet',
          max_tokens: 8,
          tool_choice: choice,
          messages: userMessages('x'),
        });
        const sent = f.upstream.requests[f.upstream.requests.length - 1]?.body;
        expect(sent?.['tool_choice']).toEqual(expected);
      }
      await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 8, messages: userMessages('x') });
      const bare = f.upstream.requests[f.upstream.requests.length - 1]?.body;
      expect(bare?.['tools']).toBeUndefined();
      expect(bare?.['tool_choice']).toBeUndefined();
    } finally {
      await teardown(f);
    }
  });

  it('uses the alias target route and echoes the requested model and messages id', async () => {
    const f = await fixture(firstResponseUpstream('aliased'), null, { aliases: { 'sonnet-latest': 'claude-sonnet' } });
    try {
      const result = await postJson(`${f.gateway.url}/v1/messages`, { model: 'sonnet-latest', max_tokens: 8, messages: userMessages('x') });
      expect(result.status).toBe(200);
      expect(result.json['model']).toBe('sonnet-latest');
      expect(f.upstream.requests[0]?.body?.['model']).toBe('gpt-upstream');
    } finally {
      await teardown(f);
    }
  });

  it('uses the default model route when the request omits model', async () => {
    const f = await fixture(firstResponseUpstream('def'));
    try {
      const result = await postJson(`${f.gateway.url}/v1/messages`, { max_tokens: 8, messages: userMessages('x') });
      expect(result.status).toBe(200);
      expect(result.json['model']).toBe('claude-sonnet');
      expect(f.upstream.requests[0]?.body?.['model']).toBe('gpt-upstream');
    } finally {
      await teardown(f);
    }
  });

  it('selects the upstream per explicit model', async () => {
    const upstreamA = await startUpstream((_req, res) => jsonReply(res, 200, responsesEnvelope('resp_a', 'completed', [textItem('from a')])));
    const upstreamB = await startUpstream((_req, res) => jsonReply(res, 200, responsesEnvelope('resp_b', 'completed', [textItem('from b')])));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'model-a',
      routes: [
        { model: 'model-a', upstreamUrl: upstreamA.url, protocol: 'openai-responses', upstreamModel: 'up-a' },
        { model: 'model-b', upstreamUrl: upstreamB.url, protocol: 'openai-responses', upstreamModel: 'up-b' },
      ],
    });
    try {
      const a = await postJson(`${gateway.url}/v1/messages`, { model: 'model-a', max_tokens: 8, messages: userMessages('x') });
      const b = await postJson(`${gateway.url}/v1/messages`, { model: 'model-b', max_tokens: 8, messages: userMessages('x') });
      expect(a.json['id']).toBe('msg_resp_a');
      expect(b.json['id']).toBe('msg_resp_b');
      expect(upstreamA.requests[0]?.body?.['model']).toBe('up-a');
      expect(upstreamB.requests[0]?.body?.['model']).toBe('up-b');
    } finally {
      await gateway.close();
      await upstreamA.close();
      await upstreamB.close();
    }
  });
});

describe('M05 usage mapping', () => {
  it('maps input/output/cached tokens to Anthropic usage fields', async () => {
    const f = await fixture(firstResponseUpstream('u'));
    try {
      const result = await postJson(`${f.gateway.url}/v1/messages`, { model: 'claude-sonnet', max_tokens: 8, messages: userMessages('x') });
      expect(result.json['usage']).toEqual({ input_tokens: 11, output_tokens: 4, cache_read_input_tokens: 6 });
    } finally {
      await teardown(f);
    }
  });

  it('defaults missing usage to zeros and omits cache_read when there is no cache hit', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, { id: 'resp_u', status: 'completed', output: [textItem('u')] });
    });
    try {
      const result = await postJson(`${f.gateway.url}/v1/messages`, { model: 'claude-sonnet', max_tokens: 8, messages: userMessages('x') });
      expect(result.json['usage']).toEqual({ input_tokens: 0, output_tokens: 0 });
    } finally {
      await teardown(f);
    }
  });
});

describe('Messages entry with a Messages upstream (passthrough)', () => {
  const anthropicReply: Record<string, unknown> = {
    id: 'msg_native_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-upstream',
    content: [{ type: 'text', text: 'native ok' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 3, output_tokens: 2 },
  };

  it('passes the body through, replacing only the model, and forwards Anthropic headers', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, anthropicReply));
    try {
      const response = await postMessages(f.gateway, {
        model: 'claude-native',
        max_tokens: 16,
        system: 'native system',
        messages: userMessages('hello'),
        tools: [{ name: 't', input_schema: { type: 'object', properties: {} } }],
        metadata: { user_id: 'u1' },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['id']).toBe('msg_native_1');

      const sent = f.upstream.requests[0];
      expect(sent?.url).toBe('/v1/messages');
      expect(sent?.body?.['model']).toBe('claude-upstream');
      expect(sent?.body?.['system']).toBe('native system');
      expect(sent?.body?.['messages']).toEqual(userMessages('hello'));
      expect(sent?.body?.['tools']).toEqual([{ name: 't', input_schema: { type: 'object', properties: {} } }]);
      expect(sent?.body?.['metadata']).toEqual({ user_id: 'u1' });
      expect(sent?.headers['anthropic-version']).toBe('2023-06-01');
    } finally {
      await teardown(f);
    }
  });

  it('forwards the inbound key and anthropic-version to a Messages upstream', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, anthropicReply));
    try {
      const response = await fetch(`${f.gateway.url}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'sk-inbound-123', 'anthropic-version': '2024-10-22', 'anthropic-beta': 'tools-2024-04-04' },
        body: JSON.stringify({ model: 'claude-native', max_tokens: 16, messages: userMessages('hello') }),
      });
      expect(response.status).toBe(200);
      const sent = f.upstream.requests[0];
      expect(sent?.headers['x-api-key']).toBe('sk-inbound-123');
      expect(sent?.headers['anthropic-version']).toBe('2024-10-22');
      expect(sent?.headers['anthropic-beta']).toBe('tools-2024-04-04');
    } finally {
      await teardown(f);
    }
  });

  it('streams Messages SSE through unchanged', async () => {
    const nativeSequence = [
      sseFrame('message_start', { type: 'message_start', message: { ...anthropicReply, content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 0 } } }),
      sseFrame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      sseFrame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'native stream' } }),
      sseFrame('content_block_stop', { type: 'content_block_stop', index: 0 }),
      sseFrame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }),
      sseFrame('message_stop', { type: 'message_stop' }),
    ].join('');
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.end(nativeSequence);
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-native', max_tokens: 16, stream: true, messages: userMessages('hello') });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(nativeSequence);
    } finally {
      await teardown(f);
    }
  });

  it('streaming usage is carried on message_delta (usage output_tokens)', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      for (const frame of textStreamEvents('hello', { usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } })) res.write(frame);
      res.end();
    });
    try {
      const response = await postMessages(f.gateway, { model: 'claude-sonnet', max_tokens: 16, stream: true, messages: userMessages('hello') });
      const events = parseSseText(await response.text());
      const delta = events.find((event) => event.event === 'message_delta');
      expect(delta?.json?.['usage']).toEqual({ input_tokens: 5, output_tokens: 2 });
      expect(usageOf(events[0])['input_tokens']).toBe(5);
      expect(usageOf(events[0])['output_tokens']).toBe(0);
    } finally {
      await teardown(f);
    }
  });
});
