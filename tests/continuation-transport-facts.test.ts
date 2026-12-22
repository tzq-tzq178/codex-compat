/**
 * The continuation legs' execution facts (work order: 0.1.7 R1 + O-A).
 *
 * Two defects, one root: a fact scenario d had already measured never reached
 * the row that reported it.
 *
 * R1 — `AssertionCollector.resolve()` copied the status and the failure kind out
 * of an override but dropped the byte pair, so the three-request legs reported
 * "the continuation request failed" with no `responseBodyBytes` and no
 * `responseBodyIncomplete` at all: a read that died after 64 bytes and a request
 * that never got a body read identical in the JSON, and the fact lived only in
 * the evidence text. The single-hop stub the earlier round used never walked
 * this path — it throws out of the scenario and the runner builds that row by
 * hand — which is why the drop went unnoticed.
 *
 * O-A — the two `tagHttpStatus`/`tagResponseBody` calls sat *before*
 * `statusGate(...)`, so they could only tag rows that already existed when the
 * headers arrived. `D-HTTP-STATUS` itself, and every assertion written below it
 * for that leg, were created afterwards and carried nothing.
 *
 * Both are asserted through the rendered JSON, because that is the channel the
 * defect was found in: a row object with the fields is not the claim — the
 * document has to contain them.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { main } from '../src/cli.js';
import { renderJson } from '../src/report/index.js';
import { AssertionCollector } from '../src/validators/assert.js';
import { responseEnvelope, sse } from './support/stub-gateway.js';
import type { AssertionResult, ReportEnvelope } from '../src/types.js';

const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-cont-facts-'));
process.env.CC_CONT_FACTS_KEY = 'sentinel-not-a-real-key';

/* ------------------------------------------------------------------ */
/* SSE bodies — the same shapes the scenario-gate tests drive           */
/* ------------------------------------------------------------------ */

/** First leg of scenario d: a tool call whose ids this test controls. */
function firstLeg(responseId: string, callId: string): string {
  const itemId = 'fc_cont_1';
  const args = '{"city":"Beijing"}';
  const call: Record<string, unknown> = { id: itemId, type: 'function_call', status: 'completed', arguments: args, name: 'get_weather', call_id: callId };
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope(responseId, 'in_progress', []) }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: itemId, type: 'function_call', status: 'in_progress', arguments: '' },
    }),
    sse('response.function_call_arguments.delta', {
      type: 'response.function_call_arguments.delta',
      sequence_number: 2,
      item_id: itemId,
      output_index: 0,
      delta: args,
    }),
    sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item: call }),
    sse('response.completed', { type: 'response.completed', sequence_number: 4, response: responseEnvelope(responseId, 'completed', [call]) }),
  ].join('');
}

/** A working continuation answer. */
function answerStream(responseId: string, text: string): string {
  const itemId = 'msg_cont_1';
  const message = { id: itemId, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope(responseId, 'in_progress', []) }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    }),
    sse('response.output_text.delta', {
      type: 'response.output_text.delta',
      sequence_number: 2,
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      delta: text,
    }),
    sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item: message }),
    sse('response.completed', {
      type: 'response.completed',
      sequence_number: 4,
      response: { ...responseEnvelope(responseId, 'completed', [message]), output_text: text, usage: { input_tokens: 41, output_tokens: 12, total_tokens: 53 } },
    }),
  ].join('');
}

