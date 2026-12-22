/**
 * The unified execution fact chain (work order: P0-1, P0-2, P1-3, P1-4).
 *
 * One rule is pinned here in every shape it can take: what the runner learned
 * about an exchange — that it was never sent, that it timed out, that a redirect
 * hop was refused, that the body could not be read — has to survive into the
 * verdict, without being re-derived from the wording of a row, and without being
 * folded into "no response".
 *
 * The socket-level cases drive the real `Runner` against a real server, because a
 * fact about a dead connection cannot be faked: the point of these tests is that
 * the status line and the failure kind both come out of the same exchange alive.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import type { ScenarioId } from '../src/constants.js';
import { Runner, RunnerError, type RunRequest } from '../src/runner.js';
import { BUDGET_STOP_PREFIX, modeStatus, runScenario, type ScenarioContext } from '../src/scenarios.js';
import { DEFAULT_LIMITS, RequestBudget, type Limits } from '../src/security/limits.js';
import { Redactor } from '../src/security/redact.js';
import type { AssertionResult, ExecutionFailureKind, FixtureScenario, Level, ScenarioResult, Status } from '../src/types.js';
import { CHECK_REGISTRY, transportFailureId } from '../src/validators/registry.js';
import type { CheckId } from '../src/validators/registry.js';
import { computeVerdict, httpFacts } from '../src/verdict.js';
import { closeGateways, responseEnvelope, sse, withGateway } from './support/stub-gateway.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ALL_SCENARIOS: ScenarioId[] = ['a', 'b', 'c', 'd', 'e'];

function tracesOf(file: string): FixtureScenario[] {
  const raw = readFileSync(join(REPO_ROOT, 'fixtures', file), 'utf8');
  return (JSON.parse(raw) as { traces: FixtureScenario[] }).traces;
}

/* ------------------------------------------------------------------ */
/* Verdict seeds — the same shapes tests/http-facts.test.ts builds      */
/* ------------------------------------------------------------------ */

type VerdictSeed = Parameters<typeof computeVerdict>[0];
const judge = (input: Omit<VerdictSeed, 'mock'>): ReturnType<typeof computeVerdict> =>
  computeVerdict({ ...input, mock: false } as VerdictSeed);

function assertion(id: string, status: Status, level: Level = 'critical', extra: Partial<AssertionResult> = {}): AssertionResult {
  return { id, level, status, scenario: 'a', name: id, expected: 'expected value', actual: 'observed value', evidence: '', ...extra };
}

const answered = (id: string): AssertionResult => assertion(id, 'pass', 'critical', { httpStatus: 200 });

/** Every registry id at the given level, as a passing row — the shape a complete run has. */
const graded = (level: Level): AssertionResult[] =>
  (Object.keys(CHECK_REGISTRY) as CheckId[]).filter((id) => CHECK_REGISTRY[id].level === level).map(answered);

function scenario(id: ScenarioId, status: ScenarioResult['status'], extra: Partial<ScenarioResult> = {}): ScenarioResult {
  return { id, title: `${id} scenario`, status, assertions: [], requests: 1, ...extra };
}

const allRunning = (): ScenarioResult[] => ALL_SCENARIOS.map((id) => scenario(id, 'pass'));

/* ------------------------------------------------------------------ */
/* Socket plumbing                                                     */
/* ------------------------------------------------------------------ */

const servers: Server[] = [];

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('test server reported no port');
  return `http://127.0.0.1:${address.port}/v1/responses`;
}

