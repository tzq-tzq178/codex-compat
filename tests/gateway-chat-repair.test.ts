/**
 * 0.6 Chat Completions repair matrix (four rows).
 *
 * Row 01 request normalization: object function.arguments are normalized to a
 *          JSON string once; Chat Completions / Responses shorthand messages
 *          are expanded and keep their order and semantics.
 * Row 02 output mapping: a Responses function_call_output is read from its
 *          `output` field (never `content`), with the protocol's empty value.
 * Row 03 stream errors and endings: a malformed frame is reported, not
 *          swallowed; a missing protocol termination signal is a stream-incomplete
 *          error; a normal ending keeps the upstream finish reason.
 * Row 04 tool name assembly: name fragments are concatenated per call, in
 *          arrival order, and never leak into another call.
 */
import { describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway/server.js';
import type { GatewayHandle } from '../src/gateway/types.js';
import {
  functionCallItem,
  jsonReply,
  parseSseText,
  responsesEnvelope,
  sseFrame,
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
  options: { finishReason?: string | null; usage?: Record<string, unknown> } = {},
): string {
  const body: Record<string, unknown> = {
    id: 'chatcmpl-repair',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'gpt-upstream',
    choices: [{ index: 0, delta, finish_reason: options.finishReason ?? null }],
  };
  if (options.usage !== undefined) body['usage'] = options.usage;
  return `data: ${JSON.stringify(body)}\n\n`;
}

function toolChunk(index: number, options: { id?: string; name?: string; arguments?: string }): string {
  const fn: Record<string, unknown> = {};
  if (options.name !== undefined) fn['name'] = options.name;
  if (options.arguments !== undefined) fn['arguments'] = options.arguments;
  const call: Record<string, unknown> = { index, type: 'function', function: fn };
  if (options.id !== undefined) call['id'] = options.id;
  return chatChunk({ tool_calls: [call] });
}

interface ChatStreamOutcome {
  text: string;
  toolCalls: { index: number; id: string; name: string; arguments: string }[];
  finishReasons: string[];
  sawDone: boolean;
  errors: string[];
}

/** Independent client-side accumulation of chat.completion.chunk frames. */
function collectChatStream(frames: ParsedSse[]): ChatStreamOutcome {
  let text = '';
  const calls = new Map<number, { index: number; id: string; name: string; arguments: string }>();
  const finishReasons: string[] = [];
  let sawDone = false;
  const errors: string[] = [];
  for (const frame of frames) {
    if (frame.data === '[DONE]') {
      sawDone = true;
      continue;
    }
    if (frame.json === null) continue;
    if (frame.json['error'] !== undefined) {
      const err = frame.json['error'];
      errors.push(isRecord(err) && typeof err['message'] === 'string' ? err['message'] : 'stream error');
      continue;
    }
    const choices = frame.json['choices'];
    if (!Array.isArray(choices)) continue;
    for (const rawChoice of choices) {
      if (!isRecord(rawChoice)) continue;
      const delta = isRecord(rawChoice['delta']) ? rawChoice['delta'] : {};
      if (typeof delta['content'] === 'string') text += delta['content'];
      const toolCalls = delta['tool_calls'];
      if (Array.isArray(toolCalls)) {
        for (const rawCall of toolCalls) {
          if (!isRecord(rawCall)) continue;
          const index = typeof rawCall['index'] === 'number' ? rawCall['index'] : 0;
          let entry = calls.get(index);
          if (entry === undefined) {
            entry = { index, id: '', name: '', arguments: '' };
            calls.set(index, entry);
          }
          if (typeof rawCall['id'] === 'string' && rawCall['id'].length > 0) entry.id = rawCall['id'];
          const fn = isRecord(rawCall['function']) ? rawCall['function'] : {};
          if (typeof fn['name'] === 'string' && fn['name'].length > 0) entry.name = fn['name'];
          if (typeof fn['arguments'] === 'string') entry.arguments += fn['arguments'];
        }
      }
      if (typeof rawChoice['finish_reason'] === 'string' && rawChoice['finish_reason'].length > 0) {
        finishReasons.push(rawChoice['finish_reason']);
      }
    }
  }
  return { text, toolCalls: [...calls.values()].sort((a, b) => a.index - b.index), finishReasons, sawDone, errors };
}

function chatCompletion(content: string): Record<string, unknown> {
  return {
    id: 'chatcmpl-repair',
    object: 'chat.completion',
    created: 1700000000,
    model: 'gpt-upstream',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

/* ------------------------------------------------------------------ */
/* Row 01: request normalization                                       */
/* ------------------------------------------------------------------ */

describe('01 request normalization', () => {
  it('01a chat entry accepts object function.arguments and normalizes it once for a chat upstream', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('ok')), 'openai-chat-completions');
    try {
      const nested = { path: 'a.txt', options: { deep: true, list: [1, 'two', null] } };
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        messages: [
          {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: nested } }],
          },
          { role: 'tool', tool_call_id: 'call_1', content: 'ok' },
        ],
      });
      expect(response.status).toBe(200);
      const sent = f.upstream.requests[0]?.body as Record<string, unknown>;
      const messages = sent['messages'] as Array<Record<string, unknown>>;
      const call = (messages[0]?.['tool_calls'] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      const fn = call['function'] as Record<string, unknown>;
      expect(typeof fn['arguments']).toBe('string');
      expect(JSON.parse(fn['arguments'] as string)).toEqual(nested);
    } finally {
      await close(f);
    }
  });

  it('01b keeps a legal string function.arguments verbatim', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('ok')), 'openai-chat-completions');
    try {
      const literal = ' { "path" : "a.txt" } ';
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        messages: [
          {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: literal } }],
          },
        ],
      });
      expect(response.status).toBe(200);
      const sent = f.upstream.requests[0]?.body as Record<string, unknown>;
      const messages = sent['messages'] as Array<Record<string, unknown>>;
      const call = (messages[0]?.['tool_calls'] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      expect((call['function'] as Record<string, unknown>)['arguments']).toBe(literal);
    } finally {
      await close(f);
    }
  });

  it('01c object function.arguments also reaches a Responses upstream as a JSON string', async () => {
    const f = await fixture(
      (_req, res) => jsonReply(res, 200, responsesEnvelope('resp_01', 'completed', [])),
      'openai-responses',
    );
    try {
      const nested = { path: 'a.txt', options: { deep: true } };
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        messages: [
          {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: nested } }],
          },
          { role: 'tool', tool_call_id: 'call_1', content: 'ok' },
        ],
      });
      expect(response.status).toBe(200);
      const sent = f.upstream.requests[0]?.body as Record<string, unknown>;
      const input = sent['input'] as Array<Record<string, unknown>>;
      const callItem = input.find((item) => item['type'] === 'function_call');
      expect(callItem).toBeDefined();
      expect(typeof callItem?.['arguments']).toBe('string');
      expect(JSON.parse(callItem?.['arguments'] as string)).toEqual(nested);
    } finally {
      await close(f);
    }
  });

  it('01d Responses shorthand messages (no type) expand and keep order with full message items', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('ok')), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, {
        model: 'chat-model',
        input: [
          { role: 'user', content: 'first' },
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'middle' }] },
          { role: 'user', content: [{ type: 'input_text', text: 'second' }] },
        ],
      });
      expect(response.status).toBe(200);
      const sent = f.upstream.requests[0]?.body as Record<string, unknown>;
      expect(sent['messages']).toEqual([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'middle' },
        { role: 'user', content: 'second' },
      ]);
    } finally {
      await close(f);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Row 02: output mapping                                             */
/* ------------------------------------------------------------------ */

describe('02 output mapping', () => {
  it('02a reads function_call_output from output and keeps the tool_call_id', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('ok')), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, {
        model: 'chat-model',
        input: [
          { role: 'user', content: 'read it' },
          { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
          { type: 'function_call_output', call_id: 'call_1', output: 'the real output' },
        ],
      });
      expect(response.status).toBe(200);
      const sent = f.upstream.requests[0]?.body as Record<string, unknown>;
      const messages = sent['messages'] as Array<Record<string, unknown>>;
      expect(messages[0]).toEqual({ role: 'user', content: 'read it' });
      expect(messages[1]).toMatchObject({ role: 'assistant', content: null });
      expect(messages[2]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'the real output' });
    } finally {
      await close(f);
    }
  });

  it('02b prefers output over content when both exist with different values', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('ok')), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, {
        model: 'chat-model',
        input: [
          { role: 'user', content: 'read it' },
          { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{}' },
          { type: 'function_call_output', call_id: 'call_1', output: 'from output', content: 'from content' },
        ],
      });
      expect(response.status).toBe(200);
      const messages = (f.upstream.requests[0]?.body as Record<string, unknown>)['messages'] as Array<
        Record<string, unknown>
      >;
      expect(messages[2]?.['content']).toBe('from output');
    } finally {
      await close(f);
    }
  });

  it('02c keeps the protocol empty value for an empty or part-array output', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('ok')), 'openai-chat-completions');
    try {
      const empty = await postResponses(f.gateway, {
        model: 'chat-model',
        input: [
          { role: 'user', content: 'read it' },
          { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{}' },
          { type: 'function_call_output', call_id: 'call_1', output: '' },
        ],
      });
      expect(empty.status).toBe(200);
      let messages = (f.upstream.requests[0]?.body as Record<string, unknown>)['messages'] as Array<Record<string, unknown>>;
      expect(messages[2]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '' });

      const parts = await postResponses(f.gateway, {
        model: 'chat-model',
        input: [
          { role: 'user', content: 'read it' },
          { type: 'function_call', call_id: 'call_2', name: 'read_file', arguments: '{}' },
          {
            type: 'function_call_output',
            call_id: 'call_2',
            output: [
              { type: 'input_text', text: 'part-a' },
              { type: 'input_text', text: 'part-b' },
            ],
          },
        ],
      });
      expect(parts.status).toBe(200);
      messages = (f.upstream.requests[1]?.body as Record<string, unknown>)['messages'] as Array<Record<string, unknown>>;
      expect(messages[2]).toEqual({ role: 'tool', tool_call_id: 'call_2', content: 'part-apart-b' });
    } finally {
      await close(f);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Row 03: stream errors and endings                                  */
/* ------------------------------------------------------------------ */

function responsesTextStreamFrames(text: string): string[] {
  const response = responsesEnvelope('resp_t', 'in_progress', []);
  return [
    sseFrame('response.created', { type: 'response.created', response }),
    sseFrame('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 0,
      item: { id: 'msg_1', type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    }),
    sseFrame('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 0,
      item: { id: 'msg_1', type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    }),
    sseFrame('response.content_part.added', {
      type: 'response.content_part.added',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    }),
    sseFrame('response.output_text.delta', {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      delta: text,
    }),
    sseFrame('response.output_text.done', {
      type: 'response.output_text.done',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      text,
    }),
    sseFrame('response.content_part.done', {
      type: 'response.content_part.done',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text, annotations: [] },
    }),
    sseFrame('response.output_item.done', {
      type: 'response.output_item.done',
      output_index: 0,
      item: {
        id: 'msg_1',
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    }),
  ];
}

describe('03 stream errors and endings', () => {
  it('03a a malformed Responses frame is reported, not swallowed (chat entry)', async () => {
    const frames = [
      ...responsesTextStreamFrames('partial'),
      'event: response.output_text.delta\ndata: {not-json\n\n',
      sseFrame('response.completed', {
        type: 'response.completed',
        response: responsesEnvelope('resp_t', 'completed', [{ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'partial' }] }]),
      }),
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-responses');
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors.some((message) => message.includes('non-JSON'))).toBe(true);
      expect(outcome.sawDone).toBe(false);
    } finally {
      await close(f);
    }
  });

  it('03b a non-object Responses frame is reported, not swallowed (chat entry)', async () => {
    const frames = [...responsesTextStreamFrames('partial'), 'event: response.output_text.delta\ndata: 42\n\n'];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-responses');
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors.some((message) => message.includes('non-object'))).toBe(true);
      expect(outcome.sawDone).toBe(false);
    } finally {
      await close(f);
    }
  });

  it('03c chat -> messages reports [DONE] without a finish_reason as incomplete', async () => {
    const frames = [chatChunk({ role: 'assistant' }), chatChunk({ content: 'hi' }), CHAT_DONE];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postMessages(f.gateway, { model: 'chat-model' });
      const events = parseSseText(await response.text());
      const errors = events.filter((event) => event.event === 'error');
      expect(errors).toHaveLength(1);
      const errorJson = errors[0]?.json;
      const errorBody = isRecord(errorJson) ? errorJson['error'] : undefined;
      const errorMessage = isRecord(errorBody) ? errorBody['message'] : undefined;
      expect(String(errorMessage ?? '')).toContain('finish_reason');
      expect(events.filter((event) => event.event === 'message_stop')).toHaveLength(0);
    } finally {
      await close(f);
    }
  });

  it('03d chat -> responses reports [DONE] without a finish_reason as incomplete', async () => {
    const frames = [chatChunk({ role: 'assistant' }), chatChunk({ content: 'hi' }), CHAT_DONE];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, {
        model: 'chat-model',
        stream: true,
        input: 'hi',
      });
      const events = parseSseText(await response.text());
      const errors = events.filter((event) => event.event === 'error');
      expect(errors).toHaveLength(1);
      expect(String(errors[0]?.json?.['message'] ?? '')).toContain('finish_reason');
      expect(events.filter((event) => event.event === 'response.completed')).toHaveLength(0);
      expect(events.filter((event) => event.event === 'response.incomplete')).toHaveLength(0);
    } finally {
      await close(f);
    }
  });

  it('03e chat -> responses reports EOF after a normal frame as stream-incomplete, once', async () => {
    const frames = [chatChunk({ role: 'assistant' }), chatChunk({ content: 'hi' })];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, {
        model: 'chat-model',
        stream: true,
        input: 'hi',
      });
      const events = parseSseText(await response.text());
      const errors = events.filter((event) => event.event === 'error');
      expect(errors).toHaveLength(1);
      expect(events.filter((event) => event.event === 'response.completed')).toHaveLength(0);
    } finally {
      await close(f);
    }
  });

  it('03f responses upstream -> chat reports a non-JSON frame and does not synthesize completion', async () => {
    const frames = [
      ...responsesTextStreamFrames('partial'),
      'event: response.output_text.delta\ndata: {not-json\n\n',
      sseFrame('response.completed', {
        type: 'response.completed',
        response: responsesEnvelope('resp_t', 'completed', [{ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'partial' }] }]),
      }),
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-responses');
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors.some((message) => message.includes('non-JSON'))).toBe(true);
      expect(outcome.sawDone).toBe(false);
      expect(outcome.finishReasons).toHaveLength(0);
    } finally {
      await close(f);
    }
  });

  it('03g responses upstream -> chat reports [DONE] without a terminal response event as incomplete', async () => {
    const frames = [...responsesTextStreamFrames('partial'), CHAT_DONE];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-responses');
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors).toHaveLength(1);
      expect(outcome.errors[0]).toContain('response.completed');
      expect(outcome.sawDone).toBe(false);
    } finally {
      await close(f);
    }
  });

  it('03h a legal finish then EOF on a Responses upstream completes successfully with [DONE]', async () => {
    const frames = [
      ...responsesTextStreamFrames('complete'),
      sseFrame('response.completed', {
        type: 'response.completed',
        response: responsesEnvelope('resp_t', 'completed', [{ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'complete' }] }]),
      }),
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-responses');
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors).toEqual([]);
      expect(outcome.sawDone).toBe(true);
      expect(outcome.finishReasons).toEqual(['stop']);
      expect(outcome.text).toBe('complete');
    } finally {
      await close(f);
    }
  });

  it('03i a legal finish then [DONE] on a chat upstream completes successfully', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      chatChunk({ content: 'complete' }),
      chatChunk({}, { finishReason: 'stop' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, {
        model: 'chat-model',
        stream: true,
        input: 'hi',
      });
      const events = parseSseText(await response.text());
      expect(events.filter((event) => event.event === 'error')).toHaveLength(0);
      expect(events.filter((event) => event.event === 'response.completed')).toHaveLength(1);
    } finally {
      await close(f);
    }
  });

  it('03j keeps the upstream finish reason: chat stop/length/content_filter with tool calls present', async () => {
    const make = (finishReason: string): string[] => [
      chatChunk({ role: 'assistant' }),
      toolChunk(0, { id: 'call_a', name: 'read_file', arguments: '{"path":"a"}' }),
      chatChunk({}, { finishReason }),
      CHAT_DONE,
    ];
    const run = async (finishReason: string): Promise<string | undefined> => {
      const f = await fixture((_req, res) => feedFrames(res, make(finishReason)), 'openai-chat-completions');
      try {
        const response = await postMessages(f.gateway, { model: 'chat-model' });
        const events = parseSseText(await response.text());
        const messageDelta = events.find((event) => event.event === 'message_delta');
        const delta = messageDelta?.json?.['delta'];
        return isRecord(delta) && typeof delta['stop_reason'] === 'string' ? delta['stop_reason'] : undefined;
      } finally {
        await close(f);
      }
    };
    expect(await run('stop')).toBe('end_turn');
    expect(await run('length')).toBe('max_tokens');
    expect(await run('content_filter')).toBe('refusal');
    expect(await run('tool_calls')).toBe('tool_use');
  });
});

