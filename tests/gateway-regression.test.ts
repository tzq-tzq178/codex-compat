/**
 * 0.5 acceptance R01-R05: Responses compatibility and mixed-protocol isolation.
 */
import { describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway/server.js';
import {
  functionCallItem,
  jsonReply,
  parseSseText,
  responsesEnvelope,
  startUpstream,
  textItem,
  textStreamEvents,
  toolStreamEvents,
  writeSseHead,
} from './support/gateway-stub.js';

async function postJson(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; contentType: string | null; json: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    json: (await response.json()) as Record<string, unknown>,
  };
}

describe('R01 Responses non-streaming regression', () => {
  it('passes the response through and sends the bounded request upstream', async () => {
    const payload = responsesEnvelope('resp_r01', 'completed', [textItem('hello back')], {
      usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
    });
    const upstream = await startUpstream((_req, res) => jsonReply(res, 200, payload));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const tools = [{ type: 'function', name: 'read_file', parameters: { type: 'object', properties: {} } }];
      const result = await postJson(`${gateway.url}/v1/responses`, {
        model: 'claude-sonnet',
        input: 'hello',
        instructions: 'be brief',
        tools,
        tool_choice: 'auto',
        max_output_tokens: 50,
        temperature: 0.1,
        previous_response_id: 'resp_prev',
        store: true,
        stream: false,
      });
      expect(result.status).toBe(200);
      expect(result.contentType).toContain('application/json');
      expect(result.json).toEqual(payload);

      const sent = upstream.requests[0];
      expect(sent?.url).toBe('/v1/responses');
      const body = sent?.body;
      expect(body?.['model']).toBe('gpt-upstream');
      expect(body?.['input']).toBe('hello');
      expect(body?.['instructions']).toBe('be brief');
      expect(body?.['tools']).toEqual(tools);
      expect(body?.['tool_choice']).toBe('auto');
      expect(body?.['max_output_tokens']).toBe(50);
      expect(body?.['temperature']).toBe(0.1);
      expect(body?.['store']).toBe(false);
      expect(body?.['previous_response_id']).toBeUndefined();
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });
});

describe('R02 Responses streaming regression', () => {
  it('forwards the upstream SSE bytes unchanged', async () => {
    const frames = textStreamEvents('streamed text');
    const upstream = await startUpstream((_req, res) => {
      writeSseHead(res);
      for (const frame of frames) res.write(frame);
      res.end();
    });
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await fetch(`${gateway.url}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet', input: 'hi', stream: true, store: true }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const text = await response.text();
      expect(text).toBe(frames.join(''));
      const events = parseSseText(text);
      expect(events.map((e) => e.event)).toEqual([
        'response.created',
        'response.in_progress',
        'response.output_item.added',
        'response.content_part.added',
        'response.output_text.delta',
        'response.output_text.done',
        'response.content_part.done',
        'response.output_item.done',
        'response.completed',
      ]);
      expect(upstream.requests[0]?.body?.['store']).toBe(false);
      expect(upstream.requests[0]?.body?.['stream']).toBe(true);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });
});

describe('R03 Responses tool-call regression', () => {
  it('non-streaming function_call items and usage come back unchanged', async () => {
    const payload = responsesEnvelope('resp_r03', 'completed', [functionCallItem('read_file', 'call_1', '{"path":"a.txt"}')]);
    const upstream = await startUpstream((_req, res) => jsonReply(res, 200, payload));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const result = await postJson(`${gateway.url}/v1/responses`, {
        model: 'claude-sonnet',
        input: [
          { role: 'user', content: 'read' },
          { type: 'function_call', call_id: 'call_0', name: 'read_file', arguments: '{}' },
          { type: 'function_call_output', call_id: 'call_0', output: 'x' },
        ],
      });
      expect(result.status).toBe(200);
      expect(result.json).toEqual(payload);
      expect(Array.isArray(upstream.requests[0]?.body?.['input'])).toBe(true);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });

  it('streaming function_call_arguments events are forwarded byte-for-byte', async () => {
    const frames = toolStreamEvents([{ name: 'read_file', callId: 'call_1', argsChunks: ['{"path":', '"a.txt"}'] }]);
    const upstream = await startUpstream((_req, res) => {
      writeSseHead(res);
      for (const frame of frames) res.write(frame);
      res.end();
    });
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const response = await fetch(`${gateway.url}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet', input: 'read', stream: true }),
      });
      const text = await response.text();
      expect(text).toBe(frames.join(''));
      const events = parseSseText(text);
      const deltas = events.filter((e) => e.event === 'response.function_call_arguments.delta');
      expect(deltas.map((e) => e.json?.['delta'])).toEqual(['{"path":', '"a.txt"}']);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });
});

