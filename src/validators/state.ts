import type { SseFrame } from '../types.js';
import { OPTIONAL_INTERMEDIATE_EVENT_TYPES, TERMINAL_EVENT_TYPES, isKnownEventType, safeJsonParse } from './schemas.js';

/**
 * The event state machine.
 *
 * It answers one question per stream: "did this look like a *Responses* stream,
 * or like something that merely happens to be SSE?" It deliberately does not
 * know about assertion ids — scenarios read these facts and turn them into
 * assertions. That split is what keeps a single happy path from becoming the
 * only legal sequence.
 */

export interface DecodedEvent {
  index: number;
  /** Event name: explicit `event:` field wins, otherwise payload `type`. */
  type: string;
  /** True when the payload carried a usable `type` field. */
  hasPayloadType: boolean;
  /** True when the frame had an explicit `event:` field. */
  hasEventField: boolean;
  raw: string;
  payload?: Record<string, unknown>;
  /** Where the type came from, for evidence strings. */
  source: 'event-field' | 'payload-type' | 'unknown';
}

export interface ToolCallAccumulator {
  /** Index of the output item slot this call was added to. */
  outputIndex: number;
  itemId?: string;
  callId?: string;
  name?: string;
  /** Concatenated argument deltas. */
  argsText: string;
  /** Number of argument delta events observed for this call. */
  deltaCount: number;
  /** The `arguments` string as delivered in output_item.added, if any. */
  initialArgs?: string;
  item: Record<string, unknown>;
  /** True when the item was received complete with no deltas at all. */
  completeWithoutDeltas: boolean;
  /** Set when the call never named a tool. */
  missingName: boolean;
  /** Set when the call never carried a call_id. */
  missingCallId: boolean;
  /** JSON.parse result over the assembled args. */
  parsedArgs?: { ok: true; value: unknown } | { ok: false; error: string };
}

export interface TerminalOutcome {
  type: string;
  status?: string;
  errorMessage?: string;
  errorType?: string;
  incompleteReason?: string;
  /** Text reported by the terminal envelope, when present. */
  outputText?: string;
  raw: string;
}

export interface StreamFacts {
  frames: number;
  decoded: DecodedEvent[];
  /** Event types in order. */
  types: string[];
  createdSeen: boolean;
  createdIsFirstDecoded: boolean;
  /** Index of the first decoded event, for the "created first" check. */
  firstType: string | null;
  outputItemAddedCount: number;
  outputItemTypes: string[];
  textDeltas: string[];
  textDeltaCount: number;
  /** Text reconstructed by concatenating deltas. */
  assembledText: string;
  /** Text reported by response.completed / output_text.done, when present. */
  reportedText: string | null;
  intermediateEventsSeen: string[];
  unknownEventTypes: string[];
  duplicates: string[];
  /** Terminal event type, null when the stream died before one arrived. */
  terminal: TerminalOutcome | null;
  /** True only for response.completed. */
  terminalSuccess: boolean;
  terminated: boolean;
  truncated: boolean;
  empty: boolean;
  doneSentinelSeen: boolean;
  commentFrames: number;
  multilineDataFrames: number;
  sequenceNumberIssues: string[];
  reasoningItems: number;
  toolCalls: ToolCallAccumulator[];
  /** Warnings the machine itself raises (ordering, duplicates, unknown types). */
  anomalies: string[];
  /** Frames that could not be decoded as JSON at all. */
  undecodableFrames: number[];
  /** Any U+FFFD in decoded text means a chunk boundary broke a character. */
  replacementCharacters: number;
}

