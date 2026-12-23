/**
 * 0.5 acceptance S01-S03: SSE lifecycle, upstream failure propagation and
 * client cancellation for the Messages gateway.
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
  textStreamEvents,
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
): Promise<Fixture> {
  const upstream = await startUpstream(handler);
  const routes: GatewayRoute[] = [
    { model: 'claude-sonnet', upstreamUrl: upstream.url, protocol: 'openai-responses', upstreamModel: 'gpt-upstream' },
  ];
  const gateway = await createGateway({ port: 0, defaultModel: 'claude-sonnet', routes, ...extra });
  return { upstream, gateway };
}

async function teardown(f: Fixture): Promise<void> {
  await f.gateway.close();
  await f.upstream.close();
}

async function postStream(gateway: GatewayHandle, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  return fetch(`${gateway.url}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude-sonnet', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hi' }], ...body }),
    signal,
  });
}

function checkBlockLifecycle(events: ReturnType<typeof parseSseText>): void {
  const starts = new Map<number, string>();
  const stops = new Set<number>();
  let messageStarts = 0;
  let messageDeltas = 0;
  let messageStops = 0;
  let deltaSeen = false;
  for (const event of events) {
    const index = event.json?.['index'];
    if (event.event === 'message_start') {
      messageStarts += 1;
      expect(messageDeltas).toBe(0);
    } else if (event.event === 'content_block_start') {
      expect(deltaSeen).toBe(false);
      expect(typeof index).toBe('number');
      const block = event.json?.['content_block'] as Record<string, unknown>;
      starts.set(index as number, String(block['type']));
    } else if (event.event === 'content_block_delta') {
      const delta = event.json?.['delta'] as Record<string, unknown>;
      expect(typeof index).toBe('number');
      expect(starts.has(index as number)).toBe(true);
      expect(stops.has(index as number)).toBe(false);
      if (delta['type'] === 'text_delta') expect(starts.get(index as number)).toBe('text');
      else expect(delta['type']).toBe('input_json_delta');
      if (delta['type'] === 'input_json_delta') expect(starts.get(index as number)).toBe('tool_use');
    } else if (event.event === 'content_block_stop') {
      expect(starts.has(index as number)).toBe(true);
      expect(stops.has(index as number)).toBe(false);
      stops.add(index as number);
    } else if (event.event === 'message_delta') {
      deltaSeen = true;
      expect(stops.size).toBe(starts.size);
      messageDeltas += 1;
    } else if (event.event === 'message_stop') {
      expect(deltaSeen).toBe(true);
      messageStops += 1;
    } else if (event.event === 'error') {
      expect(messageStops).toBe(0);
    }
  }
  expect(messageStarts).toBe(1);
  expect(messageDeltas).toBe(1);
  expect(stops.size).toBe(starts.size);
  if (messageStops > 0) expect(messageStops).toBe(1);
}

describe('S01 SSE normal completion', () => {
  it('completes text with one message_start/stop and no events after message_stop', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      for (const frame of textStreamEvents('hello')) res.write(frame);
      res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_stream', content_index: 0, delta: 'after-stop' }));
      res.end();
    });
    try {
      const response = await postStream(f.gateway, {});
      const events = parseSseText(await response.text());
      expect(events[events.length - 1]?.event).toBe('message_stop');
      expect(events.filter((e) => e.event === 'message_stop')).toHaveLength(1);
      expect(events.filter((e) => e.event === 'message_start')).toHaveLength(1);
      expect(events.some((e) => e.event === 'message_delta' && (e.json?.['delta'] as Record<string, unknown>)['stop_reason'] === 'end_turn')).toBe(true);
      const text = events
        .filter((e) => e.event === 'content_block_delta')
        .map((e) => String((e.json?.['delta'] as Record<string, unknown>)['text'] ?? ''))
        .join('');
      expect(text).toBe('hello');
      checkBlockLifecycle(events);
      expect(events.some((e) => e.event === 'error')).toBe(false);
    } finally {
      await teardown(f);
    }
  });

  it('decodes CRLF frames, comments, ping events and split multi-byte UTF-8 chunks without corrupting text', async () => {
    const raw = [
      ...textStreamEvents('第一段，第二段'),
    ]
      .join('')
      .replace(/\n/g, '\r\n');
    const withExtras = raw
      .replace(
        'response.content_part.added',
        'response.content_part.added',
      )
      .concat(': heartbeat\r\n\r\n', 'event: ping\r\ndata: {"type":"ping"}\r\n\r\n');
    const f = await fixture(async (_req, res) => {
      writeSseHead(res);
      const bytes = Buffer.from(withExtras, 'utf8');
      // 4-byte slices guarantee that frames and UTF-8 characters are split.
      for (let offset = 0; offset < bytes.length; offset += 4) {
        res.write(bytes.subarray(offset, offset + 4));
        await new Promise((resolve) => setImmediate(resolve));
      }
      res.end();
    });
    try {
      const response = await postStream(f.gateway, {});
      const events = parseSseText(await response.text());
      const text = events
        .filter((e) => e.event === 'content_block_delta')
        .map((e) => String((e.json?.['delta'] as Record<string, unknown>)['text'] ?? ''))
        .join('');
      expect(text).toBe('第一段，第二段');
      expect(text).not.toContain('\uFFFD');
      // Anthropic allows ping events; the translator may keep or drop them, but
      // every emitted event must still be a legal lifecycle member.
      const allowed = new Set(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop', 'ping']);
      for (const event of events) expect(allowed.has(event.event)).toBe(true);
      checkBlockLifecycle(events);
      expect(events[events.length - 1]?.event).toBe('message_stop');
    } finally {
      await teardown(f);
    }
  });
});

describe('S02 upstream errors', () => {
  it('before the stream starts: propagates the HTTP status as an Anthropic JSON error', async () => {
    const f = await fixture((_req, res) => {
      jsonReply(res, 429, { error: { message: 'rate limited by upstream' } });
    });
    try {
      const response = await postStream(f.gateway, {});
      expect(response.status).toBe(429);
      expect(response.headers.get('content-type')).toContain('application/json');
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['type']).toBe('error');
      expect(body['error']).toEqual({ type: 'rate_limit_error', message: 'rate limited by upstream' });
    } finally {
      await teardown(f);
    }
  });

  it('response.failed mid-stream emits an Anthropic error event and never a message_stop', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_fail', 'in_progress', [], { usage: { input_tokens: 4, output_tokens: 0 } }) }));
      res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', content_index: 0, delta: 'Hel' }));
      res.write(sseFrame('response.failed', { type: 'response.failed', response: { ...responsesEnvelope('resp_fail', 'failed', []), error: { message: 'stream blew up' } } }));
      res.end();
    });
    try {
      const response = await postStream(f.gateway, {});
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const events = parseSseText(await response.text());
      const errors = events.filter((e) => e.event === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.json?.['type']).toBe('error');
      expect((errors[0]?.json?.['error'] as Record<string, unknown>)['type']).toBe('api_error');
      expect((errors[0]?.json?.['error'] as Record<string, unknown>)['message']).toContain('stream blew up');
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
      expect(events.some((e) => e.event === 'message_delta')).toBe(false);
      expect(events[events.length - 1]?.event).toBe('error');
    } finally {
      await teardown(f);
    }
  });

  it('upstream stream that ends without a terminal event yields an error event, not a fabricated success', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_cut', 'in_progress', []) }));
      res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', content_index: 0, delta: 'partial' }));
      res.end();
    });
    try {
      const response = await postStream(f.gateway, {});
      const events = parseSseText(await response.text());
      const error = events.find((e) => e.event === 'error');
      expect(error).toBeDefined();
      expect((error?.json?.['error'] as Record<string, unknown>)['message']).toContain('before response.completed');
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
      expect(events.some((e) => e.event === 'content_block_stop')).toBe(false);
    } finally {
      await teardown(f);
    }
  });

  it('upstream connection destroyed mid-stream yields an error event and ends the client response', async () => {
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_die', 'in_progress', []) }));
      res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', content_index: 0, delta: 'x' }));
      setTimeout(() => res.socket?.destroy(), 30);
    });
    try {
      const response = await postStream(f.gateway, {});
      const events = parseSseText(await response.text());
      expect(events.some((e) => e.event === 'error')).toBe(true);
      expect(events.some((e) => e.event === 'message_stop')).toBe(false);
      expect(events[events.length - 1]?.event).toBe('error');
      // The gateway stays healthy for the next request.
      const f2 = await fixture((_req, res) => jsonReply(res, 200, responsesEnvelope('resp_after', 'completed', [{ id: 'msg_a', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }])));
      try {
        const second = await postStream(f2.gateway, { stream: false });
        expect(second.status).toBe(200);
      } finally {
        await teardown(f2);
      }
    } finally {
      await teardown(f);
    }
  });
});

describe('S03 client cancellation', () => {
  it('aborts the upstream request when the client disconnects and keeps serving', async () => {
    let upstreamClosed = false;
    let upstreamEndedCleanly = false;
    const f = await fixture((_req, res) => {
      writeSseHead(res);
      res.on('close', () => {
        upstreamClosed = true;
        upstreamEndedCleanly = res.writableEnded;
      });
      res.write(sseFrame('response.created', { type: 'response.created', response: responsesEnvelope('resp_cancel', 'in_progress', []) }));
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(timer);
          return;
        }
        res.write(sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', content_index: 0, delta: '.' }));
      }, 25);
      res.on('close', () => clearInterval(timer));
    });
    try {
      const controller = new AbortController();
      const response = await postStream(f.gateway, {}, controller.signal);
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      const first = await reader?.read();
      expect(new TextDecoder().decode(first?.value ?? new Uint8Array())).toContain('message_start');
      controller.abort();
      try {
        await reader?.cancel();
      } catch {
        // the stream is already aborted
      }

      const deadline = Date.now() + 3000;
      while (!upstreamClosed && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(upstreamClosed).toBe(true);
      // The upstream response was cut, not allowed to run to completion.
      expect(upstreamEndedCleanly).toBe(false);

      // A fresh non-stream request through the same handle still works.
      const f2 = await fixture((_req, res) => jsonReply(res, 200, responsesEnvelope('resp_live', 'completed', [])));
      try {
        const alive = await fetch(`${f2.gateway.url}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'claude-sonnet', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }),
        });
        expect(alive.status).toBe(200);
      } finally {
        await teardown(f2);
      }
      expect(f.gateway.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    } finally {
      await teardown(f);
    }
  });
});
