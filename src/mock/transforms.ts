import type { FixtureScenario } from '../types.js';

/**
 * Fixture transforms for the mock endpoint's failure modes.
 *
 * These live in their own module, away from the HTTP server, for one reason:
 * a failure mode that *silently* fails to apply would produce a mock run that
 * passes and a user who concludes their gateway is fine. Keeping the
 * transforms pure means the test suite can assert the injected defect directly
 * ("the call_id really is gone", "the terminal event really is missing")
 * instead of trusting the end-to-end verdict.
 */

export interface MockOkResponse {
  kind: 'ok';
  status: number;
  contentType: string;
  body: string;
  /**
   * Byte offsets at which the server should split the body, plus a delay
   * between the parts. This is how scenario b's UTF-8-across-chunks case is
   * exercised: the split point lands inside a CJK character.
   */
  splits: number[];
  splitDelayMs: number;
  note?: string;
}

export interface MockFailResponse {
  kind: 'fail';
  status: number;
  contentType: string;
  body: string;
  splitDelayMs: number;
  note: string;
}

export type MockConfig = MockOkResponse | MockFailResponse;

/** Turn one fixture trace into the mock endpoint's response for it. */
export function configFromTrace(trace: FixtureScenario): MockConfig {
  if (trace.stream) {
    const sse = trace['sse-body'] ?? '';
    return {
      kind: 'ok',
      status: trace['expect-status'] ?? 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: sse,
      splits: splitPointsFor(sse),
      splitDelayMs: trace['sse-frame-delay-ms'] ?? 0,
    };
  }
  const body = JSON.stringify(trace['response-body'] ?? {});
  return {
    kind: 'ok',
    status: trace['expect-status'] ?? 200,
    contentType: 'application/json; charset=utf-8',
    body,
    splits: [],
    splitDelayMs: 0,
  };
}

/**
 * The generator marks the frame whose bytes must be cut in half with
 * `__fixture_split`. We locate the first multi-byte character of that frame's
 * `delta` in the *encoded* byte stream and cut one byte into it, so the server
 * genuinely hands the client half a UTF-8 sequence.
 *
 * Working on the encoded bytes rather than on string offsets is deliberate:
 * character indices and byte indices differ, and mixing them is the usual way
 * this test ends up not testing anything.
 */
export function splitPointsFor(sse: string): number[] {
  if (!sse.includes('__fixture_split')) return [];
  const bytes = Buffer.from(sse, 'utf8');
  const marker = Buffer.from('__fixture_split', 'utf8');
  const markerAt = bytes.indexOf(marker);
  if (markerAt === -1) return [];
  // The first byte >= 0x80 after the marker is the start of a multi-byte char.
  for (let index = markerAt + marker.length; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte === undefined) break;
    if (byte >= 0x80) {
      const splitAt = index + 1; // one byte into the character
      return splitAt > 0 && splitAt < bytes.length ? [splitAt] : [];
    }
  }
  return [];
}

/* ------------------------------------------------------------------ */
/* Failure modes                                                       */
/* ------------------------------------------------------------------ */

/**
 * fail-missing-events: the gateway streams nothing at all.
 *
 * Real routers do this when they buffer the upstream body and then drop it, or
 * when the SSE relay is disabled while the JSON path still works. The mock
 * answers with a valid JSON envelope (HTTP 200, correct content type for JSON)
 * on an endpoint the caller asked to stream. That is the interesting failure:
 * the transport says "fine", the protocol says "you did not stream".
 */
export function applyMissingEvents(_config: MockConfig): MockConfig {
  return {
    kind: 'fail',
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify({
      id: 'resp_fixture_buffered',
      object: 'response',
      status: 'completed',
      output: [{ id: 'msg_fixture_buffered', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'the whole answer was buffered instead of streamed', annotations: [] }] }],
    }),
    splitDelayMs: 0,
    note: 'injected defect: a streaming request was answered with a buffered JSON envelope and no SSE frames at all',
  };
}