afterEach(async () => {
  await closeGateways();
  while (servers.length > 0) {
    const server = servers.pop();
    if (!server) continue;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function request(url: string): RunRequest {
  return {
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json', authorization: 'Bearer sk-live-0123456789abcdef' },
    body: { model: 'gpt-5-codex', input: 'hello', stream: false },
    label: 'fact-chain',
    stream: false,
    includeRawSnippets: false,
    snippetBytes: 256,
  };
}

const runnerFor = (overrides: Partial<Limits> = {}): Runner =>
  new Runner(new RequestBudget(8), { ...DEFAULT_LIMITS, ...overrides }, new Redactor());

const thrown = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error);

/** A context that drives one scenario with an explicit budget, as the CLI builds it. */
function contextWith(scenarioId: ScenarioId, endpoint: string, maxRequests: number): ScenarioContext {
  const budget = new RequestBudget(maxRequests);
  return {
    runner: new Runner(budget, DEFAULT_LIMITS, new Redactor()),
    redactor: new Redactor(),
    limits: DEFAULT_LIMITS,
    model: 'gpt-5-codex',
    includeRawSnippets: false,
    endpoint,
    only: scenarioId,
    mock: false,
    requestsBefore: () => budget.used,
    captures: [],
  };
}

/* ------------------------------------------------------------------ */

describe('P0: every runner failure kind travels as its own fact', () => {
  const KINDS: ExecutionFailureKind[] = ['budget', 'timeout', 'transport', 'too-large', 'redirect', 'unsupported'];

  it('names each kind instead of collapsing them into no-response', () => {
    const rows = KINDS.map((kind) => assertion('A-HTTP-STATUS', 'fail', 'critical', { failureKind: kind }));
    const facts = httpFacts(rows);
    expect(facts.map((fact) => fact.kind)).toEqual([
      'budget-stopped',
      'timeout',
      'transport',
      'too-large',
      'redirect',
      'unsupported',
    ]);
    expect(facts.some((fact) => fact.kind === 'no-response')).toBe(false);
  });

  it('keeps the status a hop had already received', () => {
    const facts = httpFacts([assertion('A-HTTP-STATUS', 'fail', 'critical', { failureKind: 'redirect', httpStatus: 302 })]);
    expect(facts).toEqual([{ kind: 'redirect', status: 302, id: 'A-HTTP-STATUS' }]);
  });

  it('reads no-response only from a row that carries neither a kind nor a status', () => {
    // The regression guard for P0-2.4: a row whose wording mentions 401 is not an
    // auth rejection, and a row nothing is known about is not a claim about the wire.
    const facts = httpFacts([
      assertion('A-HTTP-STATUS', 'fail', 'critical'),
      assertion('A-HTTP-STATUS', 'fail', 'critical', { actual: 'HTTP 401 refused by the prose of this row' }),
    ]);
    expect(facts.map((fact) => fact.kind)).toEqual(['no-response', 'no-response']);
  });
});

describe('P0: the headline names the kind that happened', () => {
  it('a timeout is not reported as "no HTTP response arrived"', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [assertion(transportFailureId('a'), 'fail', 'critical', { failureKind: 'timeout' })],
    });
    const text = verdict.reasons.join('\n');
    expect(text).toContain('did not produce a graded response');
    expect(text).toContain('timeout');
    expect(text).not.toContain('no HTTP response arrived');
  });

  it('a budget stop is a statement about the run, not about the endpoint', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [assertion(transportFailureId('a'), 'fail', 'critical', { failureKind: 'budget' })],
    });
    const text = verdict.reasons.join('\n');
    expect(text).toContain('request budget stopped this run');
    expect(text).not.toContain('was not reached');
  });

  it('an over-large body names the read limit', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [assertion(transportFailureId('a'), 'fail', 'critical', { failureKind: 'too-large' })],
    });
    expect(verdict.reasons.join('\n')).toContain('more bytes than this run was allowed to read');
  });

  it('a hop the policy refused keeps its status in the reason line', () => {
    const verdict = judge({
      scenarios: allRunning(),
      assertions: [assertion(transportFailureId('a'), 'fail', 'critical', { failureKind: 'unsupported', httpStatus: 302 })],
    });
    expect(verdict.reasons.join('\n')).toContain('unsupported (HTTP 302)');
  });
});