/** Pure function: frames in, facts out. Easy to unit test with hand-written frames. */
export function analyzeStream(frames: SseFrame[]): StreamFacts {
  const decoded: DecodedEvent[] = [];
  const undecodableFrames: number[] = [];

  for (const frame of frames) {
    if (frame.data === '' || frame.data === '[DONE]') continue;
    const payload = safeJsonParse(frame.data);
    let type: string | undefined = frame.event;
    let source: DecodedEvent['source'] = frame.event ? 'event-field' : 'unknown';
    let record: Record<string, unknown> | undefined;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      record = payload as Record<string, unknown>;
      const payloadType = typeof record.type === 'string' ? (record.type as string) : undefined;
      if (!type && payloadType) {
        type = payloadType;
        source = 'payload-type';
      }
    } else if (payload === undefined) {
      undecodableFrames.push(frame.index);
    }
    if (!type) {
      // Nothing names this event; keep it as an unknown so it is visible.
      type = 'unknown';
      source = 'unknown';
    }
    const event: DecodedEvent = {
      index: frame.index,
      type,
      hasPayloadType: Boolean(record && typeof record.type === 'string'),
      hasEventField: Boolean(frame.event),
      raw: frame.raw,
      source,
    };
    if (record) event.payload = record;
    decoded.push(event);
  }

  const types = decoded.map((event) => event.type);
  const createdIndex = types.indexOf('response.created');
  const textDeltas: string[] = [];
  const outputItemTypes: string[] = [];
  const intermediateEventsSeen: string[] = [];
  const unknownEventTypes: string[] = [];
  const duplicates: string[] = [];
  const sequenceNumberIssues: string[] = [];
  const anomalies: string[] = [];
  const toolByKey = new Map<string, ToolCallAccumulator>();
  const toolOrder: ToolCallAccumulator[] = [];
  const seenTypes = new Map<string, number>();
  let terminal: TerminalOutcome | null = null;
  let reportedText: string | null = null;
  let outputItemAddedCount = 0;
  let outputItemDoneCount = 0;
  let reasoningItems = 0;
  let lastSequenceNumber: number | null = null;
  let terminalIndex = -1;
  let replacementCharacters = 0;

  const itemByOutputIndex = new Map<number, ToolCallAccumulator>();

  for (const event of decoded) {
    const prev = seenTypes.get(event.type) ?? 0;
    seenTypes.set(event.type, prev + 1);
    if (
      prev > 0 &&
      event.type !== 'response.output_text.delta' &&
      event.type !== 'response.function_call_arguments.delta' &&
      event.type !== 'response.refusal.delta' &&
      !event.type.startsWith('response.reasoning')
    ) {
      duplicates.push(`${event.type} x${prev + 1}`);
      anomalies.push(`duplicate event ${event.type} (occurrence ${prev + 1})`);
    }

    const seq = typeof event.payload?.sequence_number === 'number' ? (event.payload.sequence_number as number) : null;
    if (seq !== null) {
      if (lastSequenceNumber !== null && seq < lastSequenceNumber) {
        sequenceNumberIssues.push(`sequence_number went backwards: ${lastSequenceNumber} -> ${seq} at event ${event.index}`);
      }
      lastSequenceNumber = seq;
    }

    if (!event.payload) {
      if (event.type !== 'unknown') unknownEventTypes.push(`${event.type} (undecodable payload)`);
      continue;
    }

    if (isKnownEventType(event.type) === false) {
      unknownEventTypes.push(event.type);
      continue;
    }
    if (OPTIONAL_INTERMEDIATE_EVENT_TYPES.has(event.type)) intermediateEventsSeen.push(event.type);

    switch (event.type) {
      case 'response.created': {
        break;
      }
      case 'response.output_item.added': {
        outputItemAddedCount += 1;
        const item = asRecord(event.payload.item);
        const itemType = typeof item?.type === 'string' ? (item.type as string) : 'unknown';
        outputItemTypes.push(itemType);
        if (itemType === 'function_call' && item) {
          const acc = makeToolAccumulator(event.index, item);
          toolOrder.push(acc);
          if (typeof event.payload.output_index === 'number') itemByOutputIndex.set(event.payload.output_index as number, acc);
          else itemByOutputIndex.set(acc.outputIndex, acc);
          if (typeof item.id === 'string') toolByKey.set(item.id, acc);
          toolByKey.set(acc.itemId ?? `#${event.index}`, acc);
        }
        if (itemType === 'reasoning') reasoningItems += 1;
        break;
      }
      case 'response.output_item.done': {
        outputItemDoneCount += 1;
        const item = asRecord(event.payload.item);
        const itemType = typeof item?.type === 'string' ? (item.type as string) : 'unknown';
        if ((itemType === 'function_call' || itemType === 'message') && !outputItemTypes.includes(itemType)) {
          outputItemTypes.push(itemType);
        }
        if (itemType === 'function_call' && item) {
          // A complete item may arrive only in the `done` event.
          const acc = findOrCreateToolCall(item, event);
          if (acc) {
            if (typeof item.name === 'string' && !acc.name) acc.name = item.name;
            if (typeof item.call_id === 'string' && !acc.callId) acc.callId = item.call_id;
            if (typeof item.arguments === 'string') {
              if (acc.deltaCount === 0 && acc.argsText === '') acc.initialArgs = item.arguments;
            }
          }
        }
        if (itemType === 'message' && item) {
          const text = extractMessageText(item);
          if (text !== null && reportedText === null) reportedText = text;
        }
        break;
      }
      case 'response.output_text.delta': {
        const delta = typeof event.payload.delta === 'string' ? (event.payload.delta as string) : '';
        if (delta.includes('\uFFFD')) replacementCharacters += 1;
        textDeltas.push(delta);
        break;
      }
      case 'response.output_text.done': {
        if (typeof event.payload.text === 'string') reportedText = event.payload.text as string;
        break;
      }
      case 'response.function_call_arguments.delta': {
        const acc = resolveToolCall(event.payload, itemByOutputIndex, toolOrder);
        const delta = typeof event.payload.delta === 'string' ? (event.payload.delta as string) : '';
        if (delta.includes('\uFFFD')) replacementCharacters += 1;
        if (acc) {
          acc.argsText += delta;
          acc.deltaCount += 1;
        } else {
          anomalies.push(`argument delta at event ${event.index} could not be matched to a function_call item`);
        }
        break;
      }
      case 'response.function_call_arguments.done': {
        const acc = resolveToolCall(event.payload, itemByOutputIndex, toolOrder);
        if (acc) {
          if (typeof event.payload.arguments === 'string') {
            const finalArgs = event.payload.arguments as string;
            if (acc.deltaCount === 0) acc.initialArgs = finalArgs;
            else if (finalArgs.length > acc.argsText.length) {
              anomalies.push('arguments.done carried more data than the deltas assembled');
            }
          }
          if (typeof event.payload.name === 'string' && !acc.name) acc.name = event.payload.name as string;
          if (typeof event.payload.call_id === 'string' && !acc.callId) acc.callId = event.payload.call_id as string;
        }
        break;
      }
      case 'response.completed':
      case 'response.failed':
      case 'response.incomplete': {
        terminalIndex = event.index;
        const response = asRecord(event.payload.response);
        reportedText = reportedText ?? (response ? extractOutputText(response) : null);
        terminal = {
          type: event.type,
          raw: event.raw,
        };
        if (response && typeof response.status === 'string') terminal.status = response.status;
        const error = asRecord(response?.error) ?? asRecord(event.payload.error);
        if (error) {
          if (typeof error.message === 'string') terminal.errorMessage = error.message;
          if (typeof error.type === 'string') terminal.errorType = error.type;
        }
        const incomplete = asRecord(response?.incomplete_details);
        if (incomplete && typeof incomplete.reason === 'string') terminal.incompleteReason = incomplete.reason;
        if (reportedText !== null) terminal.outputText = reportedText;
        break;
      }
      case 'error': {
        terminalIndex = event.index;
        const message = typeof event.payload.message === 'string' ? (event.payload.message as string) : undefined;
        const code = typeof event.payload.code === 'string' ? (event.payload.code as string) : undefined;
        terminal = { type: 'error', raw: event.raw };
        if (message) terminal.errorMessage = message;
        if (code) terminal.errorType = code;
        break;
      }
      default:
        break;
    }
  }

  for (const acc of toolOrder) {
    acc.completeWithoutDeltas = acc.deltaCount === 0;
  }

  const assembledText = textDeltas.join('');
  const terminated = terminal !== null;
  const empty = decoded.length === 0;

  // Ordering: a terminal event that arrives before any output item is odd but
  // survivable; one that arrives before response.created is not.
  if (terminalIndex >= 0 && createdIndex >= 0 && terminalIndex < createdIndex) {
    anomalies.push('terminal event arrived before response.created');
  }
  if (outputItemAddedCount > outputItemDoneCount && terminal?.type === 'response.completed') {
    // Some servers omit output_item.done; that is common and stays a warning.
  }
  if (!terminated && !empty) {
    anomalies.push('stream ended without a terminal event');
  }

  return {
    frames: frames.length,
    decoded,
    types,
    createdSeen: createdIndex >= 0,
    createdIsFirstDecoded: createdIndex === 0 && decoded.length > 0,
    firstType: decoded[0]?.type ?? null,
    outputItemAddedCount,
    outputItemTypes,
    textDeltas,
    textDeltaCount: textDeltas.length,
    assembledText,
    reportedText,
    intermediateEventsSeen,
    unknownEventTypes: [...new Set(unknownEventTypes)],
    duplicates,
    terminal,
    terminalSuccess: terminal?.type === 'response.completed',
    terminated,
    truncated: !terminated && !empty,
    empty,
    doneSentinelSeen: frames.some((frame) => frame.data.trim() === '[DONE]'),
    commentFrames: frames.filter((frame) => frame.comments.length > 0 && frame.data === '').length,
    multilineDataFrames: frames.filter((frame) => frame.data.includes('\n')).length,
    sequenceNumberIssues,
    reasoningItems,
    toolCalls: toolOrder,
    anomalies,
    undecodableFrames,
    replacementCharacters:
      replacementCharacters +
      countReplacements(assembledText) +
      countReplacements(reportedText ?? ''),
  };
}