/** A non-streaming replay answer: a JSON Response body. */
function replayReply(responseId: string, text: string): string {
  const message = { id: 'msg_cont_json', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
  return JSON.stringify({
    ...responseEnvelope(responseId, 'completed', [message]),
    output_text: text,
    usage: { input_tokens: 41, output_tokens: 12, total_tokens: 53 },
  });
}

/* ------------------------------------------------------------------ */
/* A server that answers request by request, socket and all             */
/* ------------------------------------------------------------------ */

type Answer =
  | { kind: 'stream'; status: number; body: string }
  | { kind: 'reply'; status: number; body: string }
  | { kind: 'redirect'; status: number; body: string }
  | { kind: 'cut'; status: number; declared: number; bytes: string };

/** The body a followed redirect ends on: complete, and not a stream. */
const FINAL_BODY = '{"ok":true,"note":"drained in full"}';

const servers: Server[] = [];

async function startLegs(answers: Answer[]): Promise<{ url: string; seen: number[] }> {
  let index = 0;
  const seen: number[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    request.resume();
    /*
     * A redirect the runner follows lands here as a second HTTP exchange, but it
     * is part of the leg it redirects — so it is answered by URL rather than by
     * index, and the leg count stays the number of legs.
     */
    if (request.url !== '/v1/responses') {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(FINAL_BODY)) });
      response.end(FINAL_BODY);
      return;
    }
    const answer = answers[index];
    index += 1;
    seen.push(index);
    if (answer === undefined) {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end('{"error":{"message":"this stub has no answer for that request"}}');
      return;
    }
    if (answer.kind === 'cut') {
      /*
       * Declares more than it delivers, then vanishes mid-body: the reading the
       * whole work order is about. It carries a `location`, because a cut leg in
       * scenario d is a redirect the runner is following: without one the runner
       * refuses the leg before reading anything, and the rows would report the
       * 0 bytes of "nobody looked" instead of the 64 that actually arrived.
       */
      response.writeHead(answer.status, {
        location: '/final',
        'content-type': 'text/event-stream',
        'content-length': String(answer.declared),
      });
      response.write(answer.bytes);
      setTimeout(() => response.destroy(), 20);
      return;
    }
    if (answer.kind === 'reply') {
      response.writeHead(answer.status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(answer.body)) });
      response.end(answer.body);
      return;
    }
    if (answer.kind === 'redirect') {
      response.writeHead(answer.status, { location: '/final', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(answer.body)) });
      response.end(answer.body);
      return;
    }
    response.writeHead(answer.status, { 'content-type': 'text/event-stream' });
    response.end(answer.body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('stub reported no port');
  return { url: `http://127.0.0.1:${address.port}/v1/responses`, seen };
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (!server) continue;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/* ------------------------------------------------------------------ */
/* Reading the report the run wrote                                     */
/* ------------------------------------------------------------------ */

function reportIn(dir: string): ReportEnvelope {
  const candidate = readdirSync(dir)
    .map((name) => join(dir, name))
    .find((path) => path.endsWith('.json'));
  if (candidate === undefined) throw new Error(`no JSON report was written in ${dir}`);
  return JSON.parse(readFileSync(candidate, 'utf8')) as ReportEnvelope;
}

async function runD(url: string, dir: string): Promise<{ code: number; envelope: ReportEnvelope }> {
  const base = url.slice(0, url.indexOf('/v1/'));
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  process.exitCode = undefined;
  let code = -1;
  try {
    code = await main([
      'check',
      '--base-url',
      `${base}/v1`,
      '--model',
      'zen',
      '--allow-private',
      '--api-key-env',
      'CC_CONT_FACTS_KEY',
      '--only',
      'd',
      '--format',
      'json',
      '--out',
      dir,
      '--quiet',
    ]);
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
  return { code, envelope: reportIn(dir) };
}

/** Every row a report wrote for one assertion id, in report order. */
function rowsOf(envelope: ReportEnvelope, id: string): AssertionResult[] {
  return envelope.assertions.filter((assertion) => assertion.id === id);
}

/**
 * The row one leg contributed.
 *
 * The status gate names the leg in `actual` and puts the capture's details in
 * the evidence, so both are searched: which field carries the label is the
 * scenario's business, not this test's.
 */
function legRow(envelope: ReportEnvelope, id: string, leg: string): AssertionResult {
  const row = rowsOf(envelope, id).find((assertion) => assertion.actual.includes(leg) || assertion.evidence.includes(leg));
  if (row === undefined) throw new Error(`no ${id} row for ${leg} in this report`);
  return row;
}

/** The JSON block for one assertion id, up to the next row. */
function blockOf(json: string, id: string): string {
  const start = json.indexOf(`"id": "${id}"`);
  if (start === -1) throw new Error(`no JSON block for ${id}`);
  const next = json.indexOf('"id":', start + id.length);
  return next === -1 ? json.slice(start) : json.slice(start, next);
}

/** Every JSON block an assertion id appears in (one per leg row). */
function blocksOf(json: string, id: string): string[] {
  const blocks: string[] = [];
  const marker = `"id": "${id}"`;
  let at = 0;
  for (;;) {
    const start = json.indexOf(marker, at);
    if (start === -1) break;
    const next = json.indexOf('"id":', start + marker.length);
    blocks.push(next === -1 ? json.slice(start) : json.slice(start, next));
    at = next === -1 ? json.length : next;
  }
  if (blocks.length === 0) throw new Error(`no JSON block for ${id}`);
  return blocks;
}

/* ------------------------------------------------------------------ */
/* R1 — the collector keeps every fact an override carries              */
/* ------------------------------------------------------------------ */

describe('R1: an override field the collector accepts reaches the row', () => {
  it('copies the byte count and the incomplete flag together', () => {
    const collector = new AssertionCollector('d');
    collector.fail('D-STATEFUL-CONTINUE', 'the continuation request failed: terminated', 'terminated', {
      httpStatus: 302,
      responseBodyBytes: 64,
      responseBodyIncomplete: true,
    });

    const row = collector.all[0];
    expect(row?.httpStatus).toBe(302);
    // The pair as a whole: a byte count without its flag says nothing about
    // whether the read finished.
    expect(row?.responseBodyBytes).toBe(64);
    expect(row?.responseBodyIncomplete).toBe(true);
  });

  it('keeps an explicit false instead of dropping it', () => {
    const collector = new AssertionCollector('d');
    collector.fail('D-STATEFUL-CONTINUE', 'a complete body that failed on its contents', 'evidence', {
      responseBodyBytes: 0,
      responseBodyIncomplete: false,
    });

    const row = collector.all[0] as AssertionResult;
    expect(row.responseBodyBytes).toBe(0);
    // Present and false, not absent: "read, and it was complete" has to be
    // readable as such.
    expect(Object.prototype.hasOwnProperty.call(row, 'responseBodyIncomplete')).toBe(true);
    expect(row.responseBodyIncomplete).toBe(false);
  });

  it('answers neither question for a row with no override', () => {
    const collector = new AssertionCollector('d');
    collector.pass('D-STATEFUL-CONTINUE', 'HTTP 200 and a second answer of 12 chars');

    const row = collector.all[0] as AssertionResult;
    expect(row.responseBodyBytes).toBeUndefined();
    expect(row.responseBodyIncomplete).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* R1 + O-A — the three-request legs                                    */
/* ------------------------------------------------------------------ */

describe('R1 + O-A: a continuation leg that died mid-body reports it', () => {
  it('keeps the status, the bytes and the flag on the streaming replay leg', async () => {
    const gateway = await startLegs([
      { kind: 'stream', status: 200, body: firstLeg('resp_cont_1', 'call_cont_1') },
      { kind: 'cut', status: 302, declared: 500, bytes: 'y'.repeat(64) },
      { kind: 'reply', status: 200, body: replayReply('resp_cont_2', 'Beijing is 7 degrees.') },
    ]);

    const { code, envelope } = await runD(gateway.url, join(workDir, 'r1-stateful'));
    // The exit status is part of what this fix must not move: a restricted run
    // with a warning still exits 2, exactly as it did before the fields were
    // carried. The verdict itself is asserted below through the row statuses.
    expect(code).toBe(2);
    expect(gateway.seen.length).toBe(3);

    const row = rowsOf(envelope, 'D-STATELESS-CONTINUE').find((assertion) => assertion.status === 'fail') as AssertionResult;
    expect(row.status).toBe('fail');
    expect(row.httpStatus).toBe(302);
    expect(row.responseBodyBytes).toBe(64);
    expect(row.responseBodyIncomplete).toBe(true);

    // The channel the defect was found in: the row object is not the claim.
    const json = blocksOf(renderJson(envelope), 'D-STATELESS-CONTINUE').find((block) => block.includes('"status": "fail"')) ?? '';
    expect(json).toContain('"httpStatus": 302');
    expect(json).toContain('"responseBodyBytes": 64');
    expect(json).toContain('"responseBodyIncomplete": true');
  });

  it('keeps them on the non-streaming replay leg that died in its own catch', async () => {
    const gateway = await startLegs([
      { kind: 'stream', status: 200, body: firstLeg('resp_cont_1', 'call_cont_1') },
      { kind: 'stream', status: 200, body: answerStream('resp_cont_2', 'Beijing is 7 degrees.') },
      { kind: 'cut', status: 302, declared: 500, bytes: 'y'.repeat(64) },
    ]);

    const { envelope } = await runD(gateway.url, join(workDir, 'r1-stateless'));
    expect(gateway.seen.length).toBe(3);

    const row = rowsOf(envelope, 'D-STATELESS-CONTINUE').find((assertion) => assertion.status === 'fail') as AssertionResult;
    expect(row.status).toBe('fail');
    expect(row.httpStatus).toBe(302);
    expect(row.responseBodyBytes).toBe(64);
    expect(row.responseBodyIncomplete).toBe(true);

    const json = blocksOf(renderJson(envelope), 'D-STATELESS-CONTINUE').find((block) => block.includes('"status": "fail"')) ?? '';
    expect(json).toContain('"httpStatus": 302');
    expect(json).toContain('"responseBodyBytes": 64');
    expect(json).toContain('"responseBodyIncomplete": true');
  });

  it('carries the capture on the status row of the leg that produced it', async () => {
    // A redirect the runner follows and finishes: the leg passes, and the status
    // row for it is written by the gate — after the point the old tagging ran.
    const gateway = await startLegs([
      { kind: 'redirect', status: 302, body: 'drained in full' },
      { kind: 'stream', status: 200, body: answerStream('resp_cont_2', 'Beijing is 7 degrees.') },
      { kind: 'stream', status: 200, body: answerStream('resp_cont_3', 'Beijing is 7 degrees.') },
    ]);

    const { envelope } = await runD(gateway.url, join(workDir, 'oa-redirect'));

    const statusRow = legRow(envelope, 'D-HTTP-STATUS', 'scenario-d/first-leg');
    expect(statusRow.status).toBe('pass');
    expect(statusRow.httpStatus).toBe(200);
    expect(statusRow.responseBodyBytes).toBe(Buffer.byteLength(FINAL_BODY));
    // Complete, and said so: an incomplete mark here would be a lie about a body
    // that arrived in full, and the redirect was drained rather than cut.
    expect(statusRow.responseBodyIncomplete).toBe(false);

    const json = blockOf(renderJson(envelope), 'D-HTTP-STATUS');
    expect(json).toContain('"httpStatus": 200');
    expect(json).toContain(`"responseBodyBytes": ${Buffer.byteLength(FINAL_BODY)}`);
    expect(json).toContain('"responseBodyIncomplete": false');
    expect(json).not.toContain('"responseBodyIncomplete": true');
  });

  it('marks a status row even when another leg of the run was cut', async () => {
    const first = firstLeg('resp_cont_1', 'call_cont_1');
    const gateway = await startLegs([
      { kind: 'stream', status: 200, body: first },
      { kind: 'cut', status: 302, declared: 500, bytes: 'y'.repeat(64) },
      { kind: 'stream', status: 200, body: answerStream('resp_cont_2', 'Beijing is 7 degrees.') },
    ]);

    const { envelope } = await runD(gateway.url, join(workDir, 'oa-cut'));

    // The leg that answered normally keeps its own facts, complete and false.
    const statusRow = legRow(envelope, 'D-HTTP-STATUS', 'scenario-d/first-leg');
    expect(statusRow.status).toBe('pass');
    expect(statusRow.httpStatus).toBe(200);
    expect(statusRow.responseBodyBytes).toBe(Buffer.byteLength(first));
    expect(statusRow.responseBodyIncomplete).toBe(false);
  });

  it('keeps the leg rows on the request the run actually spent', async () => {
    const gateway = await startLegs([
      { kind: 'stream', status: 200, body: firstLeg('resp_cont_1', 'call_cont_1') },
      { kind: 'cut', status: 302, declared: 500, bytes: 'y'.repeat(64) },
      { kind: 'reply', status: 200, body: replayReply('resp_cont_2', 'Beijing is 7 degrees.') },
    ]);

    const { envelope } = await runD(gateway.url, join(workDir, 'r1-requests'));

    // The facts are added to the rows, not to the run: the leg that was cut is
    // still one leg, and the third request still happened.
    expect(envelope.counters.requests).toBe(3);
    expect(rowsOf(envelope, 'D-STATELESS-CONTINUE').some((assertion) => assertion.status === 'fail')).toBe(true);
  });
});