/**
 * fail-bad-stream: the stream is framed wrong.
 *
 * The frames carry JSON payloads but no `event:` field, and the stream stops
 * without a terminal event. This is what a naive relay looks like when it
 * forwards only `data:` lines and never the event names, or when it writes
 * partial frames.
 */
export function applyBadStream(_config: MockConfig): MockConfig {
  const frames = [
    'data: {"type":"response.created","response":{"id":"resp_fixture_bad","status":"in_progress"}}\n\n',
    'data: {"type":"response.output_item.added","output_index":0,"item":{"id":"msg_bad","type":"message","role":"assistant","content":[]}}\n\n',
    ':heartbeat\n\n',
    'data: {"type":"response.output_text.delta","delta":"partial answer that never finishes"\n\n',
  ];
  return {
    kind: 'fail',
    status: 200,
    contentType: 'text/event-stream; charset=utf-8',
    body: frames.join(''),
    splitDelayMs: 0,
    note: 'injected defect: SSE frames ship data without event names, one frame is truncated, and the stream has no terminal event',
  };
}

/**
 * fail-no-tools: the tool protocol is not implemented.
 *
 * A forced tool call comes back as an ordinary assistant message: HTTP 200,
 * well-formed, and completely useless to a client that is waiting for a
 * `function_call` item. This is the classic "the router speaks Chat Completions
 * and not Responses" shape.
 */
export function applyNoTools(config: MockConfig): MockConfig {
  const envelope = {
    id: 'resp_fixture_notools',
    object: 'response',
    status: 'completed',
    output: [
      {
        id: 'msg_fixture_notools',
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text: 'I cannot call tools, so here is the answer as plain text instead of a function_call.',
            annotations: [],
          },
        ],
      },
    ],
    output_text: 'I cannot call tools, so here is the answer as plain text instead of a function_call.',
  };
  if (config.kind === 'ok' && config.contentType.startsWith('text/event-stream')) {
    // Keep it streaming so only the *tool* assertions fire.
    const delta = JSON.stringify({
      type: 'response.output_text.delta',
      sequence_number: 3,
      item_id: 'msg_fixture_notools',
      output_index: 0,
      content_index: 0,
      delta: envelope.output_text,
    });
    return {
      kind: 'fail',
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: [
        `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: envelope.id, status: 'in_progress' } })}\n\n`,
        `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: envelope.output[0] })}\n\n`,
        `event: response.output_text.delta\ndata: ${delta}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: envelope })}\n\n`,
      ].join(''),
      splitDelayMs: 0,
      note: 'injected defect: a forced tool call was answered with a plain assistant message and no function_call item',
    };
  }
  return {
    kind: 'fail',
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(envelope),
    splitDelayMs: 0,
    note: 'injected defect: a forced tool call was answered with a plain assistant message and no function_call item',
  };
}

/**
 * fail-http: a routing failure.
 *
 * 404 with a Chat-Completions-flavoured error body. This is the shape a
 * Responses request gets from a gateway that only mounts `/v1/chat/completions`.
 */
export function applyHttpFailure(_config: MockConfig): MockConfig {
  return {
    kind: 'fail',
    status: 404,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify({
      error: {
        message: 'Unknown request URL: POST /v1/responses. Did you mean POST /v1/chat/completions?',
        type: 'invalid_request_error',
        code: 'unknown_url',
      },
    }),
    splitDelayMs: 0,
    note: 'injected defect: the responses route is not mounted; the gateway suggests /v1/chat/completions instead',
  };
}

/**
 * fail-streaming-continuation: the stateful continuation path is refused.
 *
 * The first leg streams a tool call normally, and the continuation that carries
 * `previous_response_id` plus the `function_call_output` — the same stream shape
 * Codex sends — comes back `400`. This is the third-party gateway shape seen in
 * the field: streaming first turn fine, streaming continuation refused, while
 * the stateless replay still works. 0.1.4 recorded that as an unverified skip.
 */
