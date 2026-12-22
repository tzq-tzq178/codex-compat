/**
 * The status and terminal gates (0.1.3).
 *
 * Two rules are pinned here, both about reading a body the request never
 * earned:
 *
 *  1. V01 — every scenario request asserts a 2xx precondition first. A 500
 *     answered to a tool-call request means the endpoint could not serve that
 *     request; grading its body as a Responses stream reports defects of a
 *     dialect nobody observed, and the report ends up listing consequences
 *     instead of the cause. The content assertions are unverified, not failed,
 *     and scenario e — whose whole purpose is grading 4xx answers — is exempt.
 *  2. A continuation leg that ended in `response.failed` or
 *     `response.incomplete` is not a pass, however well shaped its earlier
 *     events were: the terminal state is part of the leg being usable.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { runScenario } from '../src/scenarios.js';
import type { AssertionResult, FixtureScenario, ScenarioResult } from '../src/types.js';
import { assertion, closeGateways, contextFor, mode, responseEnvelope, sse, withGateway } from './support/stub-gateway.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function tracesOf(file: string): FixtureScenario[] {
  const raw = readFileSync(join(REPO_ROOT, 'fixtures', file), 'utf8');
  return (JSON.parse(raw) as { traces: FixtureScenario[] }).traces;
}

afterEach(async () => {
  await closeGateways();
});

/** First leg of scenario d: a tool call whose ids this test controls. */
function firstLeg(responseId: string, callId: string): string {
  const itemId = 'fc_gate_1';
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

const TERMINAL_STATUS: Record<string, string> = {
  'response.completed': 'completed',
  'response.failed': 'failed',
  'response.incomplete': 'incomplete',
};

/** An answer stream whose terminal event the test chooses. */
function answerStream(responseId: string, text: string, terminal: 'response.completed' | 'response.failed' | 'response.incomplete'): string {
  const itemId = 'msg_gate_1';
  const message = {
    id: itemId,
    type: 'message',
    status: terminal === 'response.completed' ? 'completed' : 'incomplete',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  const completed: Record<string, unknown> = {
    ...responseEnvelope(responseId, TERMINAL_STATUS[terminal] ?? 'completed', [message]),
    output_text: text,
    usage: { input_tokens: 41, output_tokens: 12, total_tokens: 53 },
  };
  if (terminal === 'response.incomplete') completed.incomplete_details = { reason: 'max_output_tokens' };
  if (terminal === 'response.failed') completed.error = { code: 'server_error', message: 'the model backend failed' };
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
    sse(terminal, { type: terminal, sequence_number: 4, response: completed }),
  ].join('');
}

/** A non-streaming replay answer: a JSON Response with a message item. */
function replayJson(responseId: string, text: string, consumedCallId?: string): string {
  return JSON.stringify({
    id: responseId,
    object: 'response',
    created_at: 1,
    status: 'completed',
    model: 'gpt-5-codex',
    output: [
      {
        id: 'msg_gate_1',
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 41, output_tokens: 12, total_tokens: 53 },
    metadata: consumedCallId === undefined ? {} : { fixture_consumed_call_ids: [consumedCallId] },
  });
}

/** A forced tool call that ends in the terminal event the test chooses. */
function toolCallStream(terminal: 'response.completed' | 'response.failed' | 'response.incomplete'): string {
  const itemId = 'fc_gate_1';
  const callId = 'call_gate_1';
  const args = '{"city":"Beijing"}';
  const call: Record<string, unknown> = {
    id: itemId,
    type: 'function_call',
    status: terminal === 'response.completed' ? 'completed' : 'incomplete',
    arguments: args,
    name: 'get_weather',
    call_id: callId,
  };
  const completed: Record<string, unknown> = responseEnvelope('resp_gate_1', TERMINAL_STATUS[terminal] ?? 'completed', [call]);
  if (terminal === 'response.incomplete') completed.incomplete_details = { reason: 'max_output_tokens' };
  if (terminal === 'response.failed') completed.error = { code: 'server_error', message: 'the model backend failed' };
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope('resp_gate_1', 'in_progress', []) }),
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
    sse(terminal, { type: terminal, sequence_number: 4, response: completed }),
  ].join('');
}

