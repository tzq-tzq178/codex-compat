/**
 * Scenario d's continuation legs must carry the ids the first leg really
 * produced (0.1.3, D01).
 *
 * The defect this pins: both continuation legs sent the fixture's placeholder
 * ids to the endpoint under test. A strict gateway then answered 400 to
 * `previous_response_id: "resp_fixture_0001"` — a response that never existed —
 * and the report read that as "this gateway does not support stateful
 * continuation"; a lenient gateway answered 200 for a link that pointed nowhere
 * and the report read that as support. The evidence was about the fixture in
 * both directions, which is why nothing here is checked through the mock: the
 * mock replays the placeholder ids back, so it cannot tell the two apart. These
 * tests drive scenario d against a gateway that issues ids of its own.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { runScenario, type ScenarioContext } from '../src/scenarios.js';
import { Runner } from '../src/runner.js';
import { DEFAULT_LIMITS, RequestBudget } from '../src/security/limits.js';
import { Redactor } from '../src/security/redact.js';
import type { AssertionResult, FixtureScenario, ScenarioResult } from '../src/types.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE_PATH = join(REPO_ROOT, 'fixtures', 'scenario-d.json');

function scenarioDTraces(): FixtureScenario[] {
  const raw = readFileSync(FIXTURE_PATH, 'utf8');
  return (JSON.parse(raw) as { traces: FixtureScenario[] }).traces;
}

function sse(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function responseEnvelope(id: string | null, status: string, output: unknown[]): Record<string, unknown> {
  const base: Record<string, unknown> = {
    object: 'response',
    created_at: 1700000000,
    status,
    model: 'gpt-5-codex',
    output,
    parallel_tool_calls: true,
    tool_choice: 'auto',
    tools: [],
  };
  // A gateway that returns no id at all is one of the shapes under test.
  if (id !== null) base.id = id;
  return base;
}

/** First leg: a tool call whose ids the test controls. */
function firstLegStream(responseId: string | null, callId: string | null): string {
  const itemId = 'fc_real_1';
  const args = '{"city":"Beijing","unit":"celsius"}';
  const call: Record<string, unknown> = { id: itemId, type: 'function_call', status: 'completed', arguments: args, name: 'get_weather' };
  if (callId !== null) call.call_id = callId;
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
    sse('response.completed', {
      type: 'response.completed',
      sequence_number: 4,
      response: responseEnvelope(responseId, 'completed', [call]),
    }),
  ].join('');
}

/**
 * Continuation answer.
 *
 * `echo` is what the response claims it continued; `consumedCallId` is the
 * tool-output-consumption marker a fixture-shaped gateway reports, and both are
 * parameters because the failure cases are about them disagreeing with what was
 * sent.
 */
function continuationStream(echo: string | null, consumedCallId: string | null, responseId: string): string {
  const text = 'Beijing is 7 degrees and clear.';
  const itemId = 'msg_real_1';
  const message = {
    id: itemId,
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  const completed: Record<string, unknown> = {
    ...responseEnvelope(responseId, 'completed', [message]),
    output_text: text,
    usage: { input_tokens: 40, output_tokens: 16, total_tokens: 56 },
  };
  if (echo !== null) completed.previous_response_id = echo;
  if (consumedCallId !== null) completed.metadata = { fixture_consumed_call_ids: [consumedCallId] };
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
    sse('response.completed', { type: 'response.completed', sequence_number: 4, response: completed }),
  ].join('');
}

interface StubAnswer {
  status: number;
  contentType: string;
  body: string;
}

interface StubGateway {
  url: string;
  /** Every request body the gateway received, in order. */
  bodies: Record<string, unknown>[];
  close: () => Promise<void>;
}

