import type { ScenarioId } from '../constants.js';
import type { Level } from '../types.js';

/**
 * The assertion registry.
 *
 * Every assertion the tool can emit lives here exactly once. Scenarios refer to
 * these ids; they never invent new ones inline. That is what makes the
 * documented policy in docs/assertion-policy.md a checkable claim instead of
 * prose: `checkRegistryIntegrity()` fails the test suite if a scenario uses an
 * id that is not declared here, or if a declared id is never used.
 */

export type CheckId =
  // --- scenario a: non-streaming text ---
  | 'A-HTTP-STATUS'
  | 'A-JSON-ENVELOPE'
  | 'A-RESPONSE-FIELDS'
  | 'A-OUTPUT-ITEM-TYPE'
  | 'A-TEXT-CONTENT-TYPE'
  | 'A-TEXT-NONTRAILING-WHITESPACE-OK'
  | 'A-EMPTY-OUTPUT'
  | 'A-REFUSAL-OUTPUT'
  | 'A-USAGE-PRESENT'
  | 'A-USAGE-OBJECT-SHAPE'
  | 'A-ITEM-ID-STABLE'
  // --- scenario b: streaming text ---
  | 'B-CONTENT-TYPE'
  | 'B-FIRST-EVENT-CREATED'
  | 'B-CREATED-EVENT-MISSING'
  | 'B-EVENT-NAME-FIELD'
  | 'B-AT-LEAST-ONE-OUTPUT-ITEM'
  | 'B-TERMINAL-SUCCESS'
  | 'B-DELTA-ASSEMBLY'
  | 'B-OUTPUT-ITEM-DONE'
  | 'B-TERMINAL-CONFLICT'
  | 'B-DONE-SENTINEL'
  | 'B-MULTI-BYTE-UTF8'
  | 'B-MULTILINE-DATA'
  | 'B-HEARTBEAT-TOLERATED'
  | 'B-INTERMEDIATE-EVENTS'
  | 'B-TERMINAL-FAILED-SHAPE'
  | 'B-TERMINAL-INCOMPLETE-SHAPE'
  | 'B-ERROR-EVENT-SHAPE'
  | 'B-TRUNCATED-STREAM'
  | 'B-EMPTY-STREAM'
  | 'B-DUPLICATE-EVENTS'
  | 'B-OUT-OF-ORDER-EVENTS'
  | 'B-UNKNOWN-EVENT-TOLERATED'
  | 'B-SEQ-INDEX-MONOTONIC'
  | 'B-TERMINAL-RESPONSE-ID'
  // --- scenario c: forced tool call ---
  | 'C-FUNCTION-CALL-ITEM'
  | 'C-TOOL-NAME'
  | 'C-CALL-ID-PRESENT'
  | 'C-ARGUMENTS-JSON'
  | 'C-ARGUMENTS-INCREMENTAL'
  | 'C-ARGUMENTS-AGREE'
  | 'C-MULTI-TOOL'
  | 'C-MISSING-CALL-ID'
  | 'C-INVALID-JSON-ARGS'
  | 'C-MISSING-TOOL-NAME'
  | 'C-PROTOCOL-VS-EXECUTION'
  | 'C-TERMINAL-STATE'
  // --- scenario d: tool round trip ---
  | 'D-STATEFUL-CONTINUE'
  | 'D-STATEFUL-CONSUMES-TOOL-OUTPUT'
  | 'D-STATEFUL-PREVIOUS-ID-ECHOED'
  | 'D-STATELESS-CONTINUE'
  | 'D-STATELESS-INPUT-ECHO'
  | 'D-TERMINAL-STATE'
  | 'D-HTTP-STATELESS-REPLAY'
  | 'D-AT-LEAST-ONE-CONTINUATION'
  | 'D-NO-FALSE-GLOBAL-FAILURE'
  // --- scenario e: error shapes ---
  | 'E-BAD-REQUEST-STATUS'
  | 'E-BAD-REQUEST-JSON-ERROR'
  | 'E-ERROR-OBJECT-SHAPE'
  | 'E-ERROR-MESSAGE-PRESENT'
  | 'E-AUTH-ERROR-CLASS'
  | 'E-RATE-LIMIT-ERROR-CLASS'
  | 'E-MODEL-NOT-FOUND-ERROR-CLASS'
  | 'E-ERROR-NOT-LEAKING-SECRETS'
  // --- synthetic: one per scenario that can fail before a response exists ---
  | 'B-HTTP-STATUS'
  | 'C-HTTP-STATUS'
  | 'D-HTTP-STATUS'
  | 'E-HTTP-STATUS';

