/**
 * A stub Responses gateway for the scenario tests.
 *
 * A scenario's behaviour can only be pinned against an endpoint the test
 * controls exchange by exchange: the bundled mock always answers well, so it
 * cannot express "this leg came back 500" or "this stream ended in
 * response.failed". What lives here is the plumbing only — a server that records
 * every request body it received, the SSE framing, and a context that drives one
 * scenario against it.
 *
 * The record is deliberate: several tests need to assert what was *sent* (ids,
 * previous_response_id, replayed items) as much as what came back.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';

import type { ScenarioId } from '../../src/constants.js';
import type { ScenarioContext } from '../../src/scenarios.js';
import { Runner } from '../../src/runner.js';
import { DEFAULT_LIMITS, RequestBudget } from '../../src/security/limits.js';
import { Redactor } from '../../src/security/redact.js';
import type { AssertionResult, ScenarioModeResult, ScenarioResult } from '../../src/types.js';

export interface StubAnswer {
  status: number;
  contentType: string;
  body: string;
}

export interface StubGateway {
  url: string;
  /** Every request body the gateway received, in order. */
  bodies: Record<string, unknown>[];
  close: () => Promise<void>;
}

/** One SSE frame: the event name and the JSON payload. */
export function sse(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A Responses envelope with the fields the validators read. */
export function responseEnvelope(id: string | null, status: string, output: unknown[]): Record<string, unknown> {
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

const openGateways: StubGateway[] = [];

/** Starts a gateway; the handler decides the answer per received body. */
export async function startGateway(handler: (body: Record<string, unknown>, index: number) => StubAnswer): Promise<StubGateway> {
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

/** Starts a gateway and registers it for {@link closeGateways}. */
export async function withGateway(handler: (body: Record<string, unknown>, index: number) => StubAnswer): Promise<StubGateway> {
  const gateway = await startGateway(handler);
  openGateways.push(gateway);
  return gateway;
}

/** Closes every gateway a test opened. Call this from afterEach. */
export async function closeGateways(): Promise<void> {
  while (openGateways.length > 0) {
    const gateway = openGateways.pop();
    if (gateway) await gateway.close();
  }
}

/** A context that drives exactly one scenario against the given endpoint. */
export function contextFor(scenario: ScenarioId, endpoint: string, model = 'gpt-5-codex'): ScenarioContext {
  const budget = new RequestBudget(DEFAULT_LIMITS.maxRequests);
  return {
    runner: new Runner(budget, DEFAULT_LIMITS, new Redactor()),
    redactor: new Redactor(),
    limits: DEFAULT_LIMITS,
    model,
    includeRawSnippets: false,
    endpoint,
    only: scenario,
    mock: false,
    requestsBefore: () => budget.used,
    captures: [],
  };
}

export function assertion(result: ScenarioResult, id: string): AssertionResult | undefined {
  return result.assertions.find((entry) => entry.id === id);
}

export function mode(result: ScenarioResult, id: string): ScenarioModeResult | undefined {
  return result.modes?.find((entry) => entry.id === id);
}

export function itemOf(body: Record<string, unknown>, type: string): Record<string, unknown> | undefined {
  const input = body['input'];
  if (!Array.isArray(input)) return undefined;
  return input.map((entry) => entry as Record<string, unknown>).find((entry) => entry['type'] === type);
}