describe('scenario status gate (V01)', () => {
  it('fails the scenario and names the status code when a leg is answered 500', async () => {
    const gateway = await withGateway(() => ({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'backend exploded', type: 'server_error' } }),
    }));

    const result = await runScenario('c', tracesOf('scenario-c.json'), contextFor('c', gateway.url));

    const status = assertion(result, 'C-HTTP-STATUS');
    expect(status?.status).toBe('fail');
    expect(status?.level).toBe('critical');
    expect(status?.actual).toContain('500');
    expect(result.status).toBe('fail');

    // The body of a 500 is not a tool-call stream. Reading it as one would
    // report a dialect defect that was never observed.
    const item = assertion(result, 'C-FUNCTION-CALL-ITEM');
    expect(item?.status).toBe('skip');
    expect(item?.skipKind).toBe('unverified');
  });

  it('leaves the ids a failed precondition cannot judge unverified, not failed', async () => {
    const gateway = await withGateway(() => ({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'upstream unavailable', type: 'server_error' } }),
    }));

    const result = await runScenario('a', tracesOf('scenario-a.json'), contextFor('a', gateway.url));

    expect(assertion(result, 'A-HTTP-STATUS')?.status).toBe('fail');
    for (const id of ['A-JSON-ENVELOPE', 'A-OUTPUT-ITEM-TYPE', 'A-USAGE-PRESENT']) {
      const entry = assertion(result, id);
      expect(entry?.status).toBe('skip');
      expect(entry?.skipKind).toBe('unverified');
    }
  });

  it('leaves scenario e to grade its own error shapes', async () => {
    const gateway = await withGateway(() => ({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'missing required parameter: input', type: 'invalid_request_error', code: 'invalid_request' } }),
    }));

    const result = await runScenario('e', tracesOf('scenario-e.json'), contextFor('e', gateway.url));

    // e exists to read 4xx answers, so the 2xx precondition must not apply here.
    expect(assertion(result, 'E-BAD-REQUEST-STATUS')?.status).toBe('pass');
    expect(assertion(result, 'E-ERROR-OBJECT-SHAPE')?.status).toBe('pass');
    expect(result.assertions.filter((entry) => entry.skipKind === 'unverified')).toHaveLength(0);
  });
});

