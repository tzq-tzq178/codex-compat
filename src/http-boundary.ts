/**
 * The HTTP request boundary.
 *
 * Codex talks to a custom provider over plain HTTP with `store: false` on every
 * request and never sends `previous_response_id` there: an HTTP gateway has no
 * server-side conversation to continue from, so continuity is a full replay of
 * the input array (system, user, assistant, tool call, tool result, ...). The
 * incremental `previous_response_id` form belongs to a stateful WebSocket
 * session, which a custom provider gets only when it opts in.
 *
 * Everything the tool sends over HTTP passes through `enforceHttpBoundary()`
 * exactly once, right before serialization in the runner. Scenarios build
 * their request bodies through the same function, so what a report claims was
 * on the wire is what was on the wire.
 */

/**
 * Fields that name server-side state and therefore have no meaning over a
 * stateless HTTP request. A non-null value is removed; an explicit `null` is
 * left alone (it already says "no previous response").
 */
export const HTTP_BOUNDARY_FORBIDDEN_FIELDS = ['previous_response_id'] as const;

export interface HttpBoundaryResult {
  /** The body after the boundary rules were applied. */
  body: unknown;
  /** Forbidden fields that carried a non-null value and were removed. */
  stripped: string[];
  /** True when the boundary set `store: false` on an object body. */
  storeForced: boolean;
}

/**
 * Apply the HTTP boundary rules to a request body.
 *
 * Only object bodies are touched; strings, arrays and `undefined` are returned
 * unchanged so the function is safe to call from wherever a body is built.
 */
export function enforceHttpBoundary(input: unknown): HttpBoundaryResult {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { body: input, stripped: [], storeForced: false };
  }
  const body: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  const stripped: string[] = [];
  for (const field of HTTP_BOUNDARY_FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field) && body[field] !== null) {
      delete body[field];
      stripped.push(field);
    }
  }
  const alreadyFalse = body['store'] === false;
  body['store'] = false;
  return { body, stripped, storeForced: !alreadyFalse };
}
