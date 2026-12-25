/**
 * CC-081-R3-C01 / F-081-08: a single SSE frame must not relay a credential in
 * any string literal of its JSON data — metadata fields or property names,
 * escaped with ordinary JSON rules — while legitimate content, ordering and
 * byte identity for frames without a credential stay intact.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway/server.js';
import { decodedJsonStrings } from '../src/security/json-strings.js';
import type { GatewayHandle, GatewayRoute } from '../src/gateway/types.js';
import { parseSseText, startUpstream, writeSseHead } from './support/gateway-stub.js';

const KEY = 'R3SyntheticGuardK91';
// Only the 4th character is escaped with an ordinary JSON unicode escape.
const MIXED = 'R3S\\u0079ntheticGuardK91';
const KEY_ENV = 'CC_C01_ROUTE_KEY';

interface Fixture {
  gateway: GatewayHandle;
  upstream: Awaited<ReturnType<typeof startUpstream>>;
  logs: string[];
}

afterEach(() => {
  delete process.env[KEY_ENV];
});

async function fixture(protocol: GatewayRoute['protocol'], rawSse: string): Promise<Fixture> {
  const logs: string[] = [];
  process.env[KEY_ENV] = KEY;
  const upstream = await startUpstream((_request, res) => {
    writeSseHead(res);
    res.end(rawSse);
  });
  const gateway = await createGateway({
    port: 0,
    defaultModel: 'm',
    routes: [{ model: 'm', upstreamModel: 'gpt-upstream', upstreamUrl: upstream.url, protocol, keyEnv: KEY_ENV }],
    log: (line) => logs.push(line),
  });
  return { gateway, upstream, logs };
}

async function teardown(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

type Entry = 'messages' | 'responses' | 'chat';

const PATHS: Record<Entry, string> = {
  messages: '/v1/messages',
  responses: '/v1/responses',
  chat: '/v1/chat/completions',
};

function bodyOf(entry: Entry): Record<string, unknown> {
  if (entry === 'messages') {
    return { model: 'm', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }], stream: true };
  }
  if (entry === 'responses') return { model: 'm', input: 'hi', stream: true };
  return { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true };
}

async function send(entry: Entry, f: Fixture): Promise<{ status: number; text: string }> {
  const res = await fetch(`${f.gateway.url}${PATHS[entry]}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(bodyOf(entry)),
  });
  const text = await res.text();
  await teardown(f);
  return { status: res.status, text };
}

function decodedIncludesKey(text: string): boolean {
  for (const frame of parseSseText(text)) {
    if (JSON.stringify(frame.json ?? frame.data).includes(KEY)) return true;
    if (JSON.stringify(decodedJsonStrings(frame.data)).includes(KEY)) return true;
  }
  return false;
}

describe('F-081-08: single-frame decoded string scan (native pass-through)', () => {
  it('blocks a mixed-escaped credential in item_id of a Responses delta carrying ordinary text', async () => {
    const raw = `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"${MIXED}","output_index":0,"content_index":0,"delta":"ordinary text"}\n\n`;
    const f = await fixture('openai-responses', raw);
    const { status, text } = await send('responses', f);
    expect(status).toBe(200);
    expect(decodedIncludesKey(text)).toBe(false);
    expect(text).not.toContain(`"delta":"ordinary text"`);
    expect(/event: error|"type":"error"/.test(text)).toBe(true);
    expect(text).not.toContain('response.completed');
    expect(f.logs.some((line) => line.includes('stream=error'))).toBe(true);
  });

  it('blocks a credential in a JSON property name of a terminal frame', async () => {
    const raw = `event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[],"metadata":{"${MIXED}":"v"}}}\n\n`;
    const f = await fixture('openai-responses', raw);
    const { status, text } = await send('responses', f);
    expect(status).toBe(200);
    expect(decodedIncludesKey(text)).toBe(false);
    expect(/event: error|"type":"error"/.test(text)).toBe(true);
    expect(text).not.toContain('response.completed');
    expect(f.logs.some((line) => line.includes('stream=error'))).toBe(true);
  });

  it('blocks a credential in a nested metadata key/value beside ordinary content', async () => {
    const raw = `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"m1","delta":"ordinary text","logprobs":[{"token":"${MIXED}","logprob":-0.01}],"metadata":{"nested":[{"k":"${MIXED}"}]}}\n\n`;
    const f = await fixture('openai-responses', raw);
    const { text } = await send('responses', f);
    expect(decodedIncludesKey(text)).toBe(false);
    expect(/event: error|"type":"error"/.test(text)).toBe(true);
  });

  it('inspects the first of two duplicate JSON keys, not only the last one', async () => {
    const raw = `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"${MIXED}","item_id":"m2","delta":"ordinary text"}\n\n`;
    const f = await fixture('openai-responses', raw);
    const { text } = await send('responses', f);
    expect(decodedIncludesKey(text)).toBe(false);
    expect(/event: error|"type":"error"/.test(text)).toBe(true);
  });

  it('scans a pretty-printed frame whose data is split over two SSE data lines', async () => {
    const raw = `event: response.output_text.delta\ndata: {"type":"response.output_text.delta",\ndata: "item_id":"${MIXED}","delta":"ordinary text"}\n\n`;
    const f = await fixture('openai-responses', raw);
    const { text } = await send('responses', f);
    expect(decodedIncludesKey(text)).toBe(false);
    expect(/event: error|"type":"error"/.test(text)).toBe(true);
  });

  it('scans with CRLF frame separators', async () => {
    const raw = `event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","item_id":"${MIXED}","delta":"ordinary text"}\r\n\r\n`;
    const f = await fixture('openai-responses', raw);
    const { text } = await send('responses', f);
    expect(decodedIncludesKey(text)).toBe(false);
    expect(/event: error|"type":"error"/.test(text)).toBe(true);
  });

  it('blocks a credential in citations of a Messages content_block_start that also has non-empty text', async () => {
    const raw = `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"hello","citations":[{"type":"char_location","cited_text":"${MIXED}","document_index":0}]}}\n\n`;
    const f = await fixture('anthropic-messages', raw);
    const { text } = await send('messages', f);
    expect(decodedIncludesKey(text)).toBe(false);
    expect(/event: error|"type":"error"/.test(text)).toBe(true);
    expect(text).not.toContain('message_stop');
  });

  it('blocks a credential in a Chat tool id beside ordinary content', async () => {
    const raw = `data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ordinary","tool_calls":[{"index":0,"id":"${MIXED}","type":"function","function":{"name":"f","arguments":""}}]},"finish_reason":null}]}\n\ndata: [DONE]\n\n`;
    const f = await fixture('openai-chat-completions', raw);
    const { text } = await send('chat', f);
    expect(decodedIncludesKey(text)).toBe(false);
    // The native Chat path re-serializes through its validator, so the
    // credential is scrubbed before it reaches the client wire.
    expect(text).toContain('[REDACTED]');
    expect(text).toContain('"error"');
    expect(text).not.toContain('"finish_reason":"stop"');
  });
});

describe('F-081-08: ordinary frames without a credential keep their exact bytes', () => {
  it('passes a native Responses stream through unchanged', async () => {
    const raw = [
      `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"m1","output_index":0,"content_index":0,"delta":"ordinary text"}\n\n`,
      `event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[{"type":"message","id":"m1","status":"completed","role":"assistant","content":[{"type":"output_text","text":"ordinary text"}]}]}}\n\n`,
    ].join('');
    const f = await fixture('openai-responses', raw);
    const { status, text } = await send('responses', f);
    expect(status).toBe(200);
    expect(text).toBe(raw);
  });

  it('passes a native Messages stream through unchanged', async () => {
    const raw = [
      `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ordinary text"}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n`,
      `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
    ].join('');
    const f = await fixture('anthropic-messages', raw);
    const { status, text } = await send('messages', f);
    expect(status).toBe(200);
    expect(text).toBe(raw);
  });
});

describe('decodedJsonStrings: ordinary JSON string decoding for a whole frame', () => {
  it('returns keys, values, duplicates and decoded escapes', () => {
    const raw = `{"a":"b","${MIXED}":"${MIXED}","a":"c"}`;
    const strings = decodedJsonStrings(raw);
    expect(strings).toContain('a');
    expect(strings).toContain('b');
    expect(strings).toContain('c');
    expect(strings).toContain(KEY);
    expect(strings.filter((s) => s === KEY).length).toBe(2);
  });

  it('keeps an unterminated literal inspectable and ignores text without strings', () => {
    expect(decodedJsonStrings(`{"x":"${MIXED}`)).toContain(MIXED);
    expect(decodedJsonStrings('plain text')).toEqual([]);
  });
});