describe('P0: budgetStopped and incomplete agree', () => {
  it('a stopped run is partial and incomplete, and says so', () => {
    const verdict = judge({ scenarios: allRunning(), assertions: graded('critical'), budgetExhausted: true });
    expect(verdict.scope).toBe('partial');
    expect(verdict.incomplete).toBe(true);
    expect(verdict.reasons.join('\n')).toContain('request budget was exhausted, so some scenarios or sub-runs never ran');
  });

  it('a run that finished is complete', () => {
    const verdict = judge({ scenarios: allRunning(), assertions: graded('critical') });
    expect(verdict.scope).toBe('complete');
    expect(verdict.incomplete).toBe(false);
    expect(verdict.reasons.join('\n')).not.toContain('request budget was exhausted');
  });
});

describe('P0: a scenario that failed as a whole is graded', () => {
  it('reads the run as partial and names the scenario that fell over', () => {
    const verdict = judge({
      scenarios: [
        ...ALL_SCENARIOS.slice(0, 4).map((id) => scenario(id, 'pass')),
        scenario('e', 'fail', { skippedReason: 'the scenario could not be executed: transport: fetch failed' }),
      ],
      assertions: graded('critical'),
    });
    expect(verdict.scope).toBe('partial');
    expect(verdict.incomplete).toBe(true);
    const text = verdict.reasons.join('\n');
    expect(text).toContain('failed as a whole');
    expect(text).toContain('scenario e: the scenario could not be executed: transport: fetch failed');
  });

  it('does not lift the level for it either', () => {
    const verdict = judge({ scenarios: [scenario('a', 'fail')], assertions: graded('critical'), realCliTested: true });
    expect(verdict.level).not.toBe('CODEX-READY');
  });
});

describe('P1: the four sub-mode shapes', () => {
  it('reports fail, warn, skip and pass, and never turns the first three into a pass', () => {
    expect(modeStatus({ failed: true, warned: false, skipped: false })).toBe('fail');
    expect(modeStatus({ failed: false, warned: true, skipped: false })).toBe('warn');
    expect(modeStatus({ failed: false, warned: false, skipped: true })).toBe('skip');
    expect(modeStatus({ failed: false, warned: false, skipped: false })).toBe('pass');
  });

  it('reads a leg that only warned as warn, even when it also evaluated little', () => {
    expect(modeStatus({ failed: false, warned: true, skipped: true })).toBe('warn');
  });
});

describe('P0/P1: the status and the body are separate facts', () => {
  it('keeps the 2xx when the body read fails, and wraps the plain error', async () => {
    const url = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('event: response.created\ndata: {"type":"response.created"');
      // Half an event, then the socket goes away. The status line arrived before
      // the body did, and losing it is what used to turn this into "no response".
      setTimeout(() => response.destroy(), 20);
    });
    const error = await thrown(runnerFor({ timeoutMs: 3000, idleTimeoutMs: 3000 }).post(request(url)));
    expect(error).toBeInstanceOf(RunnerError);
    // The failure comes out of the body pipeline as a plain error; it has to be
    // wrapped, and the wrapper has to carry the capture it was read from.
    expect((error as RunnerError).kind).toBe('transport');
    expect((error as RunnerError).capture?.status).toBe(200);
  });

  it('keeps the 2xx on the rows when the body is not the JSON it claims to be', async () => {
    const url = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      // Truncated JSON: the runner refuses to parse it, which is a fact about the
      // body, not about the connection.
      response.end('{"object":"response"');
    });
    const context = contextWith('a', url, 8);
    const result = await runScenario('a', tracesOf('scenario-a.json'), context);

    expect(result.status).toBe('fail');
    const facts = httpFacts(result.assertions);
    expect(facts.some((fact) => fact.kind === 'protocol-mismatch')).toBe(true);
    // The endpoint answered, so nothing here may read as "never reached".
    expect(facts.some((fact) => fact.kind === 'no-response')).toBe(false);
  });
});