async function startGateway(handler: (body: Record<string, unknown>, index: number) => StubAnswer): Promise<StubGateway> {
  const bodies: Record<string, unknown>[] = [];
  const server: Server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(parsed);
      const answer = handler(parsed, bodies.length - 1);
      response.writeHead(answer.status, { 'content-type': answer.contentType });
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('stub gateway reported no port');
  return {
    url: `http://127.0.0.1:${address.port}/v1/responses`,
    bodies,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function contextFor(endpoint: string): ScenarioContext {
  const budget = new RequestBudget(DEFAULT_LIMITS.maxRequests);
  return {
    runner: new Runner(budget, DEFAULT_LIMITS, new Redactor()),
    redactor: new Redactor(),
    limits: DEFAULT_LIMITS,
    model: 'gpt-5-codex',
    includeRawSnippets: false,
    endpoint,
    only: 'd',
    mock: false,
    requestsBefore: () => budget.used,
    captures: [],
  };
}

function assertion(result: ScenarioResult, id: string): AssertionResult | undefined {
  return result.assertions.find((entry) => entry.id === id);
}

function mode(result: ScenarioResult, id: string) {
  return result.modes?.find((entry) => entry.id === id);
}

function itemOf(body: Record<string, unknown>, type: string): Record<string, unknown> | undefined {
  const input = body['input'];
  if (!Array.isArray(input)) return undefined;
  return input.map((entry) => entry as Record<string, unknown>).find((entry) => entry['type'] === type);
}

const open: StubGateway[] = [];

afterEach(async () => {
  while (open.length > 0) {
    const gateway = open.pop();
    if (gateway) await gateway.close();
  }
});

async function withGateway(handler: (body: Record<string, unknown>, index: number) => StubAnswer): Promise<StubGateway> {
  const gateway = await startGateway(handler);
  open.push(gateway);
  return gateway;
}

describe('scenario d continuation ids (D01)', () => {
  it('sends the first leg\'s real ids instead of the fixture placeholders', async () => {
    const gateway = await withGateway((body, index) => {
      if (index === 0) return { status: 200, contentType: 'text/event-stream', body: firstLegStream('resp_real_123', 'call_real_456') };
      const previous = typeof body.previous_response_id === 'string' ? body.previous_response_id : null;
      return { status: 200, contentType: 'text/event-stream', body: continuationStream(previous, 'call_real_456', 'resp_real_2') };
    });

    const result = await runScenario('d', scenarioDTraces(), contextFor(gateway.url));

    expect(gateway.bodies).toHaveLength(3);
    const stateful = gateway.bodies[1];
    expect(stateful?.['previous_response_id']).toBe('resp_real_123');
    expect(itemOf(stateful ?? {}, 'function_call_output')?.['call_id']).toBe('call_real_456');

    const stateless = gateway.bodies[2];
    expect(itemOf(stateless ?? {}, 'function_call')?.['call_id']).toBe('call_real_456');
    expect(itemOf(stateless ?? {}, 'function_call')?.['id']).toBe('fc_real_1');
    expect(itemOf(stateless ?? {}, 'function_call_output')?.['call_id']).toBe('call_real_456');

    for (const body of gateway.bodies) {
      const sent = JSON.stringify(body);
      expect(sent).not.toContain('resp_fixture_0001');
      expect(sent).not.toContain('call_fixture_0001');
      expect(sent).not.toContain('fc_fixture_0001');
    }

    // The injection is a runtime rewrite: the fixture on disk keeps its template.
    expect(readFileSync(FIXTURE_PATH, 'utf8')).toContain('"previous_response_id": "resp_fixture_0001"');

    expect(assertion(result, 'D-STATEFUL-CONTINUE')?.status).toBe('pass');
    expect(assertion(result, 'D-STATEFUL-PREVIOUS-ID-ECHOED')?.status).toBe('pass');
    expect(assertion(result, 'D-STATELESS-CONTINUE')?.status).toBe('pass');
    expect(assertion(result, 'D-AT-LEAST-ONE-CONTINUATION')?.status).toBe('pass');
    expect(mode(result, 'd/streaming-stateful')?.status).toBe('pass');
    expect(mode(result, 'd/stateless')?.status).toBe('pass');
  });

  it('fails the echo check when the response continues a different response', async () => {
    const gateway = await withGateway((_body, index) => {
      if (index === 0) return { status: 200, contentType: 'text/event-stream', body: firstLegStream('resp_real_123', 'call_real_456') };
      // A gateway that answers with the wrong link is exactly the case "any id
      // is fine" used to wave through.
      return { status: 200, contentType: 'text/event-stream', body: continuationStream('resp_other_999', 'call_real_456', 'resp_real_2') };
    });

    const result = await runScenario('d', scenarioDTraces(), contextFor(gateway.url));

    const echo = assertion(result, 'D-STATEFUL-PREVIOUS-ID-ECHOED');
    expect(echo?.status).toBe('fail');
    expect(echo?.level).toBe('warning');
    expect(echo?.actual).toContain('resp_other_999');
    expect(echo?.actual).toContain('resp_real_123');
    // The wrong echo is a warning-level defect: it must be reported without the
    // scenario — or the endpoint — being declared dead.
    expect(result.status).toBe('pass');
    expect(assertion(result, 'D-AT-LEAST-ONE-CONTINUATION')?.status).toBe('pass');
  });

  it('leaves the stateful leg unverified when the first leg returns no response id', async () => {
    const gateway = await withGateway((_body, index) => {
      if (index === 0) return { status: 200, contentType: 'text/event-stream', body: firstLegStream(null, 'call_real_456') };
      return { status: 200, contentType: 'text/event-stream', body: continuationStream(null, 'call_real_456', 'resp_real_2') };
    });

    const result = await runScenario('d', scenarioDTraces(), contextFor(gateway.url));

    // The stateful leg is never sent: there is nothing to continue from, and
    // inventing an id would manufacture the evidence the scenario exists to collect.
    expect(gateway.bodies).toHaveLength(2);
    for (const id of ['D-STATEFUL-CONTINUE', 'D-STATEFUL-PREVIOUS-ID-ECHOED', 'D-STATEFUL-CONSUMES-TOOL-OUTPUT']) {
      const skipped = assertion(result, id);
      expect(skipped?.status).toBe('skip');
      expect(skipped?.skipKind).toBe('unverified');
    }
    expect(mode(result, 'd/streaming-stateful')?.status).toBe('skip');

    // The stateless leg only needs the call_id, so it still runs.
    expect(assertion(result, 'D-STATELESS-CONTINUE')?.status).toBe('pass');
    expect(assertion(result, 'D-AT-LEAST-ONE-CONTINUATION')?.status).toBe('pass');
    expect(JSON.stringify(gateway.bodies[1])).not.toContain('resp_fixture_0001');
  });

  it('marks both legs unverified when the first leg produces no call_id', async () => {
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: firstLegStream('resp_real_123', null) }));

    const result = await runScenario('d', scenarioDTraces(), contextFor(gateway.url));

    expect(gateway.bodies).toHaveLength(1);
    expect(assertion(result, 'D-STATELESS-INPUT-ECHO')?.status).toBe('fail');
    for (const id of ['D-STATEFUL-CONTINUE', 'D-STATELESS-CONTINUE', 'D-STATEFUL-CONSUMES-TOOL-OUTPUT', 'D-STATEFUL-PREVIOUS-ID-ECHOED']) {
      expect(assertion(result, id)?.skipKind).toBe('unverified');
    }
    expect(mode(result, 'd/streaming-stateful')?.status).toBe('skip');
    expect(mode(result, 'd/stateless')?.status).toBe('skip');
  });
});
