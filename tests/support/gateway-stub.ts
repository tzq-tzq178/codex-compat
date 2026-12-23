/**
 * Test plumbing for the 0.5 protocol gateway.
 *
 * A local upstream server the tests control exchange by exchange (status,
 * headers, raw body, delayed chunks, aborts), plus SSE parsing helpers that do
 * not depend on the production parser so a parser bug cannot hide a wire bug.
 */
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  bodyText: string;
  body: Record<string, unknown> | null;
}

export interface StubUpstream {
  url: string;
  origin: string;
  requests: StubRequest[];
  close: () => Promise<void>;
}

export type StubHandler = (request: StubRequest, res: ServerResponse) => void | Promise<void>;

export async function startUpstream(handler: StubHandler): Promise<StubUpstream> {
  const requests: StubRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(bodyText);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        // non-JSON bodies are recorded as text only
      }
      const record: StubRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        bodyText,
        body,
      };
      requests.push(record);
      void Promise.resolve(handler(record, res)).catch((err: unknown) => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export interface ParsedSse {
  event: string;
  data: string;
  json: Record<string, unknown> | null;
}

/** Independent SSE parser for assertions on what the gateway sent. */
export function parseSseText(text: string): ParsedSse[] {
  const out: ParsedSse[] = [];
  const normalized = text.replace(/\r\n/g, '\n');
  for (const block of normalized.split('\n\n')) {
    if (block.trim().length === 0) continue;
    let event = '';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice('event:'.length).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).trimStart());
    }
    if (dataLines.length === 0) continue;
    const data = dataLines.join('\n');
    let json: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) json = parsed as Record<string, unknown>;
    } catch {
      // leave json null
    }
    out.push({ event, data, json });
  }
  return out;
}

export function sseFrame(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function writeSseHead(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
}

export function responsesEnvelope(
  id: string,
  status: string,
  output: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    object: 'response',
    created_at: 1700000000,
    status,
    model: 'gpt-5-codex',
    output,
    usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17, input_tokens_details: { cached_tokens: 0 } },
    ...extra,
  };
}

export function textItem(text: string, id = 'msg_1'): Record<string, unknown> {
  return {
    id,
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
}

export function functionCallItem(
  name: string,
  callId: string,
  args: string,
  id = 'fc_1',
  status = 'completed',
): Record<string, unknown> {
  return { id, type: 'function_call', status, call_id: callId, name, arguments: args };
}

export function jsonReply(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(text);
}

/** Events a Responses stream emits for a plain text answer. */
export function textStreamEvents(
  text: string,
  options: { responseId?: string; model?: string; usage?: Record<string, unknown> } = {},
): string[] {
  const responseId = options.responseId ?? 'resp_stream_text';
  const messageId = 'msg_stream';
  const usage = options.usage ?? { input_tokens: 9, output_tokens: 3, total_tokens: 12 };
  return [
    sseFrame('response.created', { type: 'response.created', response: responsesEnvelope(responseId, 'in_progress', [], { usage: { input_tokens: usage['input_tokens'], output_tokens: 0 } }) }),
    sseFrame('response.in_progress', { type: 'response.in_progress', response: responsesEnvelope(responseId, 'in_progress', []) }),
    sseFrame('response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { id: messageId, type: 'message', status: 'in_progress', role: 'assistant', content: [] } }),
    sseFrame('response.content_part.added', { type: 'response.content_part.added', item_id: messageId, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }),
    sseFrame('response.output_text.delta', { type: 'response.output_text.delta', item_id: messageId, output_index: 0, content_index: 0, delta: text }),
    sseFrame('response.output_text.done', { type: 'response.output_text.done', item_id: messageId, output_index: 0, content_index: 0, text }),
    sseFrame('response.content_part.done', { type: 'response.content_part.done', item_id: messageId, output_index: 0, content_index: 0, part: { type: 'output_text', text, annotations: [] } }),
    sseFrame('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: textItem(text, messageId) }),
    sseFrame('response.completed', { type: 'response.completed', response: responsesEnvelope(responseId, 'completed', [textItem(text, messageId)], { usage }) }),
  ];
}

export interface StreamToolCall {
  name: string;
  callId: string;
  argsChunks: string[];
  itemId?: string;
}

/** Events a Responses stream emits for one or more function calls (no text). */
export function toolStreamEvents(calls: StreamToolCall[], responseId = 'resp_stream_tool'): string[] {
  const events: string[] = [
    sseFrame('response.created', { type: 'response.created', response: responsesEnvelope(responseId, 'in_progress', [], { usage: { input_tokens: 20, output_tokens: 0 } }) }),
  ];
  const output: unknown[] = [];
  calls.forEach((call, index) => {
    const itemId = call.itemId ?? `fc_${index + 1}`;
    const args = call.argsChunks.join('');
    events.push(
      sseFrame('response.output_item.added', {
        type: 'response.output_item.added',
        output_index: index,
        item: { id: itemId, type: 'function_call', status: 'in_progress', call_id: call.callId, name: call.name, arguments: '' },
      }),
    );
    for (const chunk of call.argsChunks) {
      events.push(
        sseFrame('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          item_id: itemId,
          output_index: index,
          delta: chunk,
        }),
      );
    }
    events.push(
      sseFrame('response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done',
        item_id: itemId,
        output_index: index,
        arguments: args,
      }),
      sseFrame('response.output_item.done', {
        type: 'response.output_item.done',
        output_index: index,
        item: functionCallItem(call.name, call.callId, args, itemId),
      }),
    );
    output.push(functionCallItem(call.name, call.callId, args, itemId));
  });
  events.push(
    sseFrame('response.completed', {
      type: 'response.completed',
      response: responsesEnvelope(responseId, 'completed', output, { usage: { input_tokens: 20, output_tokens: 7, total_tokens: 27 } }),
    }),
  );
  return events;
}

/** Parse numbers out of an Anthropic usage object for assertions. */
export function usageOf(event: ParsedSse | undefined): Record<string, unknown> {
  if (event === undefined || event.json === null) return {};
  const usage = event.json['usage'];
  if (usage !== null && typeof usage === 'object' && !Array.isArray(usage)) return usage as Record<string, unknown>;
  const message = event.json['message'];
  if (message !== null && typeof message === 'object' && !Array.isArray(message)) {
    const inner = (message as Record<string, unknown>)['usage'];
    if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) return inner as Record<string, unknown>;
  }
  return {};
}
