/**
 * D01-09: same-frame tool name assembly.
 *
 * A single Chat Completions frame may carry several `delta.tool_calls`
 * entries, each a fragment: a name prefix, an argument chunk, the rest of the
 * name. The translation must announce the tool (Anthropic `content_block_start`
 * or Responses `response.output_item.added`) only once the name is complete:
 * the announcement is buffered until a frame without any name fragment (the
 * name-complete signal) or the finish, and then the full name is announced
 * with the buffered arguments replayed after it.
 *
 * The other translators are scanned by SF-08: Chat -> Chat pass-through is
 * frame-for-frame, and the Responses/Messages upstream surfaces carry atomic
 * names, so only the two Chat-upstream translators need the buffering.
 */
import { describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway/server.js';
import type { GatewayHandle } from '../src/gateway/types.js';
import {
  parseSseText,
  startUpstream,
  writeSseHead,
  type ParsedSse,
  type StubUpstream,
} from './support/gateway-stub.js';

type Protocol = 'openai-chat-completions' | 'openai-responses';

interface Fixture {
  upstream: StubUpstream;
  gateway: GatewayHandle;
}

async function fixture(handler: Parameters<typeof startUpstream>[0], protocol: Protocol): Promise<Fixture> {
  const upstream = await startUpstream(handler);
  const gateway = await createGateway({
    port: 0,
    defaultModel: 'chat-model',
    routes: [{ model: 'chat-model', upstreamUrl: upstream.url, protocol, upstreamModel: 'gpt-upstream' }],
  });
  return { upstream, gateway };
}

async function close(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

function feedFrames(res: Parameters<Parameters<typeof startUpstream>[0]>[1], frames: string[]): void {
  writeSseHead(res);
  res.write(frames.join(''));
  res.end();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function postChat(gateway: GatewayHandle, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function postResponses(gateway: GatewayHandle, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${gateway.url}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function postMessages(gateway: GatewayHandle, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${gateway.url}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hi' }], ...body }),
  });
}

const CHAT_DONE = 'data: [DONE]\n\n';

function chatChunk(
  delta: Record<string, unknown>,
  options: { finishReason?: string | null } = {},
): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-same-frame',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'gpt-upstream',
    choices: [{ index: 0, delta, finish_reason: options.finishReason ?? null }],
  })}\n\n`;
}

/** One Chat frame with several tool-call fragments, in the given order. */
function callsChunk(calls: Array<Record<string, unknown>>, options: { finishReason?: string | null } = {}): string {
  return chatChunk({ tool_calls: calls }, options);
}

function fragment(
  index: number,
  options: { id?: string; name?: string; arguments?: string },
): Record<string, unknown> {
  const fn: Record<string, unknown> = {};
  if (options.name !== undefined) fn['name'] = options.name;
  if (options.arguments !== undefined) fn['arguments'] = options.arguments;
  const call: Record<string, unknown> = { index, type: 'function', function: fn };
  if (options.id !== undefined) call['id'] = options.id;
  return call;
}

function eventAt(events: ParsedSse[], name: string): ParsedSse[] {
  return events.filter((event) => event.event === name);
}

function indexOfEvent(events: ParsedSse[], predicate: (event: ParsedSse) => boolean): number {
  return events.findIndex(predicate);
}

function toolArgumentsByIndex(events: ParsedSse[]): Map<number, string> {
  const args = new Map<number, string>();
  for (const event of eventAt(events, 'content_block_delta')) {
    const delta = event.json?.['delta'];
    if (!isRecord(delta) || delta['type'] !== 'input_json_delta') continue;
    const index = typeof event.json?.['index'] === 'number' ? (event.json?.['index'] as number) : 0;
    const partial = typeof delta['partial_json'] === 'string' ? delta['partial_json'] : '';
    args.set(index, (args.get(index) ?? '') + partial);
  }
  return args;
}

describe('D01-09 same-frame tool name assembly', () => {
  it('SF-01 chat -> messages: a name completed after arguments in the same frame is announced whole', async () => {
    const frame = callsChunk([
      fragment(0, { id: 'call_a', name: 'rea' }),
      fragment(0, { arguments: '{"pa' }),
      fragment(0, { name: 'd_file' }),
      fragment(0, { arguments: 'th":"a"}' }),
    ]);
    const f = await fixture(
      (_req, res) => feedFrames(res, [chatChunk({ role: 'assistant' }), frame, chatChunk({}, { finishReason: 'tool_calls' }), CHAT_DONE]),
      'openai-chat-completions',
    );
    try {
      const response = await postMessages(f.gateway, { model: 'chat-model' });
      const events = parseSseText(await response.text());
      const starts = eventAt(events, 'content_block_start').filter(
        (event) => isRecord(event.json?.['content_block']) && event.json?.['content_block']?.['type'] === 'tool_use',
      );
      expect(starts.map((event) => event.json?.['content_block'])).toEqual([
        { type: 'tool_use', id: 'call_a', name: 'read_file', input: {} },
      ]);
      const startAt = indexOfEvent(events, (event) => event.event === 'content_block_start' && event.json?.['index'] === starts[0]?.json?.['index']);
      const firstDeltaAt = indexOfEvent(events, (event) => event.event === 'content_block_delta');
      expect(startAt).toBeGreaterThanOrEqual(0);
      expect(firstDeltaAt).toBeGreaterThan(startAt);
      const args = toolArgumentsByIndex(events);
      expect(args.get(starts[0]?.json?.['index'] as number)).toBe('{"path":"a"}');
      expect(eventAt(events, 'content_block_stop')).toHaveLength(1);
    } finally {
      await close(f);
    }
  });

  it('SF-02 chat -> messages: two calls interleaved in one frame keep whole names and order', async () => {
    const frame = callsChunk([
      fragment(0, { id: 'call_a', name: 'read' }),
      fragment(1, { id: 'call_b', name: 'ad' }),
      fragment(0, { arguments: '{"pa' }),
      fragment(1, { arguments: '{"x":' }),
      fragment(0, { name: '_file' }),
      fragment(1, { name: 'd' }),
      fragment(0, { arguments: 'th":"a"}' }),
      fragment(1, { arguments: '1}' }),
    ]);
    const f = await fixture(
      (_req, res) => feedFrames(res, [chatChunk({ role: 'assistant' }), frame, chatChunk({}, { finishReason: 'tool_calls' }), CHAT_DONE]),
      'openai-chat-completions',
    );
    try {
      const response = await postMessages(f.gateway, { model: 'chat-model' });
      const events = parseSseText(await response.text());
      const starts = eventAt(events, 'content_block_start').filter(
        (event) => isRecord(event.json?.['content_block']) && event.json?.['content_block']?.['type'] === 'tool_use',
      );
      expect(starts.map((event) => event.json?.['content_block'])).toEqual([
        { type: 'tool_use', id: 'call_a', name: 'read_file', input: {} },
        { type: 'tool_use', id: 'call_b', name: 'add', input: {} },
      ]);
      const indexA = starts[0]?.json?.['index'] as number;
      const indexB = starts[1]?.json?.['index'] as number;
      const args = toolArgumentsByIndex(events);
      expect(args.get(indexA)).toBe('{"path":"a"}');
      expect(args.get(indexB)).toBe('{"x":1}');
      const firstDeltaAt = indexOfEvent(events, (event) => event.event === 'content_block_delta');
      const lastStartAt = indexOfEvent(events, (event) => event === starts[1]);
      expect(firstDeltaAt).toBeGreaterThan(lastStartAt);
    } finally {
      await close(f);
    }
  });

  it('SF-03 chat -> messages: a name fragment then a name-free frame announces with the buffered arguments', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      callsChunk([fragment(0, { id: 'call_a', name: 'rea' }), fragment(0, { arguments: '{"pa' })]),
      callsChunk([fragment(0, { name: 'd_file' })]),
      callsChunk([fragment(0, { arguments: 'th":"a"}' })]),
      chatChunk({}, { finishReason: 'tool_calls' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postMessages(f.gateway, { model: 'chat-model' });
      const events = parseSseText(await response.text());
      const starts = eventAt(events, 'content_block_start').filter(
        (event) => isRecord(event.json?.['content_block']) && event.json?.['content_block']?.['type'] === 'tool_use',
      );
      expect(starts.map((event) => (event.json?.['content_block'] as Record<string, unknown>)?.['name'])).toEqual([
        'read_file',
      ]);
      const args = toolArgumentsByIndex(events);
      expect(args.get(starts[0]?.json?.['index'] as number)).toBe('{"path":"a"}');
    } finally {
      await close(f);
    }
  });

  it('SF-04 chat -> messages: finish flushes a buffered block when the last frame carried a name fragment', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      callsChunk(
        [
          fragment(0, { id: 'call_a', name: 'rea' }),
          fragment(0, { arguments: '{"pa' }),
          fragment(0, { name: 'd_file' }),
          fragment(0, { arguments: 'th":"a"}' }),
        ],
        { finishReason: 'tool_calls' },
      ),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postMessages(f.gateway, { model: 'chat-model' });
      const events = parseSseText(await response.text());
      const starts = eventAt(events, 'content_block_start').filter(
        (event) => isRecord(event.json?.['content_block']) && event.json?.['content_block']?.['type'] === 'tool_use',
      );
      expect(starts.map((event) => (event.json?.['content_block'] as Record<string, unknown>)?.['name'])).toEqual([
        'read_file',
      ]);
      const args = toolArgumentsByIndex(events);
      expect(args.get(starts[0]?.json?.['index'] as number)).toBe('{"path":"a"}');
      expect(events.filter((event) => event.event === 'message_stop')).toHaveLength(1);
    } finally {
      await close(f);
    }
  });

  it('SF-05 chat -> responses: a name completed after arguments in the same frame is announced whole', async () => {
    const frame = callsChunk([
      fragment(0, { id: 'call_a', name: 'rea' }),
      fragment(0, { arguments: '{"pa' }),
      fragment(0, { name: 'd_file' }),
      fragment(0, { arguments: 'th":"a"}' }),
    ]);
    const f = await fixture(
      (_req, res) => feedFrames(res, [chatChunk({ role: 'assistant' }), frame, chatChunk({}, { finishReason: 'tool_calls' }), CHAT_DONE]),
      'openai-chat-completions',
    );
    try {
      const response = await postResponses(f.gateway, { model: 'chat-model', stream: true, input: 'hi' });
      const events = parseSseText(await response.text());
      const added = eventAt(events, 'response.output_item.added').filter(
        (event) => isRecord(event.json?.['item']) && event.json?.['item']?.['type'] === 'function_call',
      );
      expect(added.map((event) => {
        const item = event.json?.['item'] as Record<string, unknown>;
        return { call_id: item['call_id'], name: item['name'] };
      })).toEqual([{ call_id: 'call_a', name: 'read_file' }]);
      const addedAt = events.indexOf(added[0] as ParsedSse);
      const firstDeltaAt = indexOfEvent(
        events,
        (event) => event.event === 'response.function_call_arguments.delta',
      );
      expect(firstDeltaAt).toBeGreaterThan(addedAt);
      const deltas = eventAt(events, 'response.function_call_arguments.delta').map((event) => event.json?.['delta']);
      expect(deltas.join('')).toBe('{"path":"a"}');
      const done = eventAt(events, 'response.output_item.done').find(
        (event) => isRecord(event.json?.['item']) && event.json?.['item']?.['type'] === 'function_call',
      );
      expect((done?.json?.['item'] as Record<string, unknown>)?.['name']).toBe('read_file');
      const completed = eventAt(events, 'response.completed')[0];
      const output = (completed?.json?.['response'] as Record<string, unknown>)?.['output'] as Array<
        Record<string, unknown>
      >;
      expect(output[0]?.['name']).toBe('read_file');
    } finally {
      await close(f);
    }
  });

  it('SF-06 chat -> responses: two calls interleaved in one frame announce whole names per call', async () => {
    const frame = callsChunk([
      fragment(0, { id: 'call_a', name: 'read' }),
      fragment(1, { id: 'call_b', name: 'ad' }),
      fragment(0, { arguments: '{"pa' }),
      fragment(1, { arguments: '{"x":' }),
      fragment(0, { name: '_file' }),
      fragment(1, { name: 'd' }),
      fragment(0, { arguments: 'th":"a"}' }),
      fragment(1, { arguments: '1}' }),
    ]);
    const f = await fixture(
      (_req, res) => feedFrames(res, [chatChunk({ role: 'assistant' }), frame, chatChunk({}, { finishReason: 'tool_calls' }), CHAT_DONE]),
      'openai-chat-completions',
    );
    try {
      const response = await postResponses(f.gateway, { model: 'chat-model', stream: true, input: 'hi' });
      const events = parseSseText(await response.text());
      const added = eventAt(events, 'response.output_item.added').filter(
        (event) => isRecord(event.json?.['item']) && event.json?.['item']?.['type'] === 'function_call',
      );
      expect(added.map((event) => {
        const item = event.json?.['item'] as Record<string, unknown>;
        return { call_id: item['call_id'], name: item['name'] };
      })).toEqual([
        { call_id: 'call_a', name: 'read_file' },
        { call_id: 'call_b', name: 'add' },
      ]);
      const byItem = new Map<string, string>();
      for (const event of eventAt(events, 'response.function_call_arguments.delta')) {
        const itemId = event.json?.['item_id'] as string;
        byItem.set(itemId, (byItem.get(itemId) ?? '') + (event.json?.['delta'] as string));
      }
      expect(byItem.get('fc_0')).toBe('{"path":"a"}');
      expect(byItem.get('fc_1')).toBe('{"x":1}');
    } finally {
      await close(f);
    }
  });

  it('SF-07 chat -> responses: finish flushes buffered items with the full name', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      callsChunk([
        fragment(0, { id: 'call_a', name: 'rea' }),
        fragment(0, { arguments: '{"pa' }),
        fragment(0, { name: 'd_file' }),
        fragment(0, { arguments: 'th":"a"}' }),
      ], { finishReason: 'tool_calls' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, { model: 'chat-model', stream: true, input: 'hi' });
      const events = parseSseText(await response.text());
      const added = eventAt(events, 'response.output_item.added').filter(
        (event) => isRecord(event.json?.['item']) && event.json?.['item']?.['type'] === 'function_call',
      );
      expect(added.map((event) => (event.json?.['item'] as Record<string, unknown>)?.['name'])).toEqual([
        'read_file',
      ]);
      const deltas = eventAt(events, 'response.function_call_arguments.delta').map((event) => event.json?.['delta']);
      expect(deltas.join('')).toBe('{"path":"a"}');
      expect(eventAt(events, 'response.completed')).toHaveLength(1);
    } finally {
      await close(f);
    }
  });

  it('SF-08 chat -> chat pass-through keeps a same-frame interleaving exactly as sent', async () => {
    const frame = callsChunk([
      fragment(0, { id: 'call_a', name: 'read' }),
      fragment(0, { arguments: '{"pa' }),
      fragment(0, { name: '_file' }),
      fragment(0, { arguments: 'th":"a"}' }),
    ]);
    const f = await fixture(
      (_req, res) => feedFrames(res, [frame, chatChunk({}, { finishReason: 'tool_calls' }), CHAT_DONE]),
      'openai-chat-completions',
    );
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const events = parseSseText(await response.text());
      expect(events.filter((event) => event.data !== '[DONE]')).toHaveLength(2);
      const first = events[0];
      const choices = first?.json?.['choices'] as Array<Record<string, unknown>>;
      const delta = choices[0]?.['delta'] as Record<string, unknown>;
      expect(delta['tool_calls']).toEqual([
        { index: 0, type: 'function', id: 'call_a', function: { name: 'read' } },
        { index: 0, type: 'function', function: { arguments: '{"pa' } },
        { index: 0, type: 'function', function: { name: '_file' } },
        { index: 0, type: 'function', function: { arguments: 'th":"a"}' } },
      ]);
    } finally {
      await close(f);
    }
  });
});