describe('scenario terminal gate', () => {
  it('treats a tool-call stream that ended in response.failed as a failed scenario', async () => {
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: toolCallStream('response.failed') }));

    const result = await runScenario('c', tracesOf('scenario-c.json'), contextFor('c', gateway.url));

    const terminal = assertion(result, 'C-TERMINAL-STATE');
    expect(terminal?.status).toBe('fail');
    expect(terminal?.level).toBe('critical');
    expect(terminal?.actual).toContain('response.failed');

    // The call was announced, streamed and closed — but the closed item says
    // `incomplete`, so it is not an executable tool call. 0.2.1 reads the done
    // item's status, not just its presence.
    const call = assertion(result, 'C-FUNCTION-CALL-ITEM');
    expect(call?.status).toBe('fail');
    expect(call?.actual).toContain('incomplete');
    expect(result.status).toBe('fail');
  });

  it('grades a refused streaming replay as a rejection and keeps the non-streaming replay graded on its own', async () => {
    const gateway = await withGateway((_body, index) => {
      if (index === 0) return { status: 200, contentType: 'text/event-stream', body: firstLeg('resp_gate_1', 'call_gate_1') };
      if (index === 1) return { status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'no stream store' } }) };
      return { status: 200, contentType: 'application/json', body: replayJson('resp_gate_2', 'Beijing is 7 degrees.', 'call_gate_1') };
    });

    const result = await runScenario('d', tracesOf('scenario-d.json'), contextFor('d', gateway.url));

    // The stateful ids belong to a WebSocket session, which this scenario never opens.
    for (const id of ['D-STATEFUL-CONTINUE', 'D-STATEFUL-PREVIOUS-ID-ECHOED', 'D-STATEFUL-CONSUMES-TOOL-OUTPUT']) {
      const skipped = assertion(result, id);
      expect(skipped?.status).toBe('skip');
      expect(skipped?.skipKind).toBe('not-applicable');
    }

    // The wire shape is graded before the status gate: both legs sent the same
    // complete ordered stateless replay, whatever the endpoint answered.
    const replayRows = result.assertions.filter((entry) => entry.id === 'D-HTTP-STATELESS-REPLAY');
    expect(replayRows).toHaveLength(2);
    for (const row of replayRows) expect(row.status).toBe('pass');

    // A 500 on the streaming leg is a rejection by the endpoint, carried by D-HTTP-STATUS.
    const refused = result.assertions.find((entry) => entry.id === 'D-HTTP-STATUS' && entry.status === 'fail');
    expect(refused).toBeDefined();
    expect(refused?.actual).toContain('replay-streaming');

    // What the refused leg could not judge stays unverified for that leg ...
    const continueRows = result.assertions.filter((entry) => entry.id === 'D-STATELESS-CONTINUE');
    const streamingSkip = continueRows.find((entry) => entry.status === 'skip');
    expect(streamingSkip?.skipKind).toBe('unverified');
    // ... while the non-streaming replay was answered normally and graded on its own.
    const nonStream = continueRows.find((entry) => entry.status === 'pass');
    expect(nonStream?.actual).toContain('replay-nonstream');
    expect(result.assertions.some((entry) => entry.id === 'D-STATELESS-INPUT-ECHO' && entry.status === 'pass')).toBe(true);
    expect(result.assertions.some((entry) => entry.id === 'D-TERMINAL-STATE' && entry.status === 'pass')).toBe(true);
    expect(assertion(result, 'D-AT-LEAST-ONE-CONTINUATION')?.status).toBe('pass');

    expect(result.status).toBe('fail');
  });

  it('fails a replay leg that ended in response.incomplete', async () => {
    const gateway = await withGateway((_body, index) => {
      if (index === 0) return { status: 200, contentType: 'text/event-stream', body: firstLeg('resp_gate_1', 'call_gate_1') };
      if (index === 1) return { status: 200, contentType: 'text/event-stream', body: answerStream('resp_gate_2', 'Beijing is 7 degrees.', 'response.incomplete') };
      return { status: 200, contentType: 'application/json', body: replayJson('resp_gate_2', 'Beijing is 7 degrees.', 'call_gate_1') };
    });

    const result = await runScenario('d', tracesOf('scenario-d.json'), contextFor('d', gateway.url));

    const terminal = result.assertions.find((entry) => entry.id === 'D-TERMINAL-STATE' && entry.status === 'fail');
    expect(terminal).toBeDefined();
    expect(terminal?.level).toBe('critical');
    expect(terminal?.actual).toContain('response.incomplete');

    // An answer arrived, so the acceptance half of the leg held; what failed is
    // the terminal state, and the streaming leg is not reported as a working replay.
    const streaming = result.assertions.find((entry) => entry.id === 'D-STATELESS-CONTINUE' && entry.status === 'fail');
    expect(streaming?.actual).toContain('replay-streaming');
    expect(streaming?.actual).toContain('response.incomplete');
    // The non-streaming replay is still graded on its own and passes.
    expect(result.assertions.some((entry) => entry.id === 'D-STATELESS-CONTINUE' && entry.status === 'pass')).toBe(true);
    expect(result.status).toBe('fail');
  });
});

describe('scenario e grades against what the fixture asked for', () => {
  it('refuses to grade a 401 as the parameter error the fixture expects', async () => {
    const gateway = await withGateway(() => ({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'invalid api key', type: 'invalid_request_error', code: 'invalid_api_key' } }),
    }));

    const result = await runScenario('e', tracesOf('scenario-e.json'), contextFor('e', gateway.url));

    const bad = assertion(result, 'E-BAD-REQUEST-STATUS');
    expect(bad?.status).toBe('fail');
    expect(bad?.actual).toContain('401');
    expect(bad?.actual).toContain('400');

    // The classifier reads what came back rather than what was expected, so the
    // auth leg passes on an answer that really was an auth answer.
    const auth = assertion(result, 'E-AUTH-ERROR-CLASS');
    expect(auth?.status).toBe('pass');
    expect(auth?.actual).toContain('401');
  });
});