export interface CheckDefinition {
  id: CheckId;
  /** Short name shown in the terminal table. */
  name: string;
  level: Level;
  /** What the assertion proves, in one sentence. */
  statement: string;
  /** What a passing result looks like. */
  expected: string;
  /** Remediation hint id from fixes.ts, when a failure has an obvious one. */
  fixId?: string;
  /** True for assertions that intentionally describe a *negative* path. */
  negative?: boolean;
}

export const CHECK_REGISTRY: Record<CheckId, CheckDefinition> = {
  'A-HTTP-STATUS': {
    id: 'A-HTTP-STATUS',
    name: 'non-stream HTTP 2xx',
    level: 'critical',
    statement: 'A plain (non-streaming) Responses request returns a 2xx status.',
    expected: 'HTTP 200',
    fixId: 'F-V1-RESPONSES-ROUTE',
  },
  'A-JSON-ENVELOPE': {
    id: 'A-JSON-ENVELOPE',
    name: 'JSON envelope',
    level: 'critical',
    statement: 'The body parses as JSON and carries the expected top-level envelope keys.',
    expected: 'JSON object with id/object/status',
    fixId: 'F-CHAT-COMPLETIONS-ONLY',
  },
  'A-RESPONSE-FIELDS': {
    id: 'A-RESPONSE-FIELDS',
    name: 'response fields',
    level: 'warning',
    statement: 'Optional envelope fields (model, created_at, usage) are present.',
    expected: 'model and created_at present',
  },
  'A-OUTPUT-ITEM-TYPE': {
    id: 'A-OUTPUT-ITEM-TYPE',
    name: 'output item shape',
    level: 'critical',
    statement: '`output` is an array whose items carry a recognised `type`.',
    expected: 'output[0].type is a known Responses item type',
    fixId: 'F-ITEM-TYPES-REWRITTEN',
  },
  'A-TEXT-CONTENT-TYPE': {
    id: 'A-TEXT-CONTENT-TYPE',
    name: 'message content type',
    level: 'critical',
    statement: 'A message item exposes content parts of type `output_text` with a string `text`.',
    expected: 'content[0].type === "output_text"',
    fixId: 'F-ITEM-TYPES-REWRITTEN',
  },
  'A-TEXT-NONTRAILING-WHITESPACE-OK': {
    id: 'A-TEXT-NONTRAILING-WHITESPACE-OK',
    name: 'text non-empty',
    level: 'warning',
    statement: 'The assistant text is non-empty after trimming.',
    expected: 'at least one non-whitespace character',
  },
  'A-EMPTY-OUTPUT': {
    id: 'A-EMPTY-OUTPUT',
    name: 'empty output detected',
    level: 'warning',
    statement: 'An intentionally empty answer is reported as empty instead of being treated as a hard failure.',
    expected: 'empty output produces a warning, not a critical failure',
  },
  'A-REFUSAL-OUTPUT': {
    id: 'A-REFUSAL-OUTPUT',
    name: 'refusal item recognised',
    level: 'warning',
    statement: 'A refusal message is recognised as a refusal rather than a protocol break.',
    expected: 'refusal detected and surfaced',
  },
  'A-USAGE-PRESENT': {
    id: 'A-USAGE-PRESENT',
    name: 'usage block',
    level: 'warning',
    statement: 'A `usage` block is returned.',
    expected: 'usage.input_tokens/output_tokens present',
    fixId: 'F-USAGE-MISSING',
  },
  'A-USAGE-OBJECT-SHAPE': {
    id: 'A-USAGE-OBJECT-SHAPE',
    name: 'usage object shape',
    level: 'critical',
    statement: 'When a `usage` block is present it has the shape Codex parses: an object whose `input_tokens`, `output_tokens` and `total_tokens` are numbers; optional per-modality details, when present, are objects. "No usage at all" is a warning under A-USAGE-PRESENT; a partial or mistyped usage breaks the whole completed event, so it is critical.',
    expected: 'usage is an object, input_tokens/output_tokens/total_tokens are numbers, details are objects or absent',
  },
  'A-ITEM-ID-STABLE': {
    id: 'A-ITEM-ID-STABLE',
    name: 'item ids present',
    level: 'warning',
    statement: 'Every output item carries a non-empty `id`.',
    expected: 'item.id is a non-empty string',
  },

  'B-CONTENT-TYPE': {
    id: 'B-CONTENT-TYPE',
    name: 'SSE content-type',
    level: 'critical',
    statement: 'The streaming response advertises `text/event-stream`.',
    expected: 'content-type: text/event-stream',
    fixId: 'F-SSE-BUFFERED',
  },
  'B-CREATED-EVENT-MISSING': {
    id: 'B-CREATED-EVENT-MISSING',
    name: 'response.created present',
    level: 'critical',
    statement: 'The stream carries a `response.created` event at all.',
    expected: 'response.created observed somewhere in the stream',
    fixId: 'F-CHAT-COMPLETIONS-ONLY',
  },
  'B-FIRST-EVENT-CREATED': {
    id: 'B-FIRST-EVENT-CREATED',
    name: 'response.created first',
    level: 'warning',
    statement: 'The first decoded frame is `response.created`. Position only: a stream that carries the event one frame later still speaks the dialect, so this is a metadata deviation — `B-CREATED-EVENT-MISSING` holds the critical claim that the event is there at all.',
    expected: 'first parsed frame is response.created',
    fixId: 'F-SSE-BUFFERED',
  },
  'B-EVENT-NAME-FIELD': {
    id: 'B-EVENT-NAME-FIELD',
    name: 'frames carry event: names',
    level: 'warning',
    statement: 'Every frame that carries data also carries an `event:` field, so a client can dispatch on the SSE event name rather than on the payload type.',
    expected: 'event: field present on every data frame',
    fixId: 'F-SSE-BUFFERED',
  },
  'B-AT-LEAST-ONE-OUTPUT-ITEM': {
    id: 'B-AT-LEAST-ONE-OUTPUT-ITEM',
    name: 'output item streamed',
    level: 'critical',
    statement: 'At least one output item is announced during the stream.',
    expected: 'response.output_item.added observed',
    fixId: 'F-OUTPUT-ITEM-DROPPED',
  },
  'B-TERMINAL-SUCCESS': {
    id: 'B-TERMINAL-SUCCESS',
    name: 'terminal response.completed',
    level: 'critical',
    statement: 'The stream ends with a successful terminal event.',
    expected: 'response.completed after at least one output item',
    fixId: 'F-TERMINAL-EVENT-MISSING',
  },
  'B-DELTA-ASSEMBLY': {
    id: 'B-DELTA-ASSEMBLY',
    name: 'deltas assemble',
    level: 'critical',
    statement: 'Concatenated deltas equal the text reported by the terminal event.',
    expected: 'delta assembly === final output text',
    fixId: 'F-SSE-BUFFERED',
  },
  'B-OUTPUT-ITEM-DONE': {
    id: 'B-OUTPUT-ITEM-DONE',
    name: 'output item lifecycle',
    level: 'critical',
    statement:
      'Each output item is announced with `response.output_item.added`, closed with `response.output_item.done` exactly once, receives no delta after its `done`, and is closed before `response.completed`. Codex builds its continuation cache and dispatches tool calls from `output_item.done`; a missing, duplicated or out-of-order close silently loses the item.',
    expected: 'added → (deltas) → done exactly once → no later deltas → completed last',
    fixId: 'F-OUTPUT-ITEM-DROPPED',
  },
  'B-TERMINAL-CONFLICT': {
    id: 'B-TERMINAL-CONFLICT',
    name: 'single terminal event',
    level: 'warning',
    statement: 'The stream ends with exactly one terminal event; a second, different terminal event is a conflict.',
    expected: 'one terminal event: response.completed, response.failed, response.incomplete or error',
    fixId: 'F-FAILED-TREATED-AS-SUCCESS',
  },
  'B-DONE-SENTINEL': {
    id: 'B-DONE-SENTINEL',
    name: '[DONE] tolerated',
    level: 'warning',
    statement: 'A trailing `[DONE]` sentinel is tolerated when present.',
    expected: 'sentinel recognised and not treated as an error',
  },
  'B-MULTI-BYTE-UTF8': {
    id: 'B-MULTI-BYTE-UTF8',
    name: 'UTF-8 across chunks',
    level: 'critical',
    statement: 'Multi-byte UTF-8 characters split across chunk boundaries are reassembled intact.',
    expected: 'no U+FFFD replacement characters',
    fixId: 'F-SSE-BUFFERED',
  },
  'B-MULTILINE-DATA': {
    id: 'B-MULTILINE-DATA',
    name: 'multi-line data join',
    level: 'warning',
    statement: 'Multiple `data:` lines in one frame are joined with a newline.',
    expected: 'data lines joined with "\n"',
  },
  'B-HEARTBEAT-TOLERATED': {
    id: 'B-HEARTBEAT-TOLERATED',
    name: 'comment heartbeats',
    level: 'warning',
    statement: 'Comment-only heartbeat frames are ignored without breaking parsing.',
    expected: 'comment frames produce no event',
  },
  'B-INTERMEDIATE-EVENTS': {
    id: 'B-INTERMEDIATE-EVENTS',
    name: 'intermediate events',
    level: 'warning',
    statement: 'Optional intermediate events (content_part.*, output_text.done) are present.',
    expected: 'at least one optional intermediate event',
  },
  'B-TERMINAL-FAILED-SHAPE': {
    id: 'B-TERMINAL-FAILED-SHAPE',
    name: 'response.failed shape',
    level: 'critical',
    statement: 'A `response.failed` terminal event is parsed and classified as a failure, not a success.',
    expected: 'failed terminal detected with an error payload',
    fixId: 'F-FAILED-TREATED-AS-SUCCESS',
  },
  'B-TERMINAL-INCOMPLETE-SHAPE': {
    id: 'B-TERMINAL-INCOMPLETE-SHAPE',
    name: 'response.incomplete shape',
    level: 'critical',
    statement: 'A `response.incomplete` terminal event is classified as a failure.',
    expected: 'incomplete terminal detected',
    fixId: 'F-FAILED-TREATED-AS-SUCCESS',
  },
  'B-ERROR-EVENT-SHAPE': {
    id: 'B-ERROR-EVENT-SHAPE',
    name: 'error event shape',
    level: 'critical',
    statement: 'A mid-stream `error` event is recognised as a failure.',
    expected: 'error event detected',
    fixId: 'F-FAILED-TREATED-AS-SUCCESS',
  },
  'B-TRUNCATED-STREAM': {
    id: 'B-TRUNCATED-STREAM',
    name: 'truncated stream detected',
    level: 'critical',
    statement: 'A stream that dies without a terminal event is reported as truncated.',
    expected: 'missing terminal classified as failure',
    fixId: 'F-TERMINAL-EVENT-MISSING',
  },
  'B-EMPTY-STREAM': {
    id: 'B-EMPTY-STREAM',
    name: 'empty stream detected',
    level: 'critical',
    statement: 'A stream with zero frames is reported as empty rather than successful.',
    expected: 'empty stream classified as failure',
    fixId: 'F-TERMINAL-EVENT-MISSING',
  },
  'B-DUPLICATE-EVENTS': {
    id: 'B-DUPLICATE-EVENTS',
    name: 'duplicate events flagged',
    level: 'warning',
    statement: 'Repeated identical events are surfaced as a warning.',
    expected: 'duplicates counted and reported',
  },
  'B-OUT-OF-ORDER-EVENTS': {
    id: 'B-OUT-OF-ORDER-EVENTS',
    name: 'out-of-order flagged',
    level: 'warning',
    statement: 'A terminal event that arrives before its output item is surfaced as a warning.',
    expected: 'ordering anomaly reported',
  },
  'B-UNKNOWN-EVENT-TOLERATED': {
    id: 'B-UNKNOWN-EVENT-TOLERATED',
    name: 'unknown events tolerated',
    level: 'warning',
    statement: 'Unknown event names are ignored instead of aborting the parse.',
    expected: 'unknown event types do not break the stream',
  },
  'B-SEQ-INDEX-MONOTONIC': {
    id: 'B-SEQ-INDEX-MONOTONIC',
    name: 'sequence_number monotonic',
    level: 'warning',
    statement: '`sequence_number` is non-decreasing when the server emits it.',
    expected: 'monotonic sequence_number',
  },
  'B-TERMINAL-RESPONSE-ID': {
    id: 'B-TERMINAL-RESPONSE-ID',
    name: 'terminal response id present',
    level: 'critical',
    statement:
      'The terminal envelope carries `response.id` as a non-empty string — on a normal completion, a tool-call turn, a failed, cancelled or incomplete turn, and on any terminal that arrives before an interruption. Codex parses `ResponseCompleted { id: String }`; a missing or mistyped id fails the parse and the stream dies even though the answer arrived.',
    expected: 'terminal event response.id is a non-empty string',
    fixId: 'F-TERMINAL-EVENT-MISSING',
  },

  'C-FUNCTION-CALL-ITEM': {
    id: 'C-FUNCTION-CALL-ITEM',
    name: 'function_call item closed',
    level: 'critical',
    statement:
      'A forced tool call produces a `function_call` output item that is closed with `response.output_item.done` carrying a completed status, a name, a call_id and JSON arguments — not merely announced with `output_item.added`, and not an assistant message with output text. The done item is what Codex dispatches on.',
    expected: 'output_item.done item of type function_call, status completed, name/call_id/arguments present; not an output_text message',
    fixId: 'F-TOOL-PARSER-DISABLED',
  },
  'C-TOOL-NAME': {
    id: 'C-TOOL-NAME',
    name: 'tool name present',
    level: 'critical',
    statement: 'The function_call item names the requested tool.',
    expected: 'name === the tool forced by the fixture',
    fixId: 'F-TOOL-PARSER-DISABLED',
  },
  'C-CALL-ID-PRESENT': {
    id: 'C-CALL-ID-PRESENT',
    name: 'call_id present',
    level: 'critical',
    statement: 'The function_call item carries a call_id.',
    expected: 'non-empty call_id string',
    fixId: 'F-CALL-ID-LOST',
  },
  'C-ARGUMENTS-JSON': {
    id: 'C-ARGUMENTS-JSON',
    name: 'arguments parse as JSON',
    level: 'critical',
    statement: 'Assembled arguments parse as JSON once the stream is finished.',
    expected: 'JSON.parse(arguments) succeeds',
    fixId: 'F-ARGUMENTS-NOT-ASSEMBLED',
  },
  'C-ARGUMENTS-INCREMENTAL': {
    id: 'C-ARGUMENTS-INCREMENTAL',
    name: 'argument deltas assembled',
    level: 'critical',
    statement: 'Arguments arriving as deltas are concatenated, not overwritten.',
    expected: 'assembled === concatenation of deltas',
    fixId: 'F-ARGUMENTS-NOT-ASSEMBLED',
  },
  'C-ARGUMENTS-AGREE': {
    id: 'C-ARGUMENTS-AGREE',
    name: 'annotated arguments agree',
    level: 'warning',
    statement: 'When the gateway both streams argument deltas and annotates `arguments.done`, the two carry the same text.',
    expected: 'annotated arguments === assembled deltas (differing lengths are reported without quoting the payload)',
    fixId: 'F-ARGUMENTS-NOT-ASSEMBLED',
  },
  'C-MULTI-TOOL': {
    id: 'C-MULTI-TOOL',
    name: 'parallel tool calls',
    level: 'warning',
    statement: 'Two distinct tool calls in one response are both surfaced.',
    expected: 'two function_call items with distinct call_ids',
  },
  'C-MISSING-CALL-ID': {
    id: 'C-MISSING-CALL-ID',
    name: 'missing call_id detected',
    level: 'critical',
    statement: 'A function_call without call_id is reported as a failure, not silently accepted.',
    expected: 'detected as protocol failure',
    fixId: 'F-CALL-ID-LOST',
  },
  'C-INVALID-JSON-ARGS': {
    id: 'C-INVALID-JSON-ARGS',
    name: 'invalid JSON args detected',
    level: 'critical',
    statement: 'Truncated or malformed argument JSON is reported as a failure.',
    expected: 'JSON parse error surfaced',
    fixId: 'F-ARGUMENTS-NOT-ASSEMBLED',
  },
  'C-MISSING-TOOL-NAME': {
    id: 'C-MISSING-TOOL-NAME',
    name: 'missing tool name detected',
    level: 'critical',
    statement: 'A function_call without a name is reported as a failure.',
    expected: 'detected as protocol failure',
    fixId: 'F-TOOL-PARSER-DISABLED',
  },
  'C-PROTOCOL-VS-EXECUTION': {
    id: 'C-PROTOCOL-VS-EXECUTION',
    name: 'protocol vs execution split',
    level: 'warning',
    statement: 'A well-formed tool call is a protocol PASS even though the tool itself was never executed.',
    expected: 'report states that tool execution was not performed',
  },
  'C-TERMINAL-STATE': {
    id: 'C-TERMINAL-STATE',
    name: 'successful terminal event',
    level: 'critical',
    statement: 'The forced-tool-call stream ended in a successful terminal event, not in response.failed, response.incomplete or an error event.',
    expected: 'the stream ends in response.completed',
    fixId: 'F-FAILED-TREATED-AS-SUCCESS',
  },

  /*
   * The two continuation styles are alternatives, not requirements: a gateway
   * that supports only one of them still runs tool-using sessions, and a report
   * that failed the whole endpoint over the unsupported half would be the exact
   * false generalisation `D-NO-FALSE-GLOBAL-FAILURE` exists to forbid. So each
   * style's own assertions are warnings — a failing leg is still reported, in
   * its own mode — and `D-AT-LEAST-ONE-CONTINUATION` carries the critical
   * weight when both styles fail.
   */
  'D-STATEFUL-CONTINUE': {
    id: 'D-STATEFUL-CONTINUE',
    name: 'streaming previous_response_id continuation',
    /*
     * 0.2.1: HTTP continuation in Codex is always a full input replay with
     * `store: false`; `previous_response_id` belongs to a stateful WebSocket
     * session (custom providers opt in). Over HTTP the field is stripped at the
     * request boundary, so this leg is a warning and NOT-APPLICABLE in the HTTP
     * scenario; the critical HTTP claim is D-HTTP-STATELESS-REPLAY.
     */
    level: 'warning',
    statement: 'For gateways that implement the stateful shape, a streaming request carrying `previous_response_id` plus the `function_call_output` is accepted with a second turn. HTTP requests from Codex never carry the field (it is stripped at the request boundary); the stateful shape is the WebSocket continuation, not the HTTP one.',
    expected: '2xx on a stateful streaming continuation, and a second assistant answer',
    fixId: 'F-PREVIOUS-RESPONSE-ID-UNAVAILABLE',
  },
  'D-STATEFUL-CONSUMES-TOOL-OUTPUT': {
    id: 'D-STATEFUL-CONSUMES-TOOL-OUTPUT',
    name: 'tool output consumed (stateful continuation)',
    level: 'warning',
    statement: 'A stateful continuation actually consumed the function_call_output, not just accepted the request.',
    expected: 'request echoes the tool output and the response answers it',
    fixId: 'F-FUNCTION-CALL-OUTPUT-DROPPED',
  },
  'D-STATEFUL-PREVIOUS-ID-ECHOED': {
    id: 'D-STATEFUL-PREVIOUS-ID-ECHOED',
    name: 'previous_response_id echoed',
    level: 'warning',
    statement: 'A stateful continuation response echoes which previous response it continued.',
    expected: 'previous_response_id reflected in the response',
  },
  'D-STATELESS-CONTINUE': {
    id: 'D-STATELESS-CONTINUE',
    name: 'stateless input array',
    level: 'warning',
    statement: 'Replaying the full input array (function_call + function_call_output) works without stored state, and the turn ends in a successful terminal event.',
    expected: '2xx, a second assistant answer, and a successful terminal event',
    fixId: 'F-FUNCTION-CALL-OUTPUT-DROPPED',
  },
  'D-TERMINAL-STATE': {
    id: 'D-TERMINAL-STATE',
    name: 'successful terminal event',
    level: 'critical',
    statement: 'Every continuation leg of the tool round trip ended in a successful terminal event, not in response.failed, response.incomplete or an error event.',
    expected: 'the stream ends in response.completed',
    fixId: 'F-FAILED-TREATED-AS-SUCCESS',
  },
  'D-STATELESS-INPUT-ECHO': {
    id: 'D-STATELESS-INPUT-ECHO',
    name: 'stateless linkage intact',
    level: 'warning',
    statement: 'In stateless mode the function_call_output keeps the original call_id and is consumed.',
    expected: 'call_id preserved end to end',
    fixId: 'F-CALL-ID-LOST',
  },
  'D-HTTP-STATELESS-REPLAY': {
    id: 'D-HTTP-STATELESS-REPLAY',
    name: 'HTTP replay is complete and ordered',
    level: 'critical',
    statement:
      'Every HTTP continuation leg (streaming and non-streaming) is a complete, ordered replay of the conversation with `store: false` and no `previous_response_id` on the wire: system instructions, the user turn, the assistant message, the function_call and the function_call_output with the real ids this run created, plus a further user turn — in that order. This is the continuation shape Codex actually sends to a custom provider.',
    expected: 'store:false, previous_response_id absent, instructions before input, user → assistant → function_call → function_call_output → user, real ids',
    fixId: 'F-PREVIOUS-RESPONSE-ID-UNAVAILABLE',
  },
  'D-AT-LEAST-ONE-CONTINUATION': {
    id: 'D-AT-LEAST-ONE-CONTINUATION',
    name: 'one continuation works',
    level: 'critical',
    statement: 'At least one continuation mode works, so tool-using sessions are not declared dead.',
    expected: 'stateful OR stateless continuation passes',
  },
  'D-NO-FALSE-GLOBAL-FAILURE': {
    id: 'D-NO-FALSE-GLOBAL-FAILURE',
    name: 'no false global failure',
    level: 'critical',
    statement: 'A failure of one continuation mode is not generalised into "all tool workflows are broken".',
    expected: 'per-mode results reported separately',
  },

  'E-BAD-REQUEST-STATUS': {
    id: 'E-BAD-REQUEST-STATUS',
    name: 'bad request status',
    level: 'warning',
    statement: 'A deliberately invalid request is rejected with a 4xx status.',
    expected: 'HTTP 400-499',
    fixId: 'F-ERROR-SHAPE-INCONSISTENT',
  },
  'E-BAD-REQUEST-JSON-ERROR': {
    id: 'E-BAD-REQUEST-JSON-ERROR',
    name: 'error body is JSON',
    level: 'warning',
    statement: 'The error body is JSON.',
    expected: 'content-type json and a parseable body',
    fixId: 'F-ERROR-SHAPE-INCONSISTENT',
  },
  'E-ERROR-OBJECT-SHAPE': {
    id: 'E-ERROR-OBJECT-SHAPE',
    name: 'error object shape',
    level: 'warning',
    statement: 'The JSON error carries an `error` object with `message` and `type`/`code`.',
    expected: '{"error":{"message":...,"type":...}}',
    fixId: 'F-ERROR-SHAPE-INCONSISTENT',
  },
  'E-ERROR-MESSAGE-PRESENT': {
    id: 'E-ERROR-MESSAGE-PRESENT',
    name: 'error message present',
    level: 'warning',
    statement: 'The error carries a human-readable message.',
    expected: 'non-empty error.message',
  },
  'E-AUTH-ERROR-CLASS': {
    id: 'E-AUTH-ERROR-CLASS',
    name: 'auth error classified',
    level: 'warning',
    statement: 'An authentication failure is classified as an auth error rather than a protocol break.',
    expected: '401/403 classified as auth',
    fixId: 'F-AUTH-CLASSIFICATION',
  },
  'E-RATE-LIMIT-ERROR-CLASS': {
    id: 'E-RATE-LIMIT-ERROR-CLASS',
    name: 'rate limit classified',
    level: 'warning',
    statement: 'A 429 is classified as rate limiting, not as an incompatibility.',
    expected: '429 classified as rate-limit',
    fixId: 'F-AUTH-CLASSIFICATION',
  },
  'E-MODEL-NOT-FOUND-ERROR-CLASS': {
    id: 'E-MODEL-NOT-FOUND-ERROR-CLASS',
    name: 'model error classified',
    level: 'warning',
    statement: 'A model-not-found response is classified separately from a routing failure.',
    expected: '404 with a model-related message classified as model-not-found',
    fixId: 'F-MODEL-ROUTING',
  },
  'E-ERROR-NOT-LEAKING-SECRETS': {
    id: 'E-ERROR-NOT-LEAKING-SECRETS',
    name: 'errors do not leak secrets',
    level: 'critical',
    statement: 'Error bodies never echo the API key or Authorization header back to the caller.',
    expected: 'no key material in the error body',
    fixId: 'F-ERROR-LEAKS-KEY',
  },
  /*
   * Synthetic transport failures. A scenario that never received a response
   * cannot run any of its own checks, so it reports exactly one assertion
   * instead: the request itself never came back. `transportFailureId()` builds
   * these ids and src/scenarios.ts looks the definition up here, so this path
   * cannot invent an id the catalogue does not list — which is how four of them
   * (`B-`, `C-`, `D-` and `E-HTTP-STATUS`) went missing from real reports while
   * every mock run stayed clean.
   *
   * Since 0.1.3 the same ids also carry each scenario's real precondition
   * (scenario `a` already had a 2xx check of its own; `e` keeps its own
   * expectation-based semantics because it is the scenario that requests error
   * answers). The two uses agree on what the id means — the request came back
   * with a status the scenario can read — so a non-2xx answer fails the id and
   * the content assertions behind it are not entered at all.
   */
  'B-HTTP-STATUS': {
    id: 'B-HTTP-STATUS',
    name: 'streaming HTTP 2xx',
    level: 'critical',
    statement: 'Every streaming transcript in scenario b was answered with a 2xx status, the only answer its content assertions can read.',
    expected: 'HTTP 200 for each transcript',
    fixId: 'F-ENDPOINT-BASE-URL',
  },
  'C-HTTP-STATUS': {
    id: 'C-HTTP-STATUS',
    name: 'tool-call HTTP 2xx',
    level: 'critical',
    statement: 'Every forced-tool-call request was answered with a 2xx status, the only answer its content assertions can read.',
    expected: 'HTTP 200 for each request',
    fixId: 'F-ENDPOINT-BASE-URL',
  },
  'D-HTTP-STATUS': {
    id: 'D-HTTP-STATUS',
    name: 'round-trip HTTP 2xx',
    level: 'critical',
    statement: 'Every request of the tool round trip was answered with a 2xx status, the only answer its content assertions can read.',
    expected: 'HTTP 200 for each leg',
    fixId: 'F-ENDPOINT-BASE-URL',
  },
  'E-HTTP-STATUS': {
    id: 'E-HTTP-STATUS',
    name: 'transport reachable',
    level: 'critical',
    statement: 'The error-shape scenario managed to send its request and received a response to inspect.',
    expected: 'the scenario can send its request',
    fixId: 'F-ENDPOINT-BASE-URL',
  },
};

/**
 * The id a scenario reports when it could not get a response at all.
 *
 * The mapping lives here rather than in the scenario code so that what the
 * scenario emits is a value this file declares. Scenario `a` has a real
 * `A-HTTP-STATUS` check of its own, and the four others get a synthetic one —
 * the four that used to be built as a template literal nobody had registered.
 */
const TRANSPORT_FAILURE_IDS = {
  a: 'A-HTTP-STATUS',
  b: 'B-HTTP-STATUS',
  c: 'C-HTTP-STATUS',
  d: 'D-HTTP-STATUS',
  e: 'E-HTTP-STATUS',
} as const satisfies Record<ScenarioId, CheckId>;

export function transportFailureId(scenario: ScenarioId): CheckId {
  return TRANSPORT_FAILURE_IDS[scenario];
}

export const ALL_CHECK_IDS = Object.keys(CHECK_REGISTRY) as CheckId[];

export function checkDefinition(id: CheckId): CheckDefinition {
  return CHECK_REGISTRY[id];
}

export function checksFor(scenario: string): CheckDefinition[] {
  return ALL_CHECK_IDS.map((id) => CHECK_REGISTRY[id]).filter((def) => def.id.startsWith(`${scenario.toUpperCase()}-`));
}
