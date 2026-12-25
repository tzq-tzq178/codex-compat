/**
 * CC-081-TRUST-CLOSE-01 packages A (F06/F07 gateway), B2 (F05) and D (F03/F04):
 *  - an internal route key echoed by an upstream error never reaches the downstream body, a
 *    streamed error frame or a log line — on every entry protocol and every conversion direction;
 *  - normal model output is not rewritten;
 *  - a conversion direction never turns an upstream failure into a normal terminal event;
 *  - the request lifecycle records a truthful stream terminal (ok / error / timeout / aborted /
 *    unconfirmed) without changing the native byte stream, and a stalled drain ends when the
 *    request is cancelled or times out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { request as httpRequest } from 'node:http';
import { createGateway } from '../src/gateway/server.js';
import type { GatewayHandle, GatewayOptions, GatewayRoute } from '../src/gateway/types.js';
import {
  jsonReply,
  parseSseText,
  responsesEnvelope,
  sseFrame,
  startUpstream,
  textStreamEvents,
  writeSseHead,
  type StubUpstream,
} from './support/gateway-stub.js';

const ROUTE_KEY = 'sk-route-secret-ABCDEF1234567890';
const ROUTE_KEY_2 = 'sk-route-secret-ZYXWVUT9876543210';

interface Fixture {
  upstream: StubUpstream;
  gateway: GatewayHandle;
  logs: string[];
}

afterEach(() => {
  delete process.env.CC_TRUST_ROUTE_KEY;
  delete process.env.CC_TRUST_ROUTE_KEY_2;
  vi.restoreAllMocks();
});

async function fixture(
  handler: Parameters<typeof startUpstream>[0],
  route: Partial<GatewayRoute> = {},
  extra: Partial<GatewayOptions> = {},
): Promise<Fixture> {
  const logs: string[] = [];
  const upstream = await startUpstream(handler);
  const routes: GatewayRoute[] = [
    { model: 'm', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream', ...route },
  ];
  const gateway = await createGateway({
    port: 0,
    defaultModel: 'm',
    routes,
    log: (line) => logs.push(line),
    ...extra,
  });
  return { upstream, gateway, logs };
}

async function teardown(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

type Entry = 'messages' | 'responses' | 'chat';

function entryPath(entry: Entry): string {
  return entry === 'messages' ? '/v1/messages' : entry === 'responses' ? '/v1/responses' : '/v1/chat/completions';
}

function entryBody(entry: Entry, extra: Record<string, unknown> = {}): Record<string, unknown> {
  if (entry === 'messages') return { model: 'm', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }], ...extra };
  if (entry === 'responses') return { model: 'm', input: 'hi', ...extra };
  return { model: 'm', messages: [{ role: 'user', content: 'hi' }], ...extra };
}

async function post(entry: Entry, gateway: GatewayHandle, extra: Record<string, unknown> = {}): Promise<Response> {
  return fetch(`${gateway.url}${entryPath(entry)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(entryBody(entry, extra)),
  });
}

function chatCompletion(content: string, finishReason = 'stop'): Record<string, unknown> {
  return {
    id: 'chatcmpl_1',
    object: 'chat.completion',
    created: 1700000000,
    model: 'gpt-upstream',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finishReason }],
  };
}

function responsesText(text: string, status = 'completed', extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'resp_1',
    object: 'response',
    status,
    model: 'gpt-upstream',
    output: [
      { id: 'msg_1', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] },
    ],
    ...extra,
  };
}

/** Wait until the captured log contains a line matching the pattern (bounded). */
async function waitForLog(logs: string[], pattern: RegExp, ms = 4000): Promise<string> {
  const deadline = Date.now() + ms;
  for (;;) {
    const hit = logs.find((line) => pattern.test(line));
    if (hit !== undefined) return hit;
    if (Date.now() > deadline) throw new Error(`log pattern ${String(pattern)} not seen; logs=${JSON.stringify(logs)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('A01-A02: an upstream error echoing the internal route key is redacted, the status kept', () => {
  it('A01: 401 echo — downstream body has no plaintext key, authentication failure kept', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    const f = await fixture(
      (_req, res) => jsonReply(res, 401, { error: { message: `Incorrect API key provided: ${ROUTE_KEY}` } }),
      { keyEnv: 'CC_TRUST_ROUTE_KEY' },
    );
    try {
      const response = await post('messages', f.gateway);
      const text = await response.text();
      expect(response.status).toBe(401);
      expect(text).not.toContain(ROUTE_KEY);
      expect(text).toContain('[REDACTED]');
      const body = JSON.parse(text) as { type: string; error: { type: string; message: string } };
      expect(body.type).toBe('error');
      expect(body.error.type).toBe('authentication_error');
      expect(body.error.message).toContain('Incorrect API key provided');
      expect(f.logs.join('\n')).not.toContain(ROUTE_KEY);
      expect(f.upstream.requests[0]?.headers.authorization).toBe(`Bearer ${ROUTE_KEY}`);
    } finally {
      await teardown(f);
    }
  });

  it('A02: 400/403/429/500 echoes are redacted and the error class is not lost', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    for (const status of [400, 403, 429, 500]) {
      const f = await fixture(
        (_req, res) => jsonReply(res, status, { error: { message: `failed for credential ${ROUTE_KEY}` } }),
        { keyEnv: 'CC_TRUST_ROUTE_KEY' },
      );
      try {
        const response = await post('messages', f.gateway);
        const text = await response.text();
        expect(response.status, `status ${status}`).toBe(status);
        expect(text, `status ${status}`).not.toContain(ROUTE_KEY);
        expect(text).toContain('[REDACTED]');
        const body = JSON.parse(text) as { error: { type: string } };
        expect(body.error.type).not.toBe('');
      } finally {
        await teardown(f);
      }
    }
  });
});

describe('A03-A05: streamed error frames, exceptions, logs and every entry/direction', () => {
  it('A03: an SSE error event that echoes the key leaks nothing and never fabricates a normal end', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    const f = await fixture(
      (_req, res) => {
        writeSseHead(res);
        res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_e', 'in_progress', []) }));
        res.write(sseFrame('error', { type: 'error', message: `upstream rejected credential ${ROUTE_KEY}` }));
        res.end();
      },
      { keyEnv: 'CC_TRUST_ROUTE_KEY' },
    );
    try {
      const response = await post('messages', f.gateway, { stream: true });
      const text = await response.text();
      expect(response.status).toBe(200);
      expect(text).not.toContain(ROUTE_KEY);
      const events = parseSseText(text);
      expect(events.some((e) => e.event === 'error')).toBe(true);
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
      expect(text).toContain('[REDACTED]');
      expect(f.logs.join('\n')).not.toContain(ROUTE_KEY);
    } finally {
      await teardown(f);
    }
  });

  it('A04: an exception carrying the secret is redacted in the response body and the logs', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    const f = await fixture((_req, res) => jsonReply(res, 200, {}), { keyEnv: 'CC_TRUST_ROUTE_KEY' });
    try {
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (String(input).startsWith(f.upstream.url)) throw new Error(`socket closed while sending ${ROUTE_KEY}`);
        return realFetch(input, init);
      });
      const response = await post('messages', f.gateway);
      const text = await response.text();
      expect(response.status).toBe(502);
      expect(text).not.toContain(ROUTE_KEY);
      expect(text).toContain('[REDACTED]');
      expect(f.logs.join('\n')).not.toContain(ROUTE_KEY);
    } finally {
      await teardown(f);
    }
  });

  it('A05: the same boundary holds across chat entry and both conversion directions', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    const echo: Parameters<typeof startUpstream>[0] = (_req, res) => {
      jsonReply(res, 401, { error: { message: `rejected key ${ROUTE_KEY}` } });
    };
    // messages entry -> responses upstream
    const f1 = await fixture(echo, { keyEnv: 'CC_TRUST_ROUTE_KEY' });
    try {
      const r = await post('messages', f1.gateway);
      const t = await r.text();
      expect(r.status).toBe(401);
      expect(t).not.toContain(ROUTE_KEY);
    } finally {
      await teardown(f1);
    }
    // responses entry -> chat upstream
    const f2 = await fixture(echo, { keyEnv: 'CC_TRUST_ROUTE_KEY', protocol: 'openai-chat-completions' });
    try {
      const r = await post('responses', f2.gateway);
      const t = await r.text();
      expect(r.status).toBe(401);
      expect(t).not.toContain(ROUTE_KEY);
    } finally {
      await teardown(f2);
    }
    // chat entry -> responses upstream
    const f3 = await fixture(echo, { keyEnv: 'CC_TRUST_ROUTE_KEY' });
    try {
      const r = await post('chat', f3.gateway);
      const t = await r.text();
      expect(r.status).toBe(401);
      expect(t).not.toContain(ROUTE_KEY);
    } finally {
      await teardown(f3);
    }
    // chat entry -> chat upstream (validator path)
    const f4 = await fixture(echo, { keyEnv: 'CC_TRUST_ROUTE_KEY', protocol: 'openai-chat-completions' });
    try {
      const r = await post('chat', f4.gateway);
      const t = await r.text();
      expect(r.status).toBe(401);
      expect(t).not.toContain(ROUTE_KEY);
    } finally {
      await teardown(f4);
    }
  });
});

describe('A06-A08: normal diagnostics stay, normal model output is untouched, concurrent keys stay isolated', () => {
  it('A06: an error without a secret keeps its diagnostic text', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    const f = await fixture((_req, res) => jsonReply(res, 400, { error: { message: 'model m was not found' } }), {
      keyEnv: 'CC_TRUST_ROUTE_KEY',
    });
    try {
      const response = await post('messages', f.gateway);
      const body = (await response.json()) as { error: { message: string } };
      expect(response.status).toBe(400);
      expect(body.error.message).toBe('model m was not found');
    } finally {
      await teardown(f);
    }
  });

  it('A07: a normal native Responses stream is byte-identical and a native JSON body is untouched', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    const frames = textStreamEvents('hello world');
    const f = await fixture(
      (_req, res) => {
        writeSseHead(res);
        for (const frame of frames) res.write(frame);
        res.end();
      },
      { keyEnv: 'CC_TRUST_ROUTE_KEY', protocol: 'openai-responses' },
    );
    try {
      const response = await post('responses', f.gateway, { stream: true });
      const text = await response.text();
      expect(text).toBe(frames.join(''));
    } finally {
      await teardown(f);
    }
    const jsonBody = responsesText('hello world');
    const f2 = await fixture((_req, res) => jsonReply(res, 200, jsonBody), {
      keyEnv: 'CC_TRUST_ROUTE_KEY',
      protocol: 'openai-responses',
    });
    try {
      const response = await post('responses', f2.gateway);
      const text = await response.text();
      expect(text).toBe(JSON.stringify(jsonBody));
    } finally {
      await teardown(f2);
    }
  });

  it('A08: concurrent requests with different route keys never leak either key into the other reply', async () => {
    process.env.CC_TRUST_ROUTE_KEY = ROUTE_KEY;
    process.env.CC_TRUST_ROUTE_KEY_2 = ROUTE_KEY_2;
    const upstream = await startUpstream((req, res) => {
      const auth = req.headers.authorization ?? '';
      jsonReply(res, 401, { error: { message: `rejected ${auth}` } });
    });
    const logs: string[] = [];
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'm1',
      routes: [
        { model: 'm1', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt', keyEnv: 'CC_TRUST_ROUTE_KEY' },
        { model: 'm2', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt', keyEnv: 'CC_TRUST_ROUTE_KEY_2' },
      ],
      log: (line) => logs.push(line),
    });
    try {
      const [r1, r2] = await Promise.all([
        fetch(`${gateway.url}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'm1', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }),
        }),
        fetch(`${gateway.url}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'm2', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }),
        }),
      ]);
      const [t1, t2] = await Promise.all([r1.text(), r2.text()]);
      expect(r1.status).toBe(401);
      expect(r2.status).toBe(401);
      expect(t1).not.toContain(ROUTE_KEY);
      expect(t1).not.toContain(ROUTE_KEY_2);
      expect(t2).not.toContain(ROUTE_KEY);
      expect(t2).not.toContain(ROUTE_KEY_2);
      expect(t1).toContain('[REDACTED]');
      expect(t2).toContain('[REDACTED]');
      expect(logs.join('\n')).not.toContain(ROUTE_KEY);
      expect(logs.join('\n')).not.toContain(ROUTE_KEY_2);
    } finally {
      await gateway.close();
      await upstream.close();
    }
  });
});

describe('B13-B16: an upstream failure never becomes a normal terminal event in conversion', () => {
  it('B13: Responses failed -> Messages is an error, never end_turn', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, responsesText('partial', 'failed', { error: { message: 'upstream failed' } })));
    try {
      const response = await post('messages', f.gateway);
      const text = await response.text();
      expect(response.status).toBe(502);
      expect(text).not.toContain('end_turn');
      const body = JSON.parse(text) as { type: string; error: { message: string; type: string } };
      expect(body.type).toBe('error');
      expect(body.error.message).toContain('upstream failed');
    } finally {
      await teardown(f);
    }
  });

  it('B14: Responses failed -> Chat is an error, never finish_reason stop', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, responsesText('partial', 'failed', { error: { message: 'upstream failed' } })));
    try {
      const response = await post('chat', f.gateway);
      const text = await response.text();
      expect(response.status).toBe(502);
      expect(text).not.toContain('"stop"');
      const body = JSON.parse(text) as { error: { message: string } };
      expect(body.error).toBeDefined();
    } finally {
      await teardown(f);
    }
  });

  it('B15: Chat error object -> Responses is an error, never status completed', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, { error: { message: 'chat upstream broke' } }), {
      protocol: 'openai-chat-completions',
    });
    try {
      const response = await post('responses', f.gateway);
      const text = await response.text();
      expect(response.status).toBe(502);
      expect(text).not.toContain('"completed"');
      const body = JSON.parse(text) as { error: { message: string } };
      expect(body.error.message).toContain('chat upstream broke');
    } finally {
      await teardown(f);
    }
  });

  it('B16: Chat empty choices -> Responses or Messages never fabricates a completed answer', async () => {
    const chatEmpty = { id: 'chatcmpl_1', object: 'chat.completion', created: 1700000000, choices: [] };
    const f = await fixture((_req, res) => jsonReply(res, 200, chatEmpty), { protocol: 'openai-chat-completions' });
    try {
      const r = await post('responses', f.gateway);
      const t = await r.text();
      expect(r.status).toBe(502);
      expect(t).not.toContain('"completed"');
      expect(t).not.toContain('[DONE]');
    } finally {
      await teardown(f);
    }
    const f2 = await fixture((_req, res) => jsonReply(res, 200, chatEmpty), { protocol: 'openai-chat-completions' });
    try {
      const r = await post('messages', f2.gateway);
      const t = await r.text();
      expect(r.status).toBe(502);
      expect(t).not.toContain('end_turn');
    } finally {
      await teardown(f2);
    }
  });

  it('B17: an explicit error with output fields present still fails', async () => {
    const f = await fixture((_req, res) =>
      jsonReply(res, 200, {
        id: 'resp_1',
        status: 'completed',
        error: { message: 'error arrives first' },
        output: [{ id: 'm', type: 'message', content: [{ type: 'output_text', text: 'partial' }] }],
      }),
    );
    try {
      const response = await post('messages', f.gateway);
      const text = await response.text();
      expect(response.status).toBe(502);
      expect(text).toContain('error arrives first');
      expect(text).not.toContain('end_turn');
    } finally {
      await teardown(f);
    }
  });
});

describe('B18-B22: compatible conversions still work, incl. tools and the documented partial states', () => {
  it('B18: normal chat text -> Responses still translates', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('hello')), { protocol: 'openai-chat-completions' });
    try {
      const response = await post('responses', f.gateway);
      const body = (await response.json()) as Record<string, unknown>;
      expect(response.status).toBe(200);
      expect(body['status']).toBe('completed');
      const output = body['output'] as Array<Record<string, unknown>>;
      expect(output[0]?.['content']).toEqual([{ type: 'output_text', text: 'hello', annotations: [] }]);
    } finally {
      await teardown(f);
    }
  });

  it('B18b: normal Responses text -> Chat still translates', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, responsesText('hello')));
    try {
      const response = await post('chat', f.gateway);
      const body = (await response.json()) as Record<string, unknown>;
      expect(response.status).toBe(200);
      const choices = body['choices'] as Array<Record<string, unknown>>;
      expect(choices[0]?.['finish_reason']).toBe('stop');
      expect((choices[0]?.['message'] as Record<string, unknown>)['content']).toBe('hello');
    } finally {
      await teardown(f);
    }
  });

  it('B19: a tool call from Chat -> Responses keeps its function_call output', async () => {
    const toolBody = {
      id: 'chatcmpl_t',
      object: 'chat.completion',
      created: 1700000000,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
    };
    const f = await fixture((_req, res) => jsonReply(res, 200, toolBody), { protocol: 'openai-chat-completions' });
    try {
      const response = await post('responses', f.gateway);
      const body = (await response.json()) as Record<string, unknown>;
      expect(response.status).toBe(200);
      const output = body['output'] as Array<Record<string, unknown>>;
      const call = output.find((item) => item['type'] === 'function_call');
      expect(call, JSON.stringify(body)).toBeDefined();
      expect(call?.['name']).toBe('lookup');
      expect(call?.['arguments']).toBe('{"q":"x"}');
    } finally {
      await teardown(f);
    }
  });

  it('B20: incomplete length / max_output_tokens stays a partial completion, not a transport error', async () => {
    const f = await fixture((_req, res) =>
      jsonReply(res, 200, responsesText('par', 'incomplete', { incomplete_details: { reason: 'max_output_tokens' } })),
    );
    try {
      const response = await post('messages', f.gateway);
      const body = (await response.json()) as Record<string, unknown>;
      expect(response.status).toBe(200);
      expect(body['stop_reason']).toBe('max_tokens');
      const content = body['content'] as Array<Record<string, unknown>>;
      expect(content[0]?.['text']).toBe('par');
    } finally {
      await teardown(f);
    }
    const f2 = await fixture((_req, res) => jsonReply(res, 200, chatCompletion('par', 'length')), {
      protocol: 'openai-chat-completions',
    });
    try {
      const response = await post('responses', f2.gateway);
      const body = (await response.json()) as Record<string, unknown>;
      expect(response.status).toBe(200);
      expect(body['status']).toBe('incomplete');
      expect((body['incomplete_details'] as Record<string, unknown>)['reason']).toBe('max_output_tokens');
    } finally {
      await teardown(f2);
    }
  });

  it('B21: an unsupported combination is still refused with 400', async () => {
    const f = await fixture((_req, res) => jsonReply(res, 200, {}), { protocol: 'anthropic-messages' });
    try {
      const response = await post('responses', f.gateway);
      const text = await response.text();
      expect(response.status).toBe(400);
      expect(text).toContain('not supported');
    } finally {
      await teardown(f);
    }
  });
});

describe('D05-D11: stream terminal facts, truncation and no fabricated success', () => {
  it('D05: a native Responses stream that ends without a terminal event reports unconfirmed and adds nothing', async () => {
    const frames = [
      sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_cut', 'in_progress', []) }),
      sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'partial' }),
    ];
    const f = await fixture(
      (_req, res) => {
        writeSseHead(res);
        for (const frame of frames) res.write(frame);
        res.end();
      },
      { protocol: 'openai-responses' },
    );
    try {
      const response = await post('responses', f.gateway, { stream: true });
      const text = await response.text();
      expect(text).toBe(frames.join(''));
      const line = await waitForLog(f.logs, /stream=unconfirmed/);
      expect(line).toContain('stream=unconfirmed');
    } finally {
      await teardown(f);
    }
  });

  it('D06-D07: an upstream connection drop or failed event yields an error event and no message_stop', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_die', 'in_progress', []) }));
      setTimeout(() => res.socket?.destroy(), 20);
    });
    try {
      const response = await post('messages', f.gateway, { stream: true });
      const events = parseSseText(await response.text());
      expect(events.some((e) => e.event === 'error')).toBe(true);
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
    } finally {
      await teardown(f);
    }
    const f2 = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_f', 'in_progress', []) }));
      res.write(sseFrame('response.failed', { type: 'response.failed', response: { ...responsesEnvelope('resp_f', 'failed', []), error: { message: 'stream failed' } } }));
      res.end();
    });
    try {
      const response = await post('messages', f2.gateway, { stream: true });
      const events = parseSseText(await response.text());
      expect(events.some((e) => e.event === 'error')).toBe(true);
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
      expect(events[events.length - 1]?.event).toBe('error');
    } finally {
      await teardown(f2);
    }
  });

  it('D08: an upstream timeout yields an error event and a timeout terminal in the log', async () => {
    const f = await fixture(
      (_req, res) => {
        writeSseHead(res);
        res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_t', 'in_progress', []) }));
        // hang: never complete
      },
      {},
      { upstreamTimeoutMs: 200 },
    );
    try {
      const response = await post('messages', f.gateway, { stream: true });
      const events = parseSseText(await response.text());
      expect(events.some((e) => e.event === 'error')).toBe(true);
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
      const line = await waitForLog(f.logs, /stream=timeout/);
      expect(line).toContain('stream=timeout');
    } finally {
      await teardown(f);
    }
  });

  it('D10-D11: HTTP 200 with a task-level failure logs the failure and never re-requests', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_f', 'in_progress', []) }));
      res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'x' }));
      res.write(sseFrame('response.failed', { type: 'response.failed', response: { ...responsesEnvelope('resp_f', 'failed', []), error: { message: 'midstream failed' } } }));
      res.end();
    });
    try {
      const response = await post('messages', f.gateway, { stream: true });
      expect(response.status).toBe(200);
      const events = parseSseText(await response.text());
      expect(events.some((e) => e.event === 'error')).toBe(true);
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
      await waitForLog(f.logs, /stream=error/);
      expect(f.upstream.requests).toHaveLength(1);
    } finally {
      await teardown(f);
    }
  });
});

describe('D13-D20: stalled drain ends on timeout/cancel, resources release, the service keeps serving', () => {
  function pausedRequest(gateway: GatewayHandle, path: string, body: unknown): ReturnType<typeof httpRequest> {
    const url = new URL(path, gateway.url);
    const payload = JSON.stringify(body);
    const req = httpRequest({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
    });
    req.on('response', (res) => {
      // Never read: the gateway's socket buffer fills up and res.write() starts returning false.
      res.pause();
    });
    req.on('error', () => undefined);
    req.end(payload);
    return req;
  }

  function bigStream(done: () => void): Parameters<typeof startUpstream>[0] {
    return (_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_big', 'in_progress', []) }));
      const timer = setInterval(() => {
        if (res.destroyed || res.writableEnded) {
          clearInterval(timer);
          done();
          return;
        }
        res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'x'.repeat(16 * 1024) }));
      }, 5);
      res.on('close', () => {
        clearInterval(timer);
        done();
      });
    };
  }

  it('D13: a stalled drain ends at the upstream timeout instead of hanging forever', async () => {
    let upstreamClosed = false;
    const f = await fixture(bigStream(() => { upstreamClosed = true; }), {}, { upstreamTimeoutMs: 250 });
    const req = pausedRequest(f.gateway, '/v1/messages', entryBody('messages', { stream: true }));
    try {
      const line = await waitForLog(f.logs, /stream=timeout/, 6000);
      expect(line).toContain('stream=timeout');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(upstreamClosed).toBe(true);
    } finally {
      req.destroy();
      await teardown(f);
    }
  });

  it('D14-D15: a client that pauses and then disconnects ends a blocked drain promptly', async () => {
    let upstreamClosed = false;
    const f = await fixture(bigStream(() => { upstreamClosed = true; }));
    const req = pausedRequest(f.gateway, '/v1/messages', entryBody('messages', { stream: true }));
    try {
      await new Promise((resolve) => setTimeout(resolve, 150));
      req.destroy();
      const line = await waitForLog(f.logs, /stream=aborted/, 4000);
      expect(line).toContain('stream=aborted');
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(upstreamClosed).toBe(true);
    } finally {
      await teardown(f);
    }
  });

  it('D17-D18-D20: repeated cancellations leak nothing and normal requests keep working', async () => {
    const f = await fixture((req, res) => {
      if (req.body?.['model'] === 'slow') {
        writeSseHead(res);
        res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_s', 'in_progress', []) }));
        setTimeout(() => res.end(), 2000);
        return;
      }
      jsonReply(res, 200, responsesText('ok'));
    });
    try {
      for (let i = 0; i < 3; i += 1) {
        const controller = new AbortController();
        const p = fetch(`${f.gateway.url}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'slow', max_tokens: 16, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
          signal: controller.signal,
        }).catch(() => null);
        setTimeout(() => controller.abort(), 30);
        await p;
      }
      const response = await post('messages', f.gateway);
      const body = (await response.json()) as Record<string, unknown>;
      expect(response.status).toBe(200);
      const content = body['content'] as Array<Record<string, unknown>>;
      expect(content[0]?.['text']).toBe('ok');
    } finally {
      await teardown(f);
    }
  });

  it('D19: closing the gateway during an active stream completes without hanging', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_c', 'in_progress', []) }));
      // keep the stream open
    });
    const controller = new AbortController();
    const p = fetch(`${f.gateway.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', max_tokens: 16, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      signal: controller.signal,
    }).then((r) => r.body?.getReader().read()).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = Date.now();
    await f.gateway.close();
    expect(Date.now() - started).toBeLessThan(3000);
    controller.abort();
    await p;
    await f.upstream.close();
  });

  it('D21: a slow-reading client still gets a bounded, complete normal response', async () => {
    const frames: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      frames.push(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', delta: `chunk-${i};` }));
    }
    const full = [
      sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_bp', 'in_progress', []) }),
      ...frames,
      sseFrame('response.completed', { type: 'response.completed', response: responsesEnvelope('resp_bp', 'completed', []) }),
    ].join('');
    const f = await fixture(
      (_req, res) => {
        writeSseHead(res);
        const bytes = Buffer.from(full, 'utf8');
        for (let offset = 0; offset < bytes.length; offset += 2048) {
          res.write(bytes.subarray(offset, offset + 2048));
        }
        res.end();
      },
      { protocol: 'openai-responses' },
    );
    try {
      const response = await post('responses', f.gateway, { stream: true });
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      let received = '';
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = (await reader!.read()) ?? { done: true, value: undefined };
        if (done) break;
        received += decoder.decode(value, { stream: true });
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      expect(received.replace(/\r\n/g, '\n')).toBe(full.replace(/\r\n/g, '\n'));
    } finally {
      await teardown(f);
    }
  });
});

describe('D21b: a stream that is not finished arrives without whole-body buffering', () => {
  it('the first delta reaches the client before the upstream ends the stream', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_fb', 'in_progress', []) }));
      res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'first' }));
      setTimeout(() => {
        res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'second' }));
        res.write(sseFrame('response.completed', { type: 'response.completed', response: responsesEnvelope('resp_fb', 'completed', []) }));
        res.end();
      }, 500);
    });
    try {
      const started = Date.now();
      const response = await post('responses', f.gateway, { stream: true });
      const reader = response.body?.getReader();
      const first = await reader!.read();
      const firstAt = Date.now() - started;
      expect(new TextDecoder().decode(first.value)).toContain('first');
      expect(firstAt).toBeLessThan(400);
      let rest = '';
      for (;;) {
        const { done, value } = await reader!.read();
        if (done) break;
        rest += new TextDecoder().decode(value, { stream: true });
      }
      expect(rest).toContain('second');
    } finally {
      await teardown(f);
    }
  });
});