describe('P1: the redirect facts survive the hop', () => {
  it('keeps the 3xx and records the hop when the chain cannot finish', async () => {
    // Hop 1 answers 302 and points at a socket that accepts and then says nothing.
    const dead = await listen(() => {
      /* accept the connection, never answer */
    });
    const origin = await listen((_request, response) => {
      response.writeHead(302, { location: dead });
      response.end();
    });
    const error = await thrown(runnerFor({ timeoutMs: 700, idleTimeoutMs: 700 }).post(request(origin)));
    expect(error).toBeInstanceOf(RunnerError);
    expect((error as RunnerError).kind).toBe('timeout');
    const capture = (error as RunnerError).capture;
    // Last resort the run received from this chain is the hop's 302 — and it is
    // the honest status to report, not `null`.
    expect(capture?.status).toBe(302);
    expect(capture?.redirectHistory?.[0]?.status).toBe(302);
    expect(capture?.redirectHistory?.[0]?.location).toContain('/v1/responses');
  });

  it('caps the bytes it drains from a redirect body', async () => {
    const big = 'x'.repeat(4096);
    const origin = await listen((_request, response) => {
      response.writeHead(302, { location: '/somewhere-else', 'content-length': String(big.length) });
      response.end(big);
    });
    const error = await thrown(runnerFor({ maxResponseBytes: 512 }).post(request(origin)));
    expect(error).toBeInstanceOf(RunnerError);
    expect((error as RunnerError).kind).toBe('too-large');
    expect((error as RunnerError).capture?.status).toBe(302);
  });

  it('does not swallow a stall while draining', async () => {
    const origin = await listen((_request, response) => {
      response.writeHead(302, { location: '/somewhere-else' });
      // Headers only: the body never arrives. Before this fix the drain awaited
      // `arrayBuffer()` with its failures discarded, so the run read as a success.
    });
    const error = await thrown(runnerFor({ timeoutMs: 700, idleTimeoutMs: 700 }).post(request(origin)));
    expect(error).toBeInstanceOf(RunnerError);
    expect((error as RunnerError).kind).toBe('timeout');
  });
});

describe('P0: a scenario keeps what it observed before it stopped', () => {
  it('reports a run the budget refused as skipped, not as graded', async () => {
    // A budget of zero: the run is cut off before its first ask, and the summary
    // has to say the surface was not covered instead of quoting a rung.
    const toolCall = { type: 'function_call', id: 'fc_budget', name: 'get_weather', call_id: 'call_budget_1', arguments: '{"city":"Paris"}', status: 'completed' };
    const gateway = await withGateway(() => ({
      status: 200,
      contentType: 'text/event-stream',
      body: [
        sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope('resp_budget', 'in_progress', []) }),
        sse('response.output_item.added', {
          type: 'response.output_item.added',
          sequence_number: 1,
          output_index: 0,
          item: { id: 'fc_budget', type: 'function_call', status: 'in_progress', name: 'get_weather', call_id: 'call_budget_1', arguments: '' },
        }),
        sse('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          sequence_number: 2,
          output_index: 0,
          delta: '{"city":"Paris"}',
        }),
        sse('response.output_item.done', {
          type: 'response.output_item.done',
          sequence_number: 3,
          output_index: 0,
          item: toolCall,
        }),
        sse('response.completed', { type: 'response.completed', sequence_number: 4, response: responseEnvelope('resp_budget', 'completed', [toolCall]) }),
      ].join(''),
    }));
    const context = contextWith('d', gateway.url, 0);
    const result = await runScenario('d', tracesOf('scenario-d.json'), context);

    expect(result.status).toBe('skipped');
    expect(result.skippedReason).toContain(BUDGET_STOP_PREFIX);
    // Nothing was asked, so nothing may read as graded evidence.
    expect(result.assertions.length).toBe(0);
    expect(context.captures.length).toBe(0);
  });

  it('keeps the 2xx on the row when the exchange died mid-body', async () => {
    const url = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"object":"response"');
      setTimeout(() => response.destroy(), 20);
    });
    const context = contextWith('a', url, 8);
    const result = await runScenario('a', tracesOf('scenario-a.json'), context);

    expect(result.status).toBe('fail');
    const row = result.assertions.find((entry) => entry.id === transportFailureId('a'));
    expect(row?.httpStatus).toBe(200);
    expect(row?.failureKind).toBe('transport');
    // The capture is what the CLI reads to recognise "answered, then dropped".
    expect(context.captures.length).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* A first leg the status gate accepts, so a continuation is attempted  */