function countReplacements(text: string): number {
  let count = 0;
  for (const char of text) if (char === '\uFFFD') count += 1;
  return count;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

function makeToolAccumulator(index: number, item: Record<string, unknown>): ToolCallAccumulator {
  const acc: ToolCallAccumulator = {
    outputIndex: typeof item.index === 'number' ? (item.index as number) : index,
    argsText: '',
    deltaCount: 0,
    item,
    completeWithoutDeltas: true,
    missingName: false,
    missingCallId: false,
  };
  if (typeof item.id === 'string') acc.itemId = item.id;
  if (typeof item.call_id === 'string') acc.callId = item.call_id;
  else acc.missingCallId = true;
  if (typeof item.name === 'string' && item.name.length > 0) acc.name = item.name;
  else acc.missingName = true;
  if (typeof item.arguments === 'string') acc.initialArgs = item.arguments;
  return acc;
}

function findOrCreateToolCall(
  item: Record<string, unknown>,
  event: DecodedEvent,
): ToolCallAccumulator | undefined {
  // `done` for an item we never saw added: create the accumulator now.
  const acc = makeToolAccumulator(event.index, item);
  return acc;
}

function resolveToolCall(
  payload: Record<string, unknown>,
  byIndex: Map<number, ToolCallAccumulator>,
  ordered: ToolCallAccumulator[],
): ToolCallAccumulator | undefined {
  if (typeof payload.output_index === 'number') {
    const found = byIndex.get(payload.output_index as number);
    if (found) return found;
  }
  if (typeof payload.item_id === 'string') {
    const found = ordered.find((acc) => acc.itemId === payload.item_id);
    if (found) return found;
  }
  // Fall back to the newest call, which is what a truncating gateway implies.
  return ordered.length > 0 ? ordered[ordered.length - 1] : undefined;
}

/** Collect assistant text from a message item, preferring output_text parts. */
export function extractMessageText(item: Record<string, unknown>): string | null {
  const content = item.content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const part of content) {
    const record = asRecord(part);
    if (!record) continue;
    if (record.type === 'output_text' && typeof record.text === 'string') parts.push(record.text);
    if (record.type === 'refusal' && typeof record.refusal === 'string') parts.push(record.refusal);
  }
  return parts.length > 0 ? parts.join('') : null;
}

/** Collect text from an envelope-level `output` array. */
export function extractOutputText(response: Record<string, unknown>): string | null {
  if (typeof response.output_text === 'string') return response.output_text;
  const output = response.output;
  if (!Array.isArray(output)) return null;
  const parts: string[] = [];
  for (const item of output) {
    const record = asRecord(item);
    if (!record) continue;
    if (record.type === 'message') {
      const text = extractMessageText(record);
      if (text !== null) parts.push(text);
    }
  }
  return parts.length === 0 ? null : parts.join('');
}

/** True when the payload looks like a terminal Responses event type. */
export function isTerminalType(type: string): boolean {
  return TERMINAL_EVENT_TYPES.has(type);
}

export function classifyTerminal(facts: StreamFacts): 'success' | 'failed' | 'incomplete' | 'error' | 'missing' {
  if (!facts.terminal) return 'missing';
  switch (facts.terminal.type) {
    case 'response.completed':
      return 'success';
    case 'response.failed':
      return 'failed';
    case 'response.incomplete':
      return 'incomplete';
    case 'error':
      return 'error';
    default:
      return 'missing';
  }
}
