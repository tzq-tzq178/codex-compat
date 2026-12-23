/**
 * 0.6 acceptance: OpenAI Chat Completions as a third entry protocol
 * (POST /v1/chat/completions) - non-streaming text, non-streaming tool loop,
 * streaming text, streaming tool loop, and the translations to/from the two
 * existing protocols.
 *
 * The tool loops are exercised the way a client uses the gateway: the test
 * plays the client, executes tools locally, and sends the assistant tool_calls
 * message plus one role:"tool" message per result back in the next request.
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
  textItem,
  textStreamEvents,
  startUpstream,
  writeSseHead,
  type ParsedSse,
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
    { model: 'chat-model', upstreamUrl: upstream.url, protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' },
  ];
  const gateway = await createGateway({ port: 0, defaultModel: 'chat-model', routes: resolved, ...extra });
  return { upstream, gateway };
}

async function teardown(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const READ_TOOL = {
  type: 'function',
  function: {
    name: 'read_file',
    description: 'Read a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
};

const ADD_TOOL = {
  type: 'function',
  function: {
    name: 'add',
    description: 'Add two numbers',
    parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
  },
};

interface ToolCallSpec {
  id: string;
  name: string;
  arguments: string;
}

function toolCallsOf(specs: ToolCallSpec[]): Record<string, unknown>[] {
  return specs.map((spec) => ({
    id: spec.id,
    type: 'function',
    function: { name: spec.name, arguments: spec.arguments },
  }));
}

function chatCompletion(options: {
  id?: string;
  content?: string | null;
  toolCalls?: ToolCallSpec[];
  finishReason?: string;
  usage?: Record<string, unknown>;
}): Record<string, unknown> {
  const message: Record<string, unknown> = { role: 'assistant' };
  if (options.toolCalls !== undefined && options.toolCalls.length > 0) {
    message['content'] = options.content ?? null;
    message['tool_calls'] = toolCallsOf(options.toolCalls);
  } else {
    message['content'] = options.content ?? '';
  }
  const finishReason = options.finishReason ?? (options.toolCalls !== undefined && options.toolCalls.length > 0 ? 'tool_calls' : 'stop');
  return {
    id: options.id ?? 'chatcmpl-1',
    object: 'chat.completion',
    created: 1700000000,
    model: 'gpt-upstream',
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: options.usage ?? { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
  };
}

function chatChunk(
  delta: Record<string, unknown>,
  options: { id?: string; finishReason?: string | null; usage?: Record<string, unknown> } = {},
): string {
  const body: Record<string, unknown> = {
    id: options.id ?? 'chatcmpl-stream',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'gpt-upstream',
    choices: [{ index: 0, delta, finish_reason: options.finishReason ?? null }],
  };
  if (options.usage !== undefined) body['usage'] = options.usage;
  return `data: ${JSON.stringify(body)}\n\n`;
}

const CHAT_DONE = 'data: [DONE]\n\n';

function toolChunk(index: number, options: { id?: string; name?: string; arguments?: string }): string {
  const fn: Record<string, unknown> = {};
  if (options.name !== undefined) fn['name'] = options.name;
  if (options.arguments !== undefined) fn['arguments'] = options.arguments;
  const call: Record<string, unknown> = { index, type: 'function', function: fn };
  if (options.id !== undefined) call['id'] = options.id;
  return chatChunk({ tool_calls: [call] });
}

async function postChat(gateway: GatewayHandle, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/* ------------------------------------------------------------------ */
/* The client side of a Chat Completions tool loop (the test harness). */
/* ------------------------------------------------------------------ */