/* ------------------------------------------------------------------ */
/* Row 04: tool name assembly                                         */
/* ------------------------------------------------------------------ */

describe('04 tool name assembly', () => {
  it('04a chat -> messages: a single fragmented name is assembled before the block is announced', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      toolChunk(0, { id: 'call_a', name: 'rea' }),
      toolChunk(0, { name: 'd_file', arguments: '{"pa' }),
      toolChunk(0, { arguments: 'th":"a.txt"}' }),
      chatChunk({}, { finishReason: 'tool_calls' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postMessages(f.gateway, {
        model: 'chat-model',
        tools: [{ name: 'read_file', input_schema: { type: 'object', properties: {} } }],
      });
      const events = parseSseText(await response.text());
      const starts = events.filter((event) => event.event === 'content_block_start');
      expect(starts.map((event) => event.json?.['content_block'])).toEqual([
        { type: 'tool_use', id: 'call_a', name: 'read_file', input: {} },
      ]);
      const deltas = events.filter((event) => event.event === 'content_block_delta');
      expect(deltas.map((event) => (event.json?.['delta'] as Record<string, unknown>)?.['partial_json'])).toEqual([
        '{"pa',
        'th":"a.txt"}',
      ]);
      expect(events.filter((event) => event.event === 'content_block_stop')).toHaveLength(1);
    } finally {
      await close(f);
    }
  });

  it('04b chat -> messages: two interleaved calls keep their own names and arguments', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      toolChunk(0, { id: 'call_a', name: 'read' }),
      toolChunk(1, { id: 'call_b', name: 'ad' }),
      toolChunk(0, { name: '_file' }),
      toolChunk(1, { name: 'd' }),
      toolChunk(0, { arguments: '{"pa' }),
      toolChunk(1, { arguments: '{"x":' }),
      toolChunk(0, { arguments: 'th":"a"}' }),
      toolChunk(1, { arguments: '1}' }),
      chatChunk({}, { finishReason: 'tool_calls' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postMessages(f.gateway, {
        model: 'chat-model',
        tools: [
          { name: 'read_file', input_schema: { type: 'object', properties: {} } },
          { name: 'add', input_schema: { type: 'object', properties: {} } },
        ],
      });
      const events = parseSseText(await response.text());
      const starts = events.filter((event) => event.event === 'content_block_start');
      expect(starts.map((event) => event.json?.['content_block'])).toEqual([
        { type: 'tool_use', id: 'call_a', name: 'read_file', input: {} },
        { type: 'tool_use', id: 'call_b', name: 'add', input: {} },
      ]);
      expect(starts.map((event) => event.json?.['index'])).toEqual([0, 1]);
      const deltas = events.filter((event) => event.event === 'content_block_delta');
      expect(deltas.map((event) => event.json?.['index'])).toEqual([0, 1, 0, 1]);
      expect(deltas.map((event) => (event.json?.['delta'] as Record<string, unknown>)?.['partial_json'])).toEqual([
        '{"pa',
        '{"x":',
        'th":"a"}',
        '1}',
      ]);
    } finally {
      await close(f);
    }
  });

  it('04c chat -> messages: a full name in one frame stays intact', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      toolChunk(0, { id: 'call_a', name: 'read_file', arguments: '{"path":"a"}' }),
      chatChunk({}, { finishReason: 'tool_calls' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postMessages(f.gateway, { model: 'chat-model' });
      const events = parseSseText(await response.text());
      const start = events.find((event) => event.event === 'content_block_start');
      expect((start?.json?.['content_block'] as Record<string, unknown>)?.['name']).toBe('read_file');
    } finally {
      await close(f);
    }
  });

  it('04d chat -> responses: fragmented names are complete when the item is announced and finished', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      toolChunk(0, { id: 'call_a', name: 'rea' }),
      toolChunk(0, { name: 'd_file', arguments: '{"path":"a"}' }),
      chatChunk({}, { finishReason: 'tool_calls' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-chat-completions');
    try {
      const response = await postResponses(f.gateway, {
        model: 'chat-model',
        stream: true,
        input: 'hi',
      });
      const events = parseSseText(await response.text());
      const added = events.filter((event) => event.event === 'response.output_item.added');
      expect(added.map((event) => event.json?.['item'])).toEqual([
        expect.objectContaining({ type: 'function_call', call_id: 'call_a', name: 'read_file' }),
      ]);
      const argsDelta = events.filter((event) => event.event === 'response.function_call_arguments.delta');
      expect(argsDelta.map((event) => event.json?.['delta'])).toEqual(['{"path":"a"}']);
      const done = events.find((event) => event.event === 'response.output_item.done');
      expect(done?.json?.['item']).toMatchObject({ type: 'function_call', name: 'read_file' });
      const completed = events.find((event) => event.event === 'response.completed');
      const output = (completed?.json?.['response'] as Record<string, unknown>)?.['output'] as Array<
        Record<string, unknown>
      >;
      expect(output[0]?.['name']).toBe('read_file');
    } finally {
      await close(f);
    }
  });

  it('04e responses -> chat: a tool name that only arrives on the done item is emitted to the client', async () => {
    const item = functionCallItem('read_file', 'call_a', '{"path":"a.txt"}', 'fc_1');
    const frames = [
      sseFrame('response.created', {
        type: 'response.created',
        response: responsesEnvelope('resp_n', 'in_progress', []),
      }),
      sseFrame('response.output_item.added', {
        type: 'response.output_item.added',
        output_index: 0,
        item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_a', name: '', arguments: '' },
      }),
      sseFrame('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '{"path":',
      }),
      sseFrame('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '"a.txt"}',
      }),
      sseFrame('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }),
      sseFrame('response.completed', {
        type: 'response.completed',
        response: responsesEnvelope('resp_n', 'completed', [item]),
      }),
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-responses');
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors).toEqual([]);
      expect(outcome.sawDone).toBe(true);
      expect(outcome.finishReasons).toEqual(['tool_calls']);
      expect(outcome.toolCalls).toEqual([
        { index: 0, id: 'call_a', name: 'read_file', arguments: '{"path":"a.txt"}' },
      ]);
    } finally {
      await close(f);
    }
  });

  it('04f responses -> chat: an arguments fragment without item_id stays on the call identified by output_index', async () => {
    const item = functionCallItem('read_file', 'call_a', '{"path":"a"}', 'fc_1');
    const frames = [
      sseFrame('response.created', {
        type: 'response.created',
        response: responsesEnvelope('resp_n', 'in_progress', []),
      }),
      sseFrame('response.output_item.added', {
        type: 'response.output_item.added',
        output_index: 0,
        item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_a', name: 'read_file', arguments: '' },
      }),
      sseFrame('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        delta: '{"pa',
      }),
      sseFrame('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: 'th":"a"}',
      }),
      sseFrame('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }),
      sseFrame('response.completed', {
        type: 'response.completed',
        response: responsesEnvelope('resp_n', 'completed', [item]),
      }),
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames), 'openai-responses');
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors).toEqual([]);
      expect(outcome.toolCalls).toEqual([
        { index: 0, id: 'call_a', name: 'read_file', arguments: '{"path":"a"}' },
      ]);
    } finally {
      await close(f);
    }
  });
});
