/**
 * 0.5 acceptance P01-P04: protocol detection, conflict and invalid requests.
 * (docs/acceptance-0.5.md)
 */
import { describe, expect, it } from 'vitest';
import { detectAndValidate, detectRoute } from '../src/gateway/detect.js';
import { createGateway } from '../src/gateway/server.js';
import type { GatewayHandle } from '../src/gateway/types.js';
import { jsonReply, startUpstream, type StubUpstream } from './support/gateway-stub.js';

function validMessagesBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { model: 'claude-sonnet', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }], ...extra };
}

function validResponsesBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { model: 'claude-sonnet', input: 'hi', ...extra };
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown>; headers: Headers }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return { status: response.status, json: parsed, headers: response.headers };
}

interface Fixture {
  upstream: StubUpstream;
  gateway: GatewayHandle;
}

async function fixture(handler: Parameters<typeof startUpstream>[0] = (_req, res) => jsonReply(res, 200, {})): Promise<Fixture> {
  const upstream = await startUpstream(handler);
  const gateway = await createGateway({
    port: 0,
    defaultModel: 'claude-sonnet',
    routes: [
      { model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' },
      { model: 'claude-native', upstreamUrl: upstream.url, protocol: 'anthropic-messages', upstreamModel: 'claude-upstream' },
    ],
  });
  return { upstream, gateway };
}

async function teardown(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

describe('P01 Messages protocol detection', () => {
  it('routes POST /v1/messages to the Anthropic Messages chain', () => {
    expect(detectRoute('POST', '/v1/messages')).toEqual({ kind: 'route', protocol: 'anthropic-messages', path: '/v1/messages' });
    expect(detectRoute('POST', '/v1/messages/')).toEqual({ kind: 'route', protocol: 'anthropic-messages', path: '/v1/messages' });
    expect(detectRoute('POST', '/v1/messages?beta=true')).toEqual({ kind: 'route', protocol: 'anthropic-messages', path: '/v1/messages' });
  });

  it('accepts a valid Messages body with text and tool blocks', () => {
    const result = detectAndValidate(
      'POST',
      '/v1/messages',
      JSON.stringify(
        validMessagesBody({
          system: 'be brief',
          tools: [{ name: 'read_file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }],
          tool_choice: { type: 'tool', name: 'read_file' },
          messages: [
            { role: 'user', content: [{ type: 'text', text: 'read it' }] },
            { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'hello' }] },
          ],
        }),
      ),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.protocol).toBe('anthropic-messages');
  });
});

describe('P02 Responses protocol detection', () => {
  it('routes POST /v1/responses to the OpenAI Responses chain', () => {
    expect(detectRoute('POST', '/v1/responses')).toEqual({ kind: 'route', protocol: 'openai-responses', path: '/v1/responses' });
    expect(detectRoute('POST', '/v1/responses/')).toEqual({ kind: 'route', protocol: 'openai-responses', path: '/v1/responses' });
    expect(detectRoute('POST', '/v1/responses?x=1')).toEqual({ kind: 'route', protocol: 'openai-responses', path: '/v1/responses' });
  });

  it('accepts a valid Responses body with function_call items', () => {
    const result = detectAndValidate(
      'POST',
      '/v1/responses',
      JSON.stringify(
        validResponsesBody({
          input: [
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
            { type: 'function_call', call_id: 'call_1', name: 'f', arguments: '{}' },
            { type: 'function_call_output', call_id: 'call_1', output: 'r' },
          ],
          tools: [{ type: 'function', name: 'f', parameters: { type: 'object', properties: {} } }],
        }),
      ),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.protocol).toBe('openai-responses');
  });
});

describe('P03 protocol conflict and precedence', () => {
  it('only exact entry paths are recognised', () => {
    expect(detectRoute('POST', '/v1/messages/extra')).toEqual({ kind: 'not-found' });
    expect(detectRoute('POST', '/v1/messagesx')).toEqual({ kind: 'not-found' });
    expect(detectRoute('POST', '/v1/chat/completions/extra')).toEqual({ kind: 'not-found' });
    expect(detectRoute('POST', '/v1/chat/completions')).toEqual({ kind: 'route', protocol: 'openai-chat-completions', path: '/v1/chat/completions' });
    expect(detectRoute('POST', '/')).toEqual({ kind: 'not-found' });
  });

  it('rejects a Messages path with a Responses-shaped body, in the Messages error format', () => {
    const result = detectAndValidate('POST', '/v1/messages', JSON.stringify({ input: 'hi', max_tokens: 5 }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.protocol).toBe('anthropic-messages');
      expect(result.type).toBe('invalid_request_error');
      expect(result.message).toContain('protocol conflict');
    }
  });

  it('Responses-exclusive markers win over Messages markers on the Messages path', () => {
    const result = detectAndValidate('POST', '/v1/messages', JSON.stringify({ messages: [{ role: 'user', content: 'x' }], previous_response_id: 'resp_1', max_tokens: 5 }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('protocol conflict');
  });

  it('rejects a Responses path with a Messages-only body, in the Responses error format', () => {
    const result = detectAndValidate('POST', '/v1/responses', JSON.stringify({ messages: [{ role: 'user', content: 'x' }], system: 's', max_tokens: 5 }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.protocol).toBe('openai-responses');
      expect(result.message).toContain('protocol conflict');
    }
  });

  it('Responses markers take precedence when a Responses body also carries messages', () => {
    const result = detectAndValidate('POST', '/v1/responses', JSON.stringify({ input: 'hi', messages: [{ role: 'user', content: 'x' }] }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.protocol).toBe('openai-responses');
  });

  it('non-POST methods on known paths are 405 with Allow: POST', async () => {
    const detected = detectRoute('GET', '/v1/messages');
    expect(detected).toEqual({ kind: 'method-not-allowed', protocol: 'anthropic-messages', allow: 'POST' });
    const f = await fixture();
    try {
      const messages = await fetch(`${f.gateway.url}/v1/messages`, { method: 'GET' });
      expect(messages.status).toBe(405);
      expect(messages.headers.get('allow')).toBe('POST');
      const body = (await messages.json()) as { type?: string; error?: { type?: string } };
      expect(body.type).toBe('error');
      expect(body.error?.type).toBe('invalid_request_error');
      const responses = await fetch(`${f.gateway.url}/v1/responses`, { method: 'GET' });
      expect(responses.status).toBe(405);
      expect(responses.headers.get('allow')).toBe('POST');
    } finally {
      await teardown(f);
    }
  });

  it('unknown paths are 404 and never reach an upstream', async () => {
    const f = await fixture();
    try {
      const result = await postJson(`${f.gateway.url}/v1/unknown`, { input: 'hi' });
      expect(result.status).toBe(404);
      expect(f.upstream.requests).toHaveLength(0);
    } finally {
      await teardown(f);
    }
  });
});

describe('P04 invalid requests and unknown models use the entry protocol error envelope', () => {
  it('invalid JSON on /v1/messages is an Anthropic error envelope', async () => {
    const f = await fixture();
    try {
      const result = await postJson(`${f.gateway.url}/v1/messages`, '{not json');
      expect(result.status).toBe(400);
      expect(result.json['type']).toBe('error');
      const error = result.json['error'] as Record<string, unknown>;
      expect(error['type']).toBe('invalid_request_error');
      expect(String(error['message'])).toContain('not valid JSON');
    } finally {
      await teardown(f);
    }
  });

  it('invalid JSON on /v1/responses is a Responses error envelope', async () => {
    const f = await fixture();
    try {
      const result = await postJson(`${f.gateway.url}/v1/responses`, '{not json');
      expect(result.status).toBe(400);
      expect(result.json['type']).toBeUndefined();
      const error = result.json['error'] as Record<string, unknown>;
      expect(error['type']).toBe('invalid_request_error');
      expect('param' in error).toBe(true);
    } finally {
      await teardown(f);
    }
  });

  it('rejects malformed Messages fields with 400 in the Messages envelope', async () => {
    const f = await fixture();
    try {
      const cases: Array<[string, Record<string, unknown>]> = [
        ['missing messages', { model: 'claude-sonnet', max_tokens: 5 }],
        ['empty messages', { model: 'claude-sonnet', max_tokens: 5, messages: [] }],
        ['missing max_tokens', { model: 'claude-sonnet', messages: [{ role: 'user', content: 'x' }] }],
        ['bad role', { model: 'claude-sonnet', max_tokens: 5, messages: [{ role: 'system', content: 'x' }] }],
        ['bad content', { model: 'claude-sonnet', max_tokens: 5, messages: [{ role: 'user', content: 42 }] }],
        ['bad stream', { model: 'claude-sonnet', max_tokens: 5, stream: 'yes', messages: [{ role: 'user', content: 'x' }] }],
        ['bad model', { model: 7, max_tokens: 5, messages: [{ role: 'user', content: 'x' }] }],
      ];
      for (const [label, body] of cases) {
        const result = await postJson(`${f.gateway.url}/v1/messages`, body);
        expect(result.status, label).toBe(400);
        expect(result.json['type'], label).toBe('error');
        const error = result.json['error'] as Record<string, unknown>;
        expect(error['type'], label).toBe('invalid_request_error');
      }
      expect(f.upstream.requests).toHaveLength(0);
    } finally {
      await teardown(f);
    }
  });

  it('rejects a Responses body without input in the Responses envelope', async () => {
    const f = await fixture();
    try {
      const result = await postJson(`${f.gateway.url}/v1/responses`, { model: 'claude-sonnet' });
      expect(result.status).toBe(400);
      const error = result.json['error'] as Record<string, unknown>;
      expect(error['type']).toBe('invalid_request_error');
      expect(String(error['message'])).toContain('input');
    } finally {
      await teardown(f);
    }
  });

  it('unknown model is 404 in each entry protocol, without calling upstream', async () => {
    const f = await fixture();
    try {
      const messages = await postJson(`${f.gateway.url}/v1/messages`, validMessagesBody({ model: 'no-such-model' }));
      expect(messages.status).toBe(404);
      expect(messages.json['type']).toBe('error');
      expect((messages.json['error'] as Record<string, unknown>)['type']).toBe('not_found_error');

      const responses = await postJson(`${f.gateway.url}/v1/responses`, validResponsesBody({ model: 'no-such-model' }));
      expect(responses.status).toBe(404);
      const error = responses.json['error'] as Record<string, unknown>;
      expect(error['code']).toBe('not_found_error');
      expect(f.upstream.requests).toHaveLength(0);
    } finally {
      await teardown(f);
    }
  });

  it('upstream unavailable becomes 502 in the entry protocol envelope', async () => {
    const dead = await startUpstream((_req, res) => {
      res.end('');
    });
    const deadUrl = dead.url;
    await dead.close();
    const gateway = await createGateway({
      port: 0,
      defaultModel: 'claude-sonnet',
      routes: [{ model: 'claude-sonnet', upstreamUrl: deadUrl, protocol: 'openai-responses', upstreamModel: 'u' }],
    });
    try {
      const messages = await postJson(`${gateway.url}/v1/messages`, validMessagesBody());
      expect(messages.status).toBe(502);
      expect(messages.json['type']).toBe('error');
      const responses = await postJson(`${gateway.url}/v1/responses`, validResponsesBody());
      expect(responses.status).toBe(502);
      expect((responses.json['error'] as Record<string, unknown>)['type']).toBe('server_error');
    } finally {
      await gateway.close();
    }
  });
});