describe('R04 Responses error handling regression', () => {
  it('unknown model returns the Responses error envelope with 404', async () => {
    const upstream = await startUpstream((_req, res) => jsonReply(res, 200, responsesEnvelope('x', 'completed', [])));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const result = await postJson(`${gateway.url}/v1/responses`, { model: 'nope', input: 'hi' });
      expect(result.status).toBe(404);
      expect(result.json['type']).toBeUndefined();
      const error = result.json['error'] as Record<string, unknown>;
      expect(error['code']).toBe('not_found_error');
      expect(error['type']).toBe('invalid_request_error');
      expect(error['param']).toBeNull();
      expect(upstream.requests).toHaveLength(0);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });

  it('malformed JSON and missing input return the Responses envelope with 400', async () => {
    const upstream = await startUpstream((_req, res) => jsonReply(res, 200, responsesEnvelope('x', 'completed', [])));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const malformed = await fetch(`${gateway.url}/v1/responses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
      expect(malformed.status).toBe(400);
      const malformedBody = (await malformed.json()) as Record<string, unknown>;
      expect(malformedBody['type']).toBeUndefined();
      expect((malformedBody['error'] as Record<string, unknown>)['code']).toBe('invalid_request_error');

      const missing = await postJson(`${gateway.url}/v1/responses`, { model: 'claude-sonnet' });
      expect(missing.status).toBe(400);
      expect(((missing.json['error'] as Record<string, unknown>)['message'] as string)).toContain('input');
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });

  it('upstream HTTP errors propagate status and message in the Responses envelope', async () => {
    const upstream = await startUpstream((_req, res) => jsonReply(res, 500, { error: { message: 'upstream exploded' } }));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const result = await postJson(`${gateway.url}/v1/responses`, { model: 'claude-sonnet', input: 'hi' });
      expect(result.status).toBe(500);
      const error = result.json['error'] as Record<string, unknown>;
      expect(error['type']).toBe('server_error');
      expect(error['message']).toBe('upstream exploded');
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });

  it('upstream timeout ends with 504 and a Responses envelope', async () => {
    const upstream = await startUpstream((_req, res) => {
      // Never respond; the gateway timeout must fire.
      res.on('close', () => undefined);
    });
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
      upstreamTimeoutMs: 60,
    });
    try {
      const result = await postJson(`${gateway.url}/v1/responses`, { model: 'claude-sonnet', input: 'hi' });
      expect(result.status).toBe(504);
      const error = result.json['error'] as Record<string, unknown>;
      expect(error['type']).toBe('server_error');
      expect((error['message'] as string)).toContain('timed out');
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });

  it('rejects a Responses entry routed to a Messages upstream with 400', async () => {
    const upstream = await startUpstream((_req, res) => jsonReply(res, 200, { id: 'msg_x', type: 'message', role: 'assistant', content: [], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 } }));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-native',
      routes: [{ model: 'claude-native', upstreamUrl: upstream.url, protocol: 'anthropic-messages', upstreamModel: 'claude-upstream' }],
    });
    try {
      const result = await postJson(`${gateway.url}/v1/responses`, { model: 'claude-native', input: 'hi' });
      expect(result.status).toBe(400);
      expect(((result.json['error'] as Record<string, unknown>)['message'] as string)).toContain('unsupported protocol combination');
      expect(upstream.requests).toHaveLength(0);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });
});

describe('R05 mixed protocol concurrency', () => {
  it('serves Messages and Responses requests for the same model concurrently without crossing responses', async () => {
    const upstream = await startUpstream((request, res) => {
      const raw = JSON.stringify(request.body?.['input'] ?? '');
      const kind = raw.includes('slow') ? 'slow' : 'fast';
      const delay = kind === 'slow' ? 40 : 5;
      setTimeout(() => {
        jsonReply(res, 200, responsesEnvelope(`resp_${kind}`, 'completed', [textItem(`answer:${kind}`)]));
      }, delay);
    });
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' }],
    });
    try {
      const [messagesSlow, responsesFast, messagesFast, responsesSlow] = await Promise.all([
        postJson(`${gateway.url}/v1/messages`, { model: 'claude-sonnet', max_tokens: 8, messages: [{ role: 'user', content: 'slow' }] }),
        postJson(`${gateway.url}/v1/responses`, { model: 'claude-sonnet', input: 'fast' }),
        postJson(`${gateway.url}/v1/messages`, { model: 'claude-sonnet', max_tokens: 8, messages: [{ role: 'user', content: 'fast' }] }),
        postJson(`${gateway.url}/v1/responses`, { model: 'claude-sonnet', input: 'slow' }),
      ]);
      expect(messagesSlow.json['type']).toBe('message');
      expect((messagesSlow.json['content'] as Array<Record<string, unknown>>)[0]?.['text']).toBe('answer:slow');
      expect(responsesFast.json['object']).toBe('response');
      expect((responsesFast.json['output'] as Array<Record<string, unknown>>)[0]?.['id']).toBeDefined();
      expect((responsesFast.json['output'] as Array<{ content?: Array<{ text?: string }> }>)[0]?.content?.[0]?.text).toBe('answer:fast');
      expect((messagesFast.json['content'] as Array<Record<string, unknown>>)[0]?.['text']).toBe('answer:fast');
      const slowOut = (responsesSlow.json['output'] as Array<{ content?: Array<{ text?: string }> }>)[0]?.content?.[0]?.text;
      expect(slowOut).toBe('answer:slow');
      // Every upstream request carried its own shape: Messages entries arrive
      // translated (input array with input_text) and Responses entries unchanged.
      const responsesRequests = upstream.requests.filter((r) => typeof r.body?.['input'] === 'string');
      const messageRequests = upstream.requests.filter((r) => Array.isArray(r.body?.['input']));
      expect(responsesRequests.map((r) => r.body?.['input']).sort()).toEqual(['fast', 'slow']);
      expect(messageRequests).toHaveLength(2);
      const messageInputs = messageRequests.map((r) => JSON.stringify(r.body?.['input']));
      expect(messageInputs.every((t) => t.includes('input_text'))).toBe(true);
      expect(messageInputs.some((t) => t.includes('slow'))).toBe(true);
      expect(messageInputs.some((t) => t.includes('fast'))).toBe(true);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });

  it('isolates a Messages->Messages upstream from a Messages->Responses upstream in parallel', async () => {
    const nativeUpstream = await startUpstream((_req, res) =>
      jsonReply(res, 200, { id: 'msg_native', type: 'message', role: 'assistant', model: 'claude-upstream', content: [{ type: 'text', text: 'native' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }),
    );
    const translatedUpstream = await startUpstream((_req, res) => jsonReply(res, 200, responsesEnvelope('resp_tr', 'completed', [textItem('translated')])));
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'native',
      routes: [
        { model: 'native', upstreamUrl: nativeUpstream.url, protocol: 'anthropic-messages', upstreamModel: 'claude-upstream' },
        { model: 'translated', upstreamUrl: translatedUpstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' },
      ],
    });
    try {
      const [a, b] = await Promise.all([
        postJson(`${gateway.url}/v1/messages`, { model: 'native', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }),
        postJson(`${gateway.url}/v1/messages`, { model: 'translated', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }),
      ]);
      expect(a.json['id']).toBe('msg_native');
      expect(a.json['content']).toEqual([{ type: 'text', text: 'native' }]);
      expect(b.json['id']).toBe('msg_resp_tr');
      expect(b.json['content']).toEqual([{ type: 'text', text: 'translated' }]);
      expect(nativeUpstream.requests[0]?.url).toBe('/v1/messages');
      expect(translatedUpstream.requests[0]?.url).toBe('/v1/responses');
      expect(nativeUpstream.requests[0]?.body?.['messages']).toEqual([{ role: 'user', content: 'hi' }]);
      expect(translatedUpstream.requests[0]?.body?.['input']).toEqual([
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
      ]);
    } finally {
      await gateway.close();
      await nativeUpstream.close();
      await translatedUpstream.close();
    }
  });
});