describe('continuation legs are reported inside the scenario', () => {
  it('reports the streaming leg as failed, not passed, when no answer came back', async () => {
    const gateway = await withGateway((_body, index) => {
      if (index === 0) return { status: 200, contentType: 'text/event-stream', body: firstLeg('resp_gate_1', 'call_gate_1') };
      // A well-formed stream that ends well but carries no assistant answer: the
      // request was accepted, the turn closed, and there is still nothing to read.
      if (index === 1) return { status: 200, contentType: 'text/event-stream', body: toolCallStream('response.completed') };
      return { status: 200, contentType: 'application/json', body: replayJson('resp_gate_2', 'Beijing is 7 degrees.', 'call_gate_1') };
    });

    const result = await runScenario('d', tracesOf('scenario-d.json'), contextFor('d', gateway.url));

    const row = mode(result, 'd/replay-streaming');
    // Nothing critical failed on this leg (both requests were answered 2xx), so
    // the leg's own verdict word is "warn" while the scenario stays graded.
    expect(row?.status).toBe('warn');
    expect(row?.assertionIds).toContain('D-STATELESS-CONTINUE');

    const streaming = result.assertions.find((entry) => entry.id === 'D-STATELESS-CONTINUE' && entry.status === 'fail');
    expect(streaming).toBeDefined();
    expect(streaming?.level).toBe('warning');
    expect(streaming?.actual).toContain('no usable second answer');

    // The terminal state held, so the failure is about the leg, not the stream.
    const terminal = result.assertions.find((entry) => entry.id === 'D-TERMINAL-STATE');
    expect(terminal?.status).toBe('pass');
    // With only a warning-level check failing, the scenario is not a failure.
    expect(result.status).toBe('pass');
  });
});

/**
 * Stream deviations the machine used to see and not report (0.1.4 group 3).
 *
 * Three bug-hunt findings are pinned here. All three used to pass silently:
 *
 *  - B3: an output item that was announced and never closed. The state machine
 *    counted it and then decided nothing (the branch that noticed it was empty),
 *    and the count was not published.
 *  - B4: a stream that carried two different terminal events. The later one
 *    overwrote the earlier one, so `response.failed` followed by
 *    `response.completed` read as success.
 *  - B5: `arguments.done` disagreeing with the deltas it claims to summarise.
 *    Only "more data than the deltas" was caught, so an equal-length payload
 *    that differed was invisible and the assembled value silently won.
 */
const SEVERITY: Record<AssertionResult['status'], number> = { pass: 0, skip: 1, warn: 2, fail: 3 };

/** The row the verdict would count for this id: the worst status seen. */
function worstRow(result: ScenarioResult, id: string): AssertionResult | undefined {
  return result.assertions
    .filter((row) => row.id === id)
    .sort((a, b) => SEVERITY[b.status] - SEVERITY[a.status])[0];
}

/** An answer that completes normally but never closes its output item. */
function openOnlyStream(): string {
  const itemId = 'msg_open_1';
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope('resp_open_1', 'in_progress', []) }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    }),
    sse('response.output_text.delta', { type: 'response.output_text.delta', sequence_number: 2, item_id: itemId, output_index: 0, content_index: 0, delta: 'pong' }),
    sse('response.completed', {
      type: 'response.completed',
      sequence_number: 3,
      response: { ...responseEnvelope('resp_open_1', 'completed', [{ id: itemId, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'pong', annotations: [] }] }]), output_text: 'pong', usage: { input_tokens: 41, output_tokens: 12, total_tokens: 53 } },
    }),
  ].join('');
}