export function applyStreamingContinuationRefusal(config: MockConfig): MockConfig {
  /*
   * The mock applies a failure mode to every trace it serves, so the transform
   * itself has to recognise the continuation: its terminal envelope is the only
   * body in the fixture set that echoes previous_response_id.
   */
  if (config.kind !== 'ok' || !config.contentType.startsWith('text/event-stream')) return config;
  if (!config.body.includes('"previous_response_id"')) return config;
  return {
    kind: 'fail',
    status: 400,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify({
      error: {
        message: 'previous_response_id is not supported for streaming continuation requests',
        type: 'invalid_request_error',
        param: 'previous_response_id',
        code: 'unsupported_stateful_continuation',
      },
    }),
    splitDelayMs: 0,
    note: 'injected defect: the streaming continuation (previous_response_id + function_call_output on a stream) is refused with 400; the first leg and the stateless replay stay well-formed',
  };
}

/** Which traces each failure mode touches. Scoped narrowly so the evidence stays readable. */
export const FAIL_MODE_TARGETS: Record<string, Array<{ scenario: string; trace: string }>> = {
  'fail-missing-events': [{ scenario: 'b', trace: 'b1-stream-text-full-events' }],
  'fail-bad-stream': [{ scenario: 'b', trace: 'b1-stream-text-full-events' }],
  'fail-no-tools': [{ scenario: 'c', trace: 'c1-single-tool-call' }],
  'fail-http': [{ scenario: 'a', trace: 'a1-non-stream-text' }],
  'fail-streaming-continuation': [{ scenario: 'd', trace: 'd1-stateful-continuation' }],
};

/**
 * Is this (scenario, trace) one of the traces the mode declares it touches?
 *
 * The gate exists because volume is not scope: `applyFailMode` used to be called
 * for *every* trace of every queue, and most transforms then decided for
 * themselves whether to fire — `fail-no-tools` rewrote any trace that carried a
 * forced tool call, `fail-http` rewrote all of them, and the streaming modes rewrote
 * every streaming trace in every scenario. A run that meant to break scenario c
 * therefore also broke scenario d's continuation leg, so the evidence a reader saw
 * was a contaminated mix of "the defect under test" and "other things this mode
 * happened to touch" (0.1.6, four-way audit: fault-injection pollution).
 *
 * Scope is now declared once, in `FAIL_MODE_TARGETS`, and enforced here: a trace
 * that is not on the list is served exactly as the fixture defines it.
 */
export function isFailModeTarget(mode: string, scenario: string, trace: string): boolean {
  const targets = FAIL_MODE_TARGETS[mode];
  if (!targets) return false;
  return targets.some((target) => target.scenario === scenario && target.trace === trace);
}

export function failModeNote(mode: string): string | null {
  const targets = FAIL_MODE_TARGETS[mode];
  if (!targets) return null;
  return `failure mode "${mode}" is injected into ${targets.map((target) => `${target.scenario}/${target.trace}`).join(', ')}; every other trace stays well-formed`;
}

/**
 * Apply a failure mode to one trace's response.
 *
 * The `target` argument is required on purpose: a caller cannot inject a defect
 * without naming which trace it is transforming, and a trace outside the mode's
 * declared list comes back untouched. The inner guards in the transforms stay —
 * they are a second gate, not the first one.
 */
export function applyFailMode(mode: string, config: MockConfig, target: { scenario: string; trace: string }): MockConfig {
  if (!isFailModeTarget(mode, target.scenario, target.trace)) return config;
  switch (mode) {
    case 'fail-missing-events':
      return applyMissingEvents(config);
    case 'fail-bad-stream':
      return applyBadStream(config);
    case 'fail-no-tools':
      return applyNoTools(config);
    case 'fail-http':
      return applyHttpFailure(config);
    case 'fail-streaming-continuation':
      return applyStreamingContinuationRefusal(config);
    default:
      return config;
  }
}