/* ------------------------------------------------------------------ */

const LEG_ONE_TOOL_CALL = {
  type: 'function_call',
  id: 'fc_leg1',
  name: 'get_weather',
  call_id: 'call_leg1',
  arguments: '{"city":"Paris"}',
  status: 'completed',
};

/**
 * The smallest first leg that gets scenario `d` past its status precondition: a
 * 2xx SSE body carrying a created response, a completed tool call and a terminal
 * event. Without all three the scenario skips its continuations as unverified
 * (`statusGate`, then the missing-call-id branch) and no second request happens.
 */
function legOneStream(): string {
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope('resp_leg1', 'in_progress', []) }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: 'fc_leg1', type: 'function_call', status: 'in_progress', name: 'get_weather', call_id: 'call_leg1', arguments: '' },
    }),
    sse('response.function_call_arguments.delta', {
      type: 'response.function_call_arguments.delta',
      sequence_number: 2,
      output_index: 0,
      delta: '{"city":"Paris"}',
    }),
    sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item: LEG_ONE_TOOL_CALL }),
    sse('response.completed', {
      type: 'response.completed',
      sequence_number: 4,
      response: responseEnvelope('resp_leg1', 'completed', [LEG_ONE_TOOL_CALL]),
    }),
  ].join('');
}

describe('P0: a budget stop belongs to the run, not to the leg that met it', () => {
  it('rethrows it out of the replay leg and keeps what leg 1 established', async () => {
    // One request allowed: leg 1 spends it, the streaming replay is refused.
    // The run has to report its own stop instead of an endpoint failure it never
    // caused.
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: legOneStream() }));
    const context = contextWith('d', gateway.url, 1);
    const result = await runScenario('d', tracesOf('scenario-d.json'), context);

    expect(result.status).toBe('skipped');
    expect(result.skippedReason).toContain(BUDGET_STOP_PREFIX);
    // Leg 1 was graded before the stop, and the row it produced survives.
    expect(result.assertions.some((row) => row.id === transportFailureId('d') && row.status === 'pass')).toBe(true);
    // The stop is not restated as a capability failure: neither replay leg
    // leaves a row behind. The three stateful ids only carry the not-applicable
    // rows the scenario writes before it asks anything continuable.
    expect(result.assertions.some((row) => row.id === 'D-STATELESS-CONTINUE')).toBe(false);
    expect(
      result.assertions
        .filter((row) => row.id === 'D-STATEFUL-CONTINUE')
        .every((row) => row.status === 'skip' && row.skipKind === 'not-applicable'),
    ).toBe(true);
    // The run stopped asking: never more requests than the budget allowed.
    expect(context.requestsBefore()).toBeLessThanOrEqual(1);
    expect(context.captures.length).toBe(1);
  });

  it('keeps the streaming replay leg when the non-streaming one is cut off', async () => {
    // Two requests allowed: leg 1 and the streaming replay each spend one, and
    // the non-streaming replay is the leg that meets the stop.
    // Both legs answer the same way: the gateway only has to count them.
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: legOneStream() }));
    const context = contextWith('d', gateway.url, 2);
    const result = await runScenario('d', tracesOf('scenario-d.json'), context);

    expect(result.status).toBe('skipped');
    expect(result.skippedReason).toContain(BUDGET_STOP_PREFIX);
    // What the streaming replay established is still reported: both legs that ran
    // reached the endpoint (two D-HTTP-STATUS rows), and the row that leg wrote survives.
    expect(result.assertions.filter((row) => row.id === 'D-HTTP-STATUS').length).toBe(2);
    // Stronger than "a row with this id exists": the row has to be the failure it is,
    // at its registry level, and without facts the leg never established. The stop
    // belongs to the run, so no transport kind may be pasted onto this row.
    const streaming = result.assertions.filter((row) => row.id === 'D-STATELESS-CONTINUE');
    expect(streaming.length, 'the streaming replay leg has to leave its own row behind').toBe(1);
    expect(streaming[0]?.actual).toContain('scenario-d/replay-streaming');
    expect(streaming[0]?.status).toBe('fail');
    expect(streaming[0]?.level).toBe('warning');
    expect(streaming[0]?.skipKind).toBeUndefined();
    expect(streaming[0]?.failureKind).toBeUndefined();
    // The leg that met the stop left no row behind: the stop is the run's fact, not
    // a capability finding about the endpoint.
    expect(result.assertions.some((row) => row.id === 'D-STATELESS-CONTINUE' && row.actual.includes('replay-nonstream'))).toBe(false);
    expect(context.requestsBefore()).toBeLessThanOrEqual(2);
    expect(context.captures.length).toBe(2);
  });

  it('reads the stopped run as partial and incomplete from the rows the run produced', async () => {
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: legOneStream() }));
    const context = contextWith('d', gateway.url, 1);
    const result = await runScenario('d', tracesOf('scenario-d.json'), context);
    const verdict = judge({
      // The stopped scenario is the real one; the other four stand in for what this
      // narrow context never executed.
      scenarios: [...ALL_SCENARIOS.filter((id) => id !== 'd').map((id) => scenario(id, 'pass')), result],
      assertions: result.assertions,
      budgetExhausted: true,
    });

    expect(verdict.scope).toBe('partial');
    expect(verdict.incomplete).toBe(true);
    expect(verdict.reasons.join('\n')).toContain('request budget was exhausted, so some scenarios or sub-runs never ran');
  });

  it('keeps the leg rule for a failure the endpoint did cause', async () => {
    // The control for the fix: a non-budget failure on a replay leg is still the
    // leg's failure, recorded with its status and its kind.
    let seen = 0;
    const url = await listen((_request, response) => {
      seen += 1;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (seen === 1) {
        response.end(legOneStream());
        return;
      }
      // A response that starts and then dies, which is a transport failure.
      response.write('event: response.created\ndata: {"type":"response.created"');
      setTimeout(() => response.destroy(), 20);
    });
    const context = contextWith('d', url, 8);
    const result = await runScenario('d', tracesOf('scenario-d.json'), context);

    // The concern is the leg's row, not the scenario's: `D-STATELESS-CONTINUE` is a
    // warning-level id, so a failed leg does not by itself fail the scenario.
    const row = result.assertions.find((entry) => entry.id === 'D-STATELESS-CONTINUE');
    expect(row?.status).toBe('fail');
    expect(row?.httpStatus).toBe(200);
    expect(row?.failureKind).toBe('transport');
  });
});