/** A stream that reports failure and then success: two endings, one of them wrong. */
function twoTerminalStream(): string {
  const itemId = 'msg_two_1';
  const message = { id: itemId, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'pong', annotations: [] }] };
  const failed = { ...responseEnvelope('resp_two_1', 'failed', [message]), error: { code: 'server_error', message: 'the model backend failed' } };
  const completed = { ...responseEnvelope('resp_two_1', 'completed', [message]), output_text: 'pong', usage: { input_tokens: 41, output_tokens: 12, total_tokens: 53 } };
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope('resp_two_1', 'in_progress', []) }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    }),
    sse('response.output_text.delta', { type: 'response.output_text.delta', sequence_number: 2, item_id: itemId, output_index: 0, content_index: 0, delta: 'pong' }),
    sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item: message }),
    sse('response.failed', { type: 'response.failed', sequence_number: 4, response: failed }),
    sse('response.completed', { type: 'response.completed', sequence_number: 5, response: completed }),
  ].join('');
}

/** A forced tool call whose annotated arguments differ from the deltas at equal length. */
function argumentsDisagreeStream(): string {
  const itemId = 'fc_disagree_1';
  const callId = 'call_disagree_1';
  const streamed = '{"city":"Beijing"}';
  const annotated = '{"city":"Beijinx"}';
  const call = { id: itemId, type: 'function_call', status: 'completed', arguments: streamed, name: 'get_weather', call_id: callId };
  const completed = responseEnvelope('resp_disagree_1', 'completed', [call]);
  return [
    sse('response.created', { type: 'response.created', sequence_number: 0, response: responseEnvelope('resp_disagree_1', 'in_progress', []) }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { id: itemId, type: 'function_call', status: 'in_progress', arguments: '' },
    }),
    sse('response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', sequence_number: 2, item_id: itemId, output_index: 0, delta: streamed }),
    sse('response.function_call_arguments.done', { type: 'response.function_call_arguments.done', sequence_number: 3, item_id: itemId, output_index: 0, arguments: annotated }),
    sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: 4, output_index: 0, item: call }),
    sse('response.completed', { type: 'response.completed', sequence_number: 5, response: completed }),
  ].join('');
}

describe('stream deviations (BUGHUNT B3/B4/B5)', () => {
  it('reports an output item that was never closed instead of deciding nothing', async () => {
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: openOnlyStream() }));

    const result = await runScenario('b', tracesOf('scenario-b.json'), contextFor('b', gateway.url));

    const row = worstRow(result, 'B-OUTPUT-ITEM-DONE');
    expect(row?.status).toBe('fail');
    expect(row?.level).toBe('critical');
    expect(row?.actual).toContain('never closed');
    // 0.2.1: Codex dispatches items from output_item.done, so an unclosed item
    // is a critical break, not a warning the run can carry.
    expect(result.status).toBe('fail');
  });

  it('reports a stream that carried two terminal events', async () => {
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: twoTerminalStream() }));

    const result = await runScenario('b', tracesOf('scenario-b.json'), contextFor('b', gateway.url));

    const row = worstRow(result, 'B-TERMINAL-CONFLICT');
    expect(row?.status).toBe('warn');
    expect(row?.actual).toContain('response.failed');
    expect(row?.actual).toContain('response.completed');
    // The later terminal still wins for the classification, so the run continues.
    expect(assertion(result, 'B-TERMINAL-SUCCESS')?.status).toBe('pass');
  });

  it('fails when the annotated arguments differ from the deltas at equal length', async () => {
    const gateway = await withGateway(() => ({ status: 200, contentType: 'text/event-stream', body: argumentsDisagreeStream() }));

    const result = await runScenario('c', tracesOf('scenario-c.json'), contextFor('c', gateway.url));

    const row = worstRow(result, 'C-ARGUMENTS-AGREE');
    expect(row?.status).toBe('fail');
    // Lengths only: the payload is caller data and never quoted.
    expect(row?.evidence).toContain('18');
    expect(row?.evidence).not.toContain('Beijinx');
    // The deltas themselves assembled fine; that is a different question.
    expect(worstRow(result, 'C-ARGUMENTS-INCREMENTAL')?.status).toBe('pass');
  });
});