interface ExecutedTool {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

interface ChatError {
  message: string;
}

interface ChatStreamOutcome {
  text: string;
  toolCalls: { index: number; id: string; name: string; arguments: string }[];
  finishReasons: string[];
  sawDone: boolean;
  errors: ChatError[];
}

function collectChatStream(frames: ParsedSse[]): ChatStreamOutcome {
  let text = '';
  const calls = new Map<number, { index: number; id: string; name: string; arguments: string }>();
  const finishReasons: string[] = [];
  let sawDone = false;
  const errors: ChatError[] = [];
  for (const frame of frames) {
    if (frame.data === '[DONE]') {
      sawDone = true;
      continue;
    }
    if (frame.json === null) continue;
    if (frame.json['error'] !== undefined) {
      const err = frame.json['error'];
      errors.push({ message: isRecord(err) && typeof err['message'] === 'string' ? err['message'] : 'stream error' });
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
  return {
    text,
    toolCalls: [...calls.values()].sort((a, b) => a.index - b.index),
    finishReasons,
    sawDone,
    errors,
  };
}

/**
 * Execute only completed, parseable tool calls. A stream that errored or
 * ended without `[DONE]` is not a completed model turn, so nothing runs.
 */
function executeCompleteToolCalls(
  outcome: ChatStreamOutcome,
  executor: (name: string, args: Record<string, unknown>) => string,
): { executed: ExecutedTool[]; failedToParse: number[] } {
  const executed: ExecutedTool[] = [];
  const failedToParse: number[] = [];
  const complete = outcome.sawDone && outcome.errors.length === 0 && outcome.finishReasons.length > 0;
  if (!complete) return { executed, failedToParse };
  for (const call of outcome.toolCalls) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(call.arguments);
    } catch {
      failedToParse.push(call.index);
      continue;
    }
    if (!isRecord(parsed)) {
      failedToParse.push(call.index);
      continue;
    }
    executed.push({ id: call.id, name: call.name, args: parsed });
    executor(call.name, parsed);
  }
  return { executed, failedToParse };
}

function localTool(name: string, args: Record<string, unknown>): string {
  if (name === 'read_file') {
    if (args['path'] === 'missing.txt') return 'Error: file not found';
    return `content of ${String(args['path'])}`;
  }
  if (name === 'add') return String(Number(args['x']) + Number(args['y']));
  return `Error: unknown tool ${name}`;
}

/* ------------------------------------------------------------------ */
/* Detection, routing, errors                                          */
/* ------------------------------------------------------------------ */

describe('C0 chat entry detection, routing and errors', () => {
  it('routes POST /v1/chat/completions to the chat upstream and replaces only the model', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 200, chatCompletion({ content: 'hello there' }));
    });
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', messages: [{ role: 'user', content: 'hi' }] });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['object']).toBe('chat.completion');
      expect(f.upstream.requests[0]?.url).toBe('/v1/chat/completions');
      expect(f.upstream.requests[0]?.body?.['model']).toBe('gpt-upstream');
      expect(f.upstream.requests[0]?.body?.['messages']).toEqual([{ role: 'user', content: 'hi' }]);
    } finally {
      await teardown(f);
    }
  });

  it('rejects a Responses-shaped body on the chat path with 400 in the OpenAI envelope', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion({ content: 'x' })));
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', input: 'hi' });
      expect(response.status).toBe(400);
      const body = (await response.json()) as Record<string, unknown>;
      const error = isRecord(body['error']) ? body['error'] : {};
      expect(String(error['message'])).toContain('protocol conflict');
      expect(f.upstream.requests).toHaveLength(0);
    } finally {
      await teardown(f);
    }
  });

  it('validates messages and tool_calls with 400 in the OpenAI envelope', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion({ content: 'x' })));
    try {
      const badTool = await postChat(f.gateway, {
        model: 'chat-model',
        messages: [{ role: 'assistant', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file' } }] }],
      });
      expect(badTool.status).toBe(400);
      const badToolBody = (await badTool.json()) as Record<string, unknown>;
      expect(String((isRecord(badToolBody['error']) ? badToolBody['error']['message'] : '') ?? '')).toContain('function.arguments');

      const badId = await postChat(f.gateway, {
        model: 'chat-model',
        messages: [{ role: 'tool', content: 'x' }],
      });
      expect(badId.status).toBe(400);
      const badIdBody = (await badId.json()) as Record<string, unknown>;
      expect(String((isRecord(badIdBody['error']) ? badIdBody['error']['message'] : '') ?? '')).toContain('tool_call_id');

      const notFound = await postChat(f.gateway, { model: 'no-such-model', messages: [{ role: 'user', content: 'x' }] });
      expect(notFound.status).toBe(404);
      const unknown = await fetch(`${f.gateway.url}/v1/chat/completions`, { method: 'GET' });
      expect(unknown.status).toBe(405);
      expect(unknown.headers.get('allow')).toBe('POST');
    } finally {
      await teardown(f);
    }
  });

  it('rejects a chat entry with an Anthropic Messages upstream (400 unsupported protocol combination)', async () => {
    const f = await fixture(
      (_req, res) => jsonReply(res, 200, { id: 'msg_1', type: 'message', role: 'assistant', content: [] }),
      {},
      [{ model: 'chat-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'anthropic-messages', upstreamModel: 'claude' }],
    );
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', messages: [{ role: 'user', content: 'x' }] });
      expect(response.status).toBe(400);
      const body = (await response.json()) as Record<string, unknown>;
      expect(String((isRecord(body['error']) ? body['error']['message'] : '') ?? '')).toContain('unsupported protocol combination');
      expect(f.upstream.requests).toHaveLength(0);
    } finally {
      await teardown(f);
    }
  });

  it('propagates upstream HTTP failures in the OpenAI error envelope', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 429, { error: { message: 'slow down', type: 'rate_limit_error' } }));
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', messages: [{ role: 'user', content: 'x' }] });
      expect(response.status).toBe(429);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['error']).toBeDefined();
      expect(String((isRecord(body['error']) ? body['error']['message'] : '') ?? '')).toContain('slow down');
    } finally {
      await teardown(f);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Non-streaming text and translations                                 */
/* ------------------------------------------------------------------ */

describe('C1 non-streaming text', () => {
  it('chat -> responses translates messages and returns a chat.completion', async () => {
    const f = await fixture(
      (_req, res) => jsonReply(res, 200, responsesEnvelope('resp_c1', 'completed', [textItem('hello from responses')])),
      {},
      [{ model: 'chat-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'chat-model',
      routes: [{ model: 'chat-model', upstreamUrl: f.upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await postChat(f.gateway, {
        model: 'chat-model',
        messages: [
          { role: 'system', content: 'be brief' },
          { role: 'user', content: 'say hello' },
        ],
        tools: [READ_TOOL],
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['object']).toBe('chat.completion');
      expect(body['model']).toBe('chat-model');
      const choices = body['choices'] as Array<Record<string, unknown>>;
      const message = choices[0]?.['message'] as Record<string, unknown>;
      expect(message['role']).toBe('assistant');
      expect(message['content']).toBe('hello from responses');
      expect(choices[0]?.['finish_reason']).toBe('stop');
      expect(body['usage']).toMatchObject({ prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 });
      expect(String(body['id']).startsWith('chatcmpl-')).toBe(true);

      const sent = f.upstream.requests[0]?.body ?? {};
      expect(sent['instructions']).toBe('be brief');
      expect(sent['input']).toEqual([{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'say hello' }] }]);
      expect(sent['tools']).toEqual([
        {
          type: 'function',
          name: 'read_file',
          description: 'Read a file',
          parameters: READ_TOOL.function.parameters,
        },
      ]);
      expect(sent['store']).toBe(false);
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });

  it('messages -> chat translates the request and maps the completion back to an Anthropic message', async () => {
    const f = await fixture(
      (_req, res) => jsonReply(res, 200, chatCompletion({ content: 'hello from chat' })),
      {},
      [{ model: 'claude-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-model',
      routes: [{ model: 'claude-model', upstreamUrl: f.upstream.url, protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await fetch(`${f.gateway.url}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-model',
          max_tokens: 64,
          system: 'be brief',
          messages: [{ role: 'user', content: 'say hello' }],
          tools: [{ name: 'read_file', description: 'Read a file', input_schema: READ_TOOL.function.parameters }],
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['type']).toBe('message');
      expect(body['role']).toBe('assistant');
      expect(body['model']).toBe('claude-model');
      expect(body['content']).toEqual([{ type: 'text', text: 'hello from chat' }]);
      expect(body['stop_reason']).toBe('end_turn');
      expect(body['usage']).toMatchObject({ input_tokens: 10, output_tokens: 4 });

      const sent = f.upstream.requests[0]?.body ?? {};
      expect(f.upstream.requests[0]?.url).toBe('/v1/chat/completions');
      expect(sent['messages']).toEqual([
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'say hello' },
      ]);
      expect(sent['max_tokens']).toBe(64);
      expect(sent['tools']).toEqual([
        { type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: READ_TOOL.function.parameters } },
      ]);
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });

  it('responses -> chat translates input and tools and maps the completion to Responses', async () => {
    const upstream = await startUpstream((_req, res) => {
      jsonReply(res, 200, chatCompletion({ content: 'hello responses client' }));
    });
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'resp-model',
      routes: [{ model: 'resp-model', upstreamUrl: upstream.url, protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await fetch(`${gateway.url}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'resp-model',
          instructions: 'be brief',
          input: 'say hello',
          max_output_tokens: 32,
          tools: [{ type: 'function', name: 'read_file', description: 'Read a file', parameters: READ_TOOL.function.parameters }],
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['object']).toBe('response');
      expect(body['status']).toBe('completed');
      const output = body['output'] as Array<Record<string, unknown>>;
      expect(output[0]?.['type']).toBe('message');
      expect(output[0]?.['content']).toEqual([{ type: 'output_text', text: 'hello responses client', annotations: [] }]);
      expect(body['usage']).toMatchObject({ input_tokens: 10, output_tokens: 4, total_tokens: 14 });

      const sent = upstream.requests[0]?.body ?? {};
      expect(sent['messages']).toEqual([
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'say hello' },
      ]);
      expect(sent['max_tokens']).toBe(32);
      expect(sent['tools']).toEqual([
        {
          type: 'function',
          function: { name: 'read_file', description: 'Read a file', parameters: READ_TOOL.function.parameters },
        },
      ]);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Non-streaming tool loop                                             */
/* ------------------------------------------------------------------ */

describe('C2 non-streaming tool loop', () => {
  it('chat -> chat keeps assistant tool_calls and matching role:tool messages across three rounds', async () => {
    let call = 0;
    const f = await fixture((_req, res) => {
      call += 1;
      if (call === 1) {
        jsonReply(
          res,
          200,
          chatCompletion({
            toolCalls: [
              { id: 'call_a', name: 'read_file', arguments: '{"path":"a.txt"}' },
              { id: 'call_b', name: 'add', arguments: '{"x":2,"y":3}' },
            ],
          }),
        );
      } else if (call === 2) {
        jsonReply(res, 200, chatCompletion({ toolCalls: [{ id: 'call_c', name: 'read_file', arguments: '{"path":"b.txt"}' }] }));
      } else {
        jsonReply(res, 200, chatCompletion({ content: 'done: 5 and b.txt' }));
      }
    });
    try {
      const tools = [READ_TOOL, ADD_TOOL];
      const messages: Record<string, unknown>[] = [{ role: 'user', content: 'read a.txt, add 2 and 3, then read b.txt' }];

      const first = (await (await postChat(f.gateway, { model: 'chat-model', messages, tools })).json()) as Record<string, unknown>;
      const firstChoice = (first['choices'] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      const firstMessage = firstChoice['message'] as Record<string, unknown>;
      expect(firstChoice['finish_reason']).toBe('tool_calls');
      const firstCalls = firstMessage['tool_calls'] as Array<Record<string, unknown>>;
      expect(firstCalls.map((c) => c['id'])).toEqual(['call_a', 'call_b']);

      // Execute the tools locally and append the assistant message plus one role:"tool" per result.
      messages.push({ role: 'assistant', content: null, tool_calls: firstCalls });
      for (const rawCall of firstCalls) {
        const fn = rawCall['function'] as Record<string, unknown>;
        const args = JSON.parse(String(fn['arguments'])) as Record<string, unknown>;
        messages.push({ role: 'tool', tool_call_id: rawCall['id'], content: localTool(String(fn['name']), args) });
      }

      const second = (await (await postChat(f.gateway, { model: 'chat-model', messages, tools })).json()) as Record<string, unknown>;
      const secondChoice = (second['choices'] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      const secondMessage = secondChoice['message'] as Record<string, unknown>;
      const secondCalls = secondMessage['tool_calls'] as Array<Record<string, unknown>>;
      expect(secondCalls.map((c) => c['id'])).toEqual(['call_c']);

      messages.push({ role: 'assistant', content: null, tool_calls: secondCalls });
      const secondFn = secondCalls[0]?.['function'] as Record<string, unknown>;
      messages.push({
        role: 'tool',
        tool_call_id: secondCalls[0]?.['id'],
        content: localTool(String(secondFn['name']), JSON.parse(String(secondFn['arguments'])) as Record<string, unknown>),
      });

      const third = (await (await postChat(f.gateway, { model: 'chat-model', messages, tools })).json()) as Record<string, unknown>;
      const thirdChoice = (third['choices'] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      expect(thirdChoice['finish_reason']).toBe('stop');
      expect((thirdChoice['message'] as Record<string, unknown>)['content']).toBe('done: 5 and b.txt');

      const finalSent = f.upstream.requests[2]?.body?.['messages'] as Array<Record<string, unknown>>;
      expect(finalSent.map((m) => m['role'])).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant', 'tool']);
      const sentCalls = finalSent[1]?.['tool_calls'] as Array<Record<string, unknown>>;
      expect(sentCalls.map((c) => c['id'])).toEqual(['call_a', 'call_b']);
      expect(sentCalls[0]?.['function']).toEqual({ name: 'read_file', arguments: '{"path":"a.txt"}' });
      expect(finalSent[2]).toMatchObject({ role: 'tool', tool_call_id: 'call_a', content: 'content of a.txt' });
      expect(finalSent[3]).toMatchObject({ role: 'tool', tool_call_id: 'call_b', content: '5' });
      expect(finalSent[5]).toMatchObject({ role: 'tool', tool_call_id: 'call_c', content: 'content of b.txt' });
    } finally {
      await teardown(f);
    }
  });

  it('chat -> responses translates the tool loop, keeps ids and passes tool failures back', async () => {
    let call = 0;
    const f = await fixture(
      (_req, res) => {
        call += 1;
        if (call === 1) {
          jsonReply(res, 200, responsesEnvelope('resp_t1', 'completed', [functionCallItem('read_file', 'call_a', '{"path":"missing.txt"}', 'fc_1')]));
        } else if (call === 2) {
          jsonReply(res, 200, responsesEnvelope('resp_t2', 'completed', [textItem('failed to read missing.txt', 'msg_2')]));
        } else {
          jsonReply(res, 200, responsesEnvelope('resp_t3', 'completed', [textItem('unexpected', 'msg_3')]));
        }
      },
      {},
      [{ model: 'chat-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'chat-model',
      routes: [{ model: 'chat-model', upstreamUrl: f.upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const tools = [READ_TOOL];
      const messages: Record<string, unknown>[] = [{ role: 'user', content: 'read missing.txt' }];
      const first = (await (await postChat(f.gateway, { model: 'chat-model', messages, tools })).json()) as Record<string, unknown>;
      const firstChoice = (first['choices'] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      expect(firstChoice['finish_reason']).toBe('tool_calls');
      const firstCalls = (firstChoice['message'] as Record<string, unknown>)['tool_calls'] as Array<Record<string, unknown>>;
      expect(firstCalls).toEqual([
        { id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"missing.txt"}' } },
      ]);

      messages.push({ role: 'assistant', content: null, tool_calls: firstCalls });
      const args = JSON.parse(String((firstCalls[0]?.['function'] as Record<string, unknown>)['arguments'])) as Record<string, unknown>;
      messages.push({ role: 'tool', tool_call_id: 'call_a', content: localTool('read_file', args) });

      const second = (await (await postChat(f.gateway, { model: 'chat-model', messages, tools })).json()) as Record<string, unknown>;
      const secondChoice = (second['choices'] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      expect(secondChoice['finish_reason']).toBe('stop');
      expect((secondChoice['message'] as Record<string, unknown>)['content']).toBe('failed to read missing.txt');

      const sentSecond = f.upstream.requests[1]?.body ?? {};
      const input = sentSecond['input'] as Array<Record<string, unknown>>;
      expect(input.map((item) => item['type'])).toEqual(['message', 'function_call', 'function_call_output']);
      expect(input[1]).toMatchObject({ type: 'function_call', call_id: 'call_a', name: 'read_file', arguments: '{"path":"missing.txt"}' });
      expect(input[2]).toMatchObject({ type: 'function_call_output', call_id: 'call_a', output: 'Error: file not found' });
      expect(sentSecond['store']).toBe(false);
      expect(f.upstream.requests).toHaveLength(2);
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Streaming text                                                      */
/* ------------------------------------------------------------------ */

function feedFrames(res: Parameters<Parameters<typeof startUpstream>[0]>[1], frames: string[], chunkSize?: number): void {
  writeSseHead(res);
  const text = frames.join('');
  if (chunkSize === undefined) {
    res.write(text);
  } else {
    const bytes = Buffer.from(text, 'utf8');
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      res.write(bytes.subarray(offset, offset + chunkSize));
    }
  }
  res.end();
}

describe('C3 streaming text', () => {
  it('chat -> chat forwards text deltas across network chunks and ends with finish_reason and [DONE]', async () => {
    const frames = [
      chatChunk({ role: 'assistant', content: '' }),
      chatChunk({ content: 'Hello, ' }),
      chatChunk({ content: '世界 ' }),
      chatChunk({ content: 'done.' }),
      chatChunk({}, { finishReason: 'stop' }),
      CHAT_DONE,
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames, 7));
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', stream: true, messages: [{ role: 'user', content: 'hi' }] });
      expect(response.status).toBe(200);
      const parsed = parseSseText(await response.text());
      const outcome = collectChatStream(parsed);
      expect(outcome.text).toBe('Hello, 世界 done.');
      expect(outcome.finishReasons).toEqual(['stop']);
      expect(outcome.sawDone).toBe(true);
      expect(outcome.errors).toEqual([]);
      expect(parsed[parsed.length - 1]?.data).toBe('[DONE]');
    } finally {
      await teardown(f);
    }
  });

  it('chat -> chat reports a truncated stream (no [DONE]) as an OpenAI error frame', async () => {
    const frames = [
      chatChunk({ role: 'assistant' }),
      chatChunk({ content: 'partial' }),
      chatChunk({}, { finishReason: 'stop' }),
    ];
    const f = await fixture((_req, res) => feedFrames(res, frames));
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', stream: true, messages: [{ role: 'user', content: 'hi' }] });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors.some((e) => e.message.includes('[DONE]'))).toBe(true);
      expect(outcome.sawDone).toBe(false);
    } finally {
      await teardown(f);
    }
  });

  it('chat -> responses turns a Responses text stream into chat.completion.chunk frames', async () => {
    const f = await fixture(
      (_req, res) => feedFrames(res, textStreamEvents('hello stream')),
      {},
      [{ model: 'chat-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'chat-model',
      routes: [{ model: 'chat-model', upstreamUrl: f.upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', stream: true, messages: [{ role: 'user', content: 'hi' }] });
      expect(response.status).toBe(200);
      const parsed = parseSseText(await response.text());
      const outcome = collectChatStream(parsed);
      expect(outcome.text).toBe('hello stream');
      expect(outcome.finishReasons).toEqual(['stop']);
      expect(outcome.sawDone).toBe(true);
      expect(outcome.errors).toEqual([]);
      const usageFrame = parsed.find((frame) => frame.json !== null && isRecord(frame.json['usage']));
      expect(usageFrame?.json?.['usage']).toMatchObject({ prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 });
      const roleFrame = parsed.find(
        (frame) =>
          frame.json !== null &&
          Array.isArray(frame.json['choices']) &&
          (frame.json['choices'] as Array<Record<string, unknown>>)[0]?.['delta'] !== undefined,
      );
      expect((roleFrame?.json?.['choices'] as Array<Record<string, unknown>>)[0]?.['delta']).toMatchObject({ role: 'assistant' });
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });

  it('messages -> chat stream emits the Anthropic SSE sequence from chat chunks', async () => {
    const f = await fixture(
      (_req, res) =>
        feedFrames(res, [
          chatChunk({ role: 'assistant', content: '' }),
          chatChunk({ content: 'Hel' }),
          chatChunk({ content: 'lo' }),
          chatChunk({}, { finishReason: 'stop', usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } }),
          CHAT_DONE,
        ]),
      {},
      [{ model: 'claude-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-model',
      routes: [{ model: 'claude-model', upstreamUrl: f.upstream.url, protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await fetch(`${f.gateway.url}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-model', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(response.status).toBe(200);
      const events = parseSseText(await response.text());
      expect(events.map((e) => e.event)).toEqual([
        'message_start',
        'content_block_start',
        'content_block_delta',
        'content_block_delta',
        'content_block_stop',
        'message_delta',
        'message_stop',
      ]);
      expect(events[0]?.json?.['message']).toMatchObject({ role: 'assistant', model: 'claude-model' });
      expect(events[1]?.json?.['content_block']).toEqual({ type: 'text', text: '' });
      expect(events[2]?.json?.['delta']).toEqual({ type: 'text_delta', text: 'Hel' });
      expect(events[3]?.json?.['delta']).toEqual({ type: 'text_delta', text: 'lo' });
      expect(events[5]?.json?.['delta']).toMatchObject({ stop_reason: 'end_turn' });
      expect(events[5]?.json?.['usage']).toMatchObject({ input_tokens: 11, output_tokens: 2 });
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });

  it('responses -> chat stream emits Responses events from chat chunks', async () => {
    const upstream = await startUpstream((_req, res) =>
      feedFrames(res, [
        chatChunk({ role: 'assistant', content: '' }),
        chatChunk({ content: 'resp ' }),
        chatChunk({ content: 'text' }),
        chatChunk({}, { finishReason: 'stop', usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }),
        CHAT_DONE,
      ]),
    );
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'resp-model',
      routes: [{ model: 'resp-model', upstreamUrl: upstream.url, protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await fetch(`${gateway.url}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'resp-model', stream: true, input: 'hi' }),
      });
      expect(response.status).toBe(200);
      const events = parseSseText(await response.text());
      const names = events.map((e) => e.event);
      expect(names).toEqual([
        'response.created',
        'response.in_progress',
        'response.output_item.added',
        'response.content_part.added',
        'response.output_text.delta',
        'response.output_text.delta',
        'response.output_text.done',
        'response.content_part.done',
        'response.output_item.done',
        'response.completed',
      ]);
      const completed = events[events.length - 1]?.json?.['response'] as Record<string, unknown>;
      expect(completed['status']).toBe('completed');
      expect((completed['output'] as Array<Record<string, unknown>>)[0]?.['content']).toEqual([
        { type: 'output_text', text: 'resp text', annotations: [] },
      ]);
      expect(completed['usage']).toMatchObject({ input_tokens: 7, output_tokens: 3, total_tokens: 10 });
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Streaming tool loop                                                 */
/* ------------------------------------------------------------------ */

/** Custom Responses stream: two interleaved function calls, then completed. */
function interleavedResponsesToolStream(): string[] {
  const events: string[] = [
    sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_s1', 'in_progress', [], { usage: { input_tokens: 20, output_tokens: 0 } }) }),
    sseFrame('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 0,
      item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_a', name: 'read_file', arguments: '' },
    }),
    sseFrame('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 1,
      item: { id: 'fc_2', type: 'function_call', status: 'in_progress', call_id: 'call_b', name: 'add', arguments: '' },
    }),
  ];
  // Interleaved argument fragments for the two calls.
  const fragments: { item: string; outputIndex: number; delta: string }[] = [
    { item: 'fc_1', outputIndex: 0, delta: '{"pa' },
    { item: 'fc_2', outputIndex: 1, delta: '{"x":' },
    { item: 'fc_1', outputIndex: 0, delta: 'th":"a.txt"}' },
    { item: 'fc_2', outputIndex: 1, delta: '2,"y":3}' },
  ];
  for (const fragment of fragments) {
    events.push(
      sseFrame('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: fragment.item,
        output_index: fragment.outputIndex,
        delta: fragment.delta,
      }),
    );
  }
  const calls: Array<{ item: string; outputIndex: number; id: string; name: string; args: string }> = [
    { item: 'fc_1', outputIndex: 0, id: 'call_a', name: 'read_file', args: '{"path":"a.txt"}' },
    { item: 'fc_2', outputIndex: 1, id: 'call_b', name: 'add', args: '{"x":2,"y":3}' },
  ];
  const output: unknown[] = [];
  for (const call of calls) {
    events.push(
      sseFrame('response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done',
        item_id: call.item,
        output_index: call.outputIndex,
        arguments: call.args,
      }),
      sseFrame('response.output_item.done', {
        type: 'response.output_item.done',
        output_index: call.outputIndex,
        item: functionCallItem(call.name, call.id, call.args, call.item),
      }),
    );
    output.push(functionCallItem(call.name, call.id, call.args, call.item));
  }
  events.push(
    sseFrame('response.completed', {
      type: 'response.completed',
      response: responsesEnvelope('resp_s1', 'completed', output, { usage: { input_tokens: 20, output_tokens: 7, total_tokens: 27 } }),
    }),
  );
  return events;
}

describe('C4 streaming tool loop', () => {
  it('chat -> responses aggregates interleaved tool_calls by index, executes each complete call once, and finishes on the next round', async () => {
    let call = 0;
    const f = await fixture(
      (req, res) => {
        call += 1;
        if (call === 1) {
          feedFrames(res, interleavedResponsesToolStream());
        } else {
          // Second round: a plain text answer.
          feedFrames(res, textStreamEvents('sum=5 and a.txt ready', { responseId: 'resp_s2' }));
        }
        void req;
      },
      {},
      [{ model: 'chat-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'chat-model',
      routes: [{ model: 'chat-model', upstreamUrl: f.upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const tools = [READ_TOOL, ADD_TOOL];
      const messages: Record<string, unknown>[] = [{ role: 'user', content: 'read a.txt and add 2 and 3' }];

      const firstResponse = await postChat(f.gateway, { model: 'chat-model', stream: true, messages, tools });
      const firstOutcome = collectChatStream(parseSseText(await firstResponse.text()));
      expect(firstOutcome.errors).toEqual([]);
      expect(firstOutcome.sawDone).toBe(true);
      expect(firstOutcome.finishReasons).toEqual(['tool_calls']);
      // delta.tool_calls aggregated by index: ids and names kept, fragments concatenated in order.
      expect(firstOutcome.toolCalls).toEqual([
        { index: 0, id: 'call_a', name: 'read_file', arguments: '{"path":"a.txt"}' },
        { index: 1, id: 'call_b', name: 'add', arguments: '{"x":2,"y":3}' },
      ]);

      const executedList: ExecutedTool[] = [];
      const { executed } = executeCompleteToolCalls(firstOutcome, (name, args) => {
        executedList.push({ id: '', name, args });
        return localTool(name, args);
      });
      expect(executed.map((e) => e.name)).toEqual(['read_file', 'add']);
      expect(executed.map((e) => e.args)).toEqual([{ path: 'a.txt' }, { x: 2, y: 3 }]);
      expect(executedList).toHaveLength(2);

      // Next round: keep the assistant message with tool_calls and send one role:"tool" per result.
      messages.push({ role: 'assistant', content: null, tool_calls: toolCallsOf(firstOutcome.toolCalls) });
      for (const item of executed) {
        const id = firstOutcome.toolCalls.find((c) => c.name === item.name && c.index === (item.name === 'read_file' ? 0 : 1))?.id ?? '';
        messages.push({ role: 'tool', tool_call_id: id, content: localTool(item.name, item.args) });
      }

      const secondResponse = await postChat(f.gateway, { model: 'chat-model', stream: true, messages, tools });
      const secondOutcome = collectChatStream(parseSseText(await secondResponse.text()));
      expect(secondOutcome.errors).toEqual([]);
      expect(secondOutcome.sawDone).toBe(true);
      expect(secondOutcome.text).toBe('sum=5 and a.txt ready');
      expect(secondOutcome.finishReasons).toEqual(['stop']);

      const sentSecond = f.upstream.requests[1]?.body ?? {};
      const input = sentSecond['input'] as Array<Record<string, unknown>>;
      expect(input.map((item) => item['type'])).toEqual(['message', 'function_call', 'function_call', 'function_call_output', 'function_call_output']);
      expect(input[1]).toMatchObject({ type: 'function_call', call_id: 'call_a', name: 'read_file', arguments: '{"path":"a.txt"}' });
      expect(input[2]).toMatchObject({ type: 'function_call', call_id: 'call_b', name: 'add', arguments: '{"x":2,"y":3}' });
      expect(input[3]).toMatchObject({ type: 'function_call_output', call_id: 'call_a', output: 'content of a.txt' });
      expect(input[4]).toMatchObject({ type: 'function_call_output', call_id: 'call_b', output: '5' });
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });

  it('chat -> chat streaming tool loop forwards tool_calls and role:tool messages to the next request', async () => {
    let call = 0;
    const f = await fixture((_req, res) => {
      call += 1;
      if (call === 1) {
        feedFrames(res, [
          chatChunk({ role: 'assistant', content: '' }),
          toolChunk(0, { id: 'call_a', name: 'read_file', arguments: '{"pa' }),
          toolChunk(1, { id: 'call_b', name: 'add', arguments: '{"x":' }),
          toolChunk(0, { arguments: 'th":"a.txt"}' }),
          toolChunk(1, { arguments: '2,"y":3}' }),
          chatChunk({}, { finishReason: 'tool_calls' }),
          CHAT_DONE,
        ]);
      } else {
        feedFrames(res, [
          chatChunk({ role: 'assistant', content: '' }),
          chatChunk({ content: 'final ' }),
          chatChunk({ content: 'answer' }),
          chatChunk({}, { finishReason: 'stop' }),
          CHAT_DONE,
        ]);
      }
    });
    try {
      const tools = [READ_TOOL, ADD_TOOL];
      const messages: Record<string, unknown>[] = [{ role: 'user', content: 'use both tools' }];
      const firstResponse = await postChat(f.gateway, { model: 'chat-model', stream: true, messages, tools });
      const firstOutcome = collectChatStream(parseSseText(await firstResponse.text()));
      expect(firstOutcome.toolCalls.map((c) => ({ index: c.index, id: c.id, name: c.name, arguments: c.arguments }))).toEqual([
        { index: 0, id: 'call_a', name: 'read_file', arguments: '{"path":"a.txt"}' },
        { index: 1, id: 'call_b', name: 'add', arguments: '{"x":2,"y":3}' },
      ]);
      const { executed } = executeCompleteToolCalls(firstOutcome, () => '');
      expect(executed).toHaveLength(2);

      messages.push({ role: 'assistant', content: null, tool_calls: toolCallsOf(firstOutcome.toolCalls) });
      for (const callItem of firstOutcome.toolCalls) {
        messages.push({ role: 'tool', tool_call_id: callItem.id, content: localTool(callItem.name, JSON.parse(callItem.arguments) as Record<string, unknown>) });
      }

      const secondResponse = await postChat(f.gateway, { model: 'chat-model', stream: true, messages, tools });
      const secondOutcome = collectChatStream(parseSseText(await secondResponse.text()));
      expect(secondOutcome.text).toBe('final answer');
      expect(secondOutcome.finishReasons).toEqual(['stop']);

      const sentSecond = f.upstream.requests[1]?.body?.['messages'] as Array<Record<string, unknown>>;
      expect(sentSecond.map((m) => m['role'])).toEqual(['user', 'assistant', 'tool', 'tool']);
      const assistantCalls = sentSecond[1]?.['tool_calls'] as Array<Record<string, unknown>>;
      expect(assistantCalls.map((c) => c['id'])).toEqual(['call_a', 'call_b']);
      expect(sentSecond[2]).toMatchObject({ role: 'tool', tool_call_id: 'call_a', content: 'content of a.txt' });
      expect(sentSecond[3]).toMatchObject({ role: 'tool', tool_call_id: 'call_b', content: '5' });
    } finally {
      await teardown(f);
    }
  });

  it('chat -> responses reports an interrupted stream as an error frame and no incomplete call is executed', async () => {
    const f = await fixture(
      (_req, res) => {
        writeSseHead(res);
        const events = [
          sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_abort', 'in_progress', [], { usage: { input_tokens: 20, output_tokens: 0 } }) }),
          sseFrame('response.output_item.added', {
            type: 'response.output_item.added',
            output_index: 0,
            item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_a', name: 'read_file', arguments: '' },
          }),
          sseFrame('response.function_call_arguments.delta', {
            type: 'response.function_call_arguments.delta',
            item_id: 'fc_1',
            output_index: 0,
            delta: '{"path":"a.txt"',
          }),
        ];
        for (const event of events) res.write(event);
        res.end();
      },
      {},
      [{ model: 'chat-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'chat-model',
      routes: [{ model: 'chat-model', upstreamUrl: f.upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', stream: true, messages: [{ role: 'user', content: 'read' }], tools: [READ_TOOL] });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors.length).toBeGreaterThan(0);
      expect(outcome.sawDone).toBe(false);
      const { executed, failedToParse } = executeCompleteToolCalls(outcome, () => '');
      expect(executed).toEqual([]);
      expect(failedToParse).toEqual([]);
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });

  it('chat -> chat interrupted tool stream reports an error and executes no call', async () => {
    const f = await fixture((_req, res) => {
      feedFrames(res, [
        chatChunk({ role: 'assistant', content: '' }),
        toolChunk(0, { id: 'call_a', name: 'read_file', arguments: '{"path":"a.txt"' }),
      ]);
    });
    try {
      const response = await postChat(f.gateway, { model: 'chat-model', stream: true, messages: [{ role: 'user', content: 'read' }], tools: [READ_TOOL] });
      const outcome = collectChatStream(parseSseText(await response.text()));
      expect(outcome.errors.length).toBeGreaterThan(0);
      expect(outcome.sawDone).toBe(false);
      expect(outcome.finishReasons).toEqual([]);
      const { executed } = executeCompleteToolCalls(outcome, () => '');
      expect(executed).toEqual([]);
    } finally {
      await teardown(f);
    }
  });

  it('messages -> chat streaming tool calls aggregate interleaved fragments into distinct tool_use blocks', async () => {
    const f = await fixture(
      (_req, res) =>
        feedFrames(res, [
          chatChunk({ role: 'assistant', content: '' }),
          toolChunk(0, { id: 'call_a', name: 'read_file', arguments: '{"pa' }),
          toolChunk(1, { id: 'call_b', name: 'add', arguments: '{"x":' }),
          toolChunk(0, { arguments: 'th":"a.txt"}' }),
          toolChunk(1, { arguments: '2,"y":3}' }),
          chatChunk({}, { finishReason: 'tool_calls' }),
          CHAT_DONE,
        ]),
      {},
      [{ model: 'claude-model', upstreamUrl: 'http://127.0.0.1:1', protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    );
    f.gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-model',
      routes: [{ model: 'claude-model', upstreamUrl: f.upstream.url, protocol: 'openai-chat-completions', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await fetch(`${f.gateway.url}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-model',
          max_tokens: 64,
          stream: true,
          tools: [
            { name: 'read_file', input_schema: READ_TOOL.function.parameters },
            { name: 'add', input_schema: ADD_TOOL.function.parameters },
          ],
          messages: [{ role: 'user', content: 'use both' }],
        }),
      });
      const events = parseSseText(await response.text());
      const starts = events.filter((e) => e.event === 'content_block_start');
      expect(starts.map((e) => e.json?.['content_block'])).toEqual([
        { type: 'tool_use', id: 'call_a', name: 'read_file', input: {} },
        { type: 'tool_use', id: 'call_b', name: 'add', input: {} },
      ]);
      expect(starts.map((e) => e.json?.['index'])).toEqual([0, 1]);
      const deltas = events.filter((e) => e.event === 'content_block_delta');
      expect(deltas.map((e) => e.json?.['index'])).toEqual([0, 1, 0, 1]);
      expect(deltas.map((e) => (e.json?.['delta'] as Record<string, unknown>)['partial_json'])).toEqual([
        '{"pa',
        '{"x":',
        'th":"a.txt"}',
        '2,"y":3}',
      ]);
      const messageDelta = events.find((e) => e.event === 'message_delta');
      expect(messageDelta?.json?.['delta']).toMatchObject({ stop_reason: 'tool_use' });
      expect(events.filter((e) => e.event === 'content_block_stop')).toHaveLength(2);
    } finally {
      await f.gateway.close();
      await f.upstream.close();
    }
  });
});