describe('B1: a body that dies mid-read keeps what arrived', () => {
  it('counts the bytes that arrived and marks the count incomplete', async () => {
    // The same shape as the non-budget control below, and as the CLI probe: bytes
    // start arriving, then the connection dies before the stream ends. A raw server
    // is used on purpose here — `withGateway` ends the response itself, which would
    // turn this into a clean end of a truncated stream instead of a failed read.
    const url = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('event: response.created\ndata: {"type":"response.created"');
      setTimeout(() => response.destroy(), 20);
    });
    {
      const runner = new Runner(new RequestBudget(1), DEFAULT_LIMITS, new Redactor());
      let error: RunnerError | null = null;
      try {
        await runner.post({
          method: 'POST',
          url,
          headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
          body: { model: 'gpt-5-codex', input: [{ role: 'user', content: 'x' }], stream: true },
          label: 'b1',
          stream: true,
          includeRawSnippets: false,
          snippetBytes: 64,
        });
      } catch (caught) {
        error = caught as RunnerError;
      }
      // A read that dies halfway is a transport failure, and the capture it carries
      // has to say how far the exchange got instead of claiming an empty body.
      expect(error).toBeInstanceOf(RunnerError);
      expect(error?.kind).toBe('transport');
      const capture = error?.capture;
      expect(capture?.status).toBe(200);
      expect(capture?.responseBodyBytes).toBeGreaterThan(0);
      expect(capture?.responseBodyIncomplete).toBe(true);
    }
  });
});
