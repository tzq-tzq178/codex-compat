import type { SseFrame } from '../types.js';
import { KNOWN_ITEM_TYPES, OPTIONAL_INTERMEDIATE_EVENT_TYPES, TERMINAL_EVENT_TYPES, isKnownEventType, safeJsonParse } from './schemas.js';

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
  /**
   * The `arguments` string the gateway annotated in `arguments.done`, when that
   * event carried one. Kept separate from the assembled value so a caller can
   * compare the two representations instead of trusting the preferred one.
   */
  annotatedArgs?: string;
  /** Set when the annotated string and the deltas disagree. */
  argumentsDisagree?: boolean;
  /** True when `output_item.added` announced this item. */
  sawAdded: boolean;
  /** True when `output_item.done` closed this item. */
  sawDone: boolean;
  /** The finished item exactly as `output_item.done` delivered it, when it arrived. */
  doneItem?: Record<string, unknown>;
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
  /** `response.id` from the terminal envelope, when it was a non-empty string. */
  responseId?: string;
  /** True when the terminal envelope carried an object `response`. */
  hasResponseEnvelope?: boolean;
  /** `response.usage` exactly as the terminal envelope reported it. */
  usage?: unknown;
  /** True when the terminal envelope carried a `usage` key at all. */
  usagePresent?: boolean;
}

/**
 * One output item's lifecycle, tracked across added / delta / done events.
 *
 * Codex builds its continuation cache and dispatches tool calls from
 * `response.output_item.done`, so the order of these events — add, deltas,
 * exactly one done, nothing after done, completed last — is a contract, not a
 * style preference.
 */
export interface ItemLifecycle {
  /** Join key: `id:<item id>` when the item carried one, else `index:<output_index>`. */
  key: string;
  itemId?: string;
  /** First usable item.type seen on either event, kept for labels. */
  itemType?: string;
  /** item.type as delivered by the first usable `output_item.added` event. */
  addedType?: string;
  /** item.type as delivered by the first usable `output_item.done` event. */
  doneType?: string;
  outputIndex?: number;
  /** Decoded-event index of `response.output_item.added`, when it arrived. */
  addedAt?: number;
  /** How many `response.output_item.added` events announced this item. */
  addedCount: number;
  /** Decoded-event index of the first `response.output_item.done`, when it arrived. */
  doneAt?: number;
  /** How many `output_item.done` events arrived for this item. */
  doneCount: number;
  /**
   * Event type of the first added/done event that referred to this item without
   * a non-empty string `item.id` (missing, null, empty or wrong type).
   */
  missingIdEvent?: string;
  /**
   * Event type of the first added/done event that referred to this item without
   * a non-empty string `item.type` (missing, null, empty or wrong type).
   */
  missingTypeEvent?: string;
  /** Delta events that referenced this item after its first `output_item.done`. */
  deltasAfterDone: number;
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
  /**
   * How many items were also closed with `output_item.done`. A gateway that never
   * sends it used to be unattributable: the count existed but was never published.
   */
  outputItemDoneCount: number;
  /** Items that were added and never closed. */
  itemsWithoutDone: number;
  /** Per-item lifecycle, in the order the items first appeared. */
  itemLifecycle: ItemLifecycle[];
  /** Everything wrong with item lifecycle order, one entry per defect. */
  lifecycleViolations: string[];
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
  /**
   * Every terminal event type the stream carried, in order. A well-formed stream
   * has exactly one; two entries mean the gateway reported two different endings
   * and the last one used to silently win.
   */
  terminalEvents: string[];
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
  /** Every terminal event type seen, in order: a stream should carry exactly one. */
  const terminalEvents: string[] = [];
  let replacementCharacters = 0;

  const itemByOutputIndex = new Map<number, ToolCallAccumulator>();
  const lifecycles: ItemLifecycle[] = [];
  const lifecycleByItemId = new Map<string, ItemLifecycle>();
  const lifecycleByOutputIndex = new Map<number, ItemLifecycle>();
  /*
   * Item id and output_index are bound one-to-one inside a response: one slot
   * belongs to one item, and one item stays in one slot. The lifecycle map
   * above deliberately creates a separate record for a different id in a
   * claimed slot (so a ghost close cannot hide inside another item); these
   * owner maps make sure the clash itself is still reported instead of
   * vanishing. Each conflicting pair is recorded once.
   */
  const ownerByOutputIndex = new Map<number, string>();
  const indexByItemId = new Map<string, number>();
  const bindingViolations: string[] = [];
  const bindingConflictKeys = new Set<string>();

  const noteItemBinding = (itemId: string | undefined, outputIndex: number | null): void => {
    if (itemId === undefined || outputIndex === null) return;
    const ownerId = ownerByOutputIndex.get(outputIndex);
    if (ownerId === undefined) {
      ownerByOutputIndex.set(outputIndex, itemId);
    } else if (ownerId !== itemId) {
      const ids = [ownerId, itemId].sort();
      const key = `index:${outputIndex}:${ids[0]}:${ids[1]}`;
      if (!bindingConflictKeys.has(key)) {
        bindingConflictKeys.add(key);
        bindingViolations.push(`output_index ${outputIndex} claimed by item ids ${ids[0]} and ${ids[1]}`);
      }
    }
    const firstIndex = indexByItemId.get(itemId);
    if (firstIndex === undefined) {
      indexByItemId.set(itemId, outputIndex);
    } else if (firstIndex !== outputIndex) {
      const indexes = [firstIndex, outputIndex].sort((a, b) => a - b);
      const key = `id:${itemId}:${indexes[0]}:${indexes[1]}`;
      if (!bindingConflictKeys.has(key)) {
        bindingConflictKeys.add(key);
        bindingViolations.push(`item id ${itemId} appeared at output_index ${indexes[0]} and output_index ${indexes[1]}`);
      }
    }
  };

  /** Find or create the lifecycle record for an item event (added or done). */
  const lifecycleFor = (payload: Record<string, unknown>, item: Record<string, unknown> | undefined, eventIndex: number): ItemLifecycle => {
    const outputIndex = typeof payload.output_index === 'number' ? (payload.output_index as number) : null;
    const itemId = typeof item?.id === 'string' && item.id.length > 0 ? item.id : undefined;
    noteItemBinding(itemId, outputIndex);
    const byId = itemId !== undefined ? lifecycleByItemId.get(itemId) : undefined;
    const byIndex = outputIndex !== null ? lifecycleByOutputIndex.get(outputIndex) : undefined;
    /*
     * A different item id in an already-claimed output slot is a different item:
     * merging it would let a ghost `done` close (or be counted against) an item
     * it never named, hiding the defect instead of reporting it.
     */
    const byIndexUsable = byIndex !== undefined && (itemId === undefined || byIndex.itemId === undefined || byIndex.itemId === itemId);
    const existing = byId ?? (byIndexUsable ? byIndex : undefined);
    if (existing) {
      if (itemId !== undefined && existing.itemId === undefined) {
        existing.itemId = itemId;
        lifecycleByItemId.set(itemId, existing);
      }
      if (outputIndex !== null && existing.outputIndex === undefined) {
        existing.outputIndex = outputIndex;
        lifecycleByOutputIndex.set(outputIndex, existing);
      }
      return existing;
    }
    const lc: ItemLifecycle = {
      key: itemId !== undefined ? `id:${itemId}` : outputIndex !== null ? `index:${outputIndex}` : `event:${eventIndex}`,
      itemId,
      outputIndex: outputIndex === null ? undefined : outputIndex,
      addedCount: 0,
      doneCount: 0,
      deltasAfterDone: 0,
    };
    if (itemId !== undefined) lifecycleByItemId.set(itemId, lc);
    // A second item id claiming an occupied output slot must not displace the first.
    if (outputIndex !== null && !lifecycleByOutputIndex.has(outputIndex)) lifecycleByOutputIndex.set(outputIndex, lc);
    lifecycles.push(lc);
    return lc;
  };

  /** Resolve the lifecycle record a delta event points at, if any item exists. */
  const lifecycleForDelta = (payload: Record<string, unknown>): ItemLifecycle | undefined => {
    const itemId = typeof payload.item_id === 'string' && payload.item_id.length > 0 ? payload.item_id : undefined;
    if (itemId !== undefined) {
      const byId = lifecycleByItemId.get(itemId);
      if (byId) return byId;
    }
    const outputIndex = typeof payload.output_index === 'number' ? (payload.output_index as number) : null;
    if (outputIndex !== null) return lifecycleByOutputIndex.get(outputIndex);
    return undefined;
  };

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
        const usableType = typeof item?.type === 'string' && item.type.length > 0 ? (item.type as string) : undefined;
        outputItemTypes.push(itemType);
        const lifecycle = lifecycleFor(event.payload, item, event.index);
        if (lifecycle.itemType === undefined && usableType !== undefined) lifecycle.itemType = usableType;
        if (lifecycle.addedType === undefined && usableType !== undefined) lifecycle.addedType = usableType;
        if (lifecycle.missingIdEvent === undefined && (typeof item?.id !== 'string' || item.id.length === 0)) lifecycle.missingIdEvent = event.type;
        if (lifecycle.missingTypeEvent === undefined && (typeof item?.type !== 'string' || item.type.length === 0)) lifecycle.missingTypeEvent = event.type;
        lifecycle.addedCount += 1;
        if (lifecycle.addedAt === undefined) lifecycle.addedAt = event.index;
        if (itemType === 'function_call' && item) {
          const acc = ensureToolCall(event.payload, item, event, itemByOutputIndex, toolByKey, toolOrder);
          acc.sawAdded = true;
        }
        if (itemType === 'reasoning') reasoningItems += 1;
        break;
      }
      case 'response.output_item.done': {
        outputItemDoneCount += 1;
        const item = asRecord(event.payload.item);
        const itemType = typeof item?.type === 'string' ? (item.type as string) : 'unknown';
        const usableType = typeof item?.type === 'string' && item.type.length > 0 ? (item.type as string) : undefined;
        if ((itemType === 'function_call' || itemType === 'message') && !outputItemTypes.includes(itemType)) {
          outputItemTypes.push(itemType);
        }
        const lifecycle = lifecycleFor(event.payload, item, event.index);
        if (lifecycle.itemType === undefined && usableType !== undefined) lifecycle.itemType = usableType;
        if (lifecycle.doneType === undefined && usableType !== undefined) lifecycle.doneType = usableType;
        if (lifecycle.missingIdEvent === undefined && (typeof item?.id !== 'string' || item.id.length === 0)) lifecycle.missingIdEvent = event.type;
        if (lifecycle.missingTypeEvent === undefined && (typeof item?.type !== 'string' || item.type.length === 0)) lifecycle.missingTypeEvent = event.type;
        if (lifecycle.doneAt === undefined) lifecycle.doneAt = event.index;
        lifecycle.doneCount += 1;
        if (itemType === 'function_call' && item) {
          // The finished item is a *merge* into whatever the earlier events
          // built, not a new record: a gateway is free to name the call only
          // once it is done, which is exactly what the recorded fixtures do.
          const acc = ensureToolCall(event.payload, item, event, itemByOutputIndex, toolByKey, toolOrder);
          acc.sawDone = true;
          acc.doneItem = item;
          if (typeof item.name === 'string' && item.name.length > 0) acc.name = item.name;
          if (typeof item.call_id === 'string') acc.callId = item.call_id;
          if (typeof item.arguments === 'string') {
            if (acc.deltaCount === 0 && acc.argsText === '') acc.initialArgs = item.arguments;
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
        const lifecycle = lifecycleForDelta(event.payload);
        if (lifecycle && lifecycle.doneAt !== undefined) lifecycle.deltasAfterDone += 1;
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
        const lifecycle = lifecycleForDelta(event.payload);
        if (lifecycle && lifecycle.doneAt !== undefined) lifecycle.deltasAfterDone += 1;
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
            else if (finalArgs !== acc.argsText) {
              // Only "more data than the deltas" used to count as a disagreement.
              // An equal-length payload that differs is the same defect and was
              // silent, so the assembled value won and nothing said so.
              // Content is never quoted here: the arguments can be caller data.
              anomalies.push(
                finalArgs.length > acc.argsText.length
                  ? 'arguments.done carried more data than the deltas assembled'
                  : `arguments.done disagreed with the deltas assembled (${finalArgs.length} vs ${acc.argsText.length} characters)`,
              );
              acc.argumentsDisagree = true;
            }
            acc.annotatedArgs = finalArgs;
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
        terminalEvents.push(event.type);
        const response = asRecord(event.payload.response);
        reportedText = reportedText ?? (response ? extractOutputText(response) : null);
        terminal = {
          type: event.type,
          raw: event.raw,
        };
        if (response) {
          terminal.hasResponseEnvelope = true;
          if (typeof response.id === 'string' && response.id.length > 0) terminal.responseId = response.id;
          if (Object.prototype.hasOwnProperty.call(response, 'usage')) {
            terminal.usage = response.usage;
            terminal.usagePresent = true;
          }
        }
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
        terminalEvents.push('error');
        const message = typeof event.payload.message === 'string' ? (event.payload.message as string) : undefined;
        const code = typeof event.payload.code === 'string' ? (event.payload.code as string) : undefined;
        terminal = { type: 'error', raw: event.raw };
        if (message) terminal.errorMessage = message;
        if (code) terminal.errorType = code;
        {
          const errorEnvelope = asRecord(event.payload.response);
          if (errorEnvelope) {
            terminal.hasResponseEnvelope = true;
            if (typeof errorEnvelope.id === 'string' && errorEnvelope.id.length > 0) terminal.responseId = errorEnvelope.id;
            if (Object.prototype.hasOwnProperty.call(errorEnvelope, 'usage')) {
              terminal.usage = errorEnvelope.usage;
              terminal.usagePresent = true;
            }
          }
        }
        break;
      }
      default:
        break;
    }
  }

  for (const acc of toolOrder) {
    acc.completeWithoutDeltas = acc.deltaCount === 0;
    // Recompute rather than trust the flags set when the accumulator was made:
    // a gateway may name a call in the finished item, the arguments.done event
    // or a sibling event, so "missing" is only knowable once the stream ends.
    acc.missingName = acc.name === undefined || acc.name.length === 0;
    acc.missingCallId = acc.callId === undefined || acc.callId.length === 0;
    // What the caller should be handed as "the arguments": the deltas when the
    // gateway streamed them, otherwise the item that arrived complete.
    const assembledArgs = acc.deltaCount > 0 ? acc.argsText : acc.initialArgs ?? acc.argsText;
    acc.parsedArgs = parseToolArguments(assembledArgs);
  }

  const assembledText = textDeltas.join('');
  const terminated = terminal !== null;
  const empty = decoded.length === 0;

  // Ordering: a terminal event that arrives before any output item is odd but
  // survivable; one that arrives before response.created is not.
  if (terminalIndex >= 0 && createdIndex >= 0 && terminalIndex < createdIndex) {
    anomalies.push('terminal event arrived before response.created');
  }
  // Items that were announced and never closed. Counted per item, not as
  // added-minus-done: a duplicate `done` must not hide an item that was never
  // closed, and it must not turn into a phantom "open" item either.
  const itemsWithoutDone = lifecycles.filter((lc) => lc.addedAt !== undefined && lc.doneCount === 0).length;

  const lifecycleViolations: string[] = [...bindingViolations];
  for (const lc of lifecycles) {
    const label = `${lc.itemType ?? 'output item'}${lc.itemId !== undefined ? ` ${lc.itemId}` : lc.outputIndex !== undefined ? ` #${lc.outputIndex}` : ''}`;
    if (lc.addedType !== undefined && !KNOWN_ITEM_TYPES.has(lc.addedType)) {
      lifecycleViolations.push(`${label}: response.output_item.added item.type="${lc.addedType}" is not a known Responses item type`);
    }
    if (lc.doneType !== undefined && !KNOWN_ITEM_TYPES.has(lc.doneType)) {
      lifecycleViolations.push(`${label}: response.output_item.done item.type="${lc.doneType}" is not a known Responses item type`);
    }
    if (lc.addedType !== undefined && lc.doneType !== undefined && lc.addedType !== lc.doneType) {
      lifecycleViolations.push(`${label}: item.type changed between output_item.added ("${lc.addedType}") and output_item.done ("${lc.doneType}")`);
    }
    if (lc.addedAt === undefined && lc.doneCount > 0) {
      lifecycleViolations.push(`${label}: closed with output_item.done without a prior response.output_item.added (added ${lc.addedCount} time(s), done ${lc.doneCount} time(s))`);
    }
    if (lc.addedAt !== undefined && lc.doneCount === 0) {
      lifecycleViolations.push(`${label}: announced with output_item.added but never closed with output_item.done`);
    }
    if (lc.addedCount > 1) {
      lifecycleViolations.push(`${label}: announced with response.output_item.added ${lc.addedCount} times (exactly one added per item is allowed)`);
    }
    if (lc.doneCount > 1) {
      lifecycleViolations.push(`${label}: closed with output_item.done ${lc.doneCount} times (exactly one done per item is allowed)`);
    }
    if (lc.addedAt !== undefined && lc.doneAt !== undefined && lc.doneAt < lc.addedAt) {
      lifecycleViolations.push(`${label}: closed with output_item.done before it was added`);
    }
    if (lc.missingIdEvent !== undefined) {
      lifecycleViolations.push(`${label}: ${lc.missingIdEvent} carried no usable item.id (missing, empty or not a string)`);
    }
    if (lc.missingTypeEvent !== undefined) {
      lifecycleViolations.push(`${label}: ${lc.missingTypeEvent} carried no usable item.type (missing, empty or not a string)`);
    }
    if (lc.deltasAfterDone > 0) {
      lifecycleViolations.push(`${label}: ${lc.deltasAfterDone} delta event(s) arrived after output_item.done`);
    }
    if (terminal?.type === 'response.completed' && lc.doneAt !== undefined && terminalIndex >= 0 && lc.doneAt > terminalIndex) {
      lifecycleViolations.push(`${label}: closed with output_item.done after response.completed`);
    }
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
    outputItemDoneCount,
    itemsWithoutDone,
    itemLifecycle: lifecycles,
    lifecycleViolations,
    textDeltas,
    textDeltaCount: textDeltas.length,
    assembledText,
    reportedText,
    intermediateEventsSeen,
    unknownEventTypes: [...new Set(unknownEventTypes)],
    duplicates,
    terminal,
    terminalEvents,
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
    sawAdded: false,
    sawDone: false,
  };
  if (typeof item.id === 'string') acc.itemId = item.id;
  if (typeof item.call_id === 'string') acc.callId = item.call_id;
  else acc.missingCallId = true;
  if (typeof item.name === 'string' && item.name.length > 0) acc.name = item.name;
  else acc.missingName = true;
  if (typeof item.arguments === 'string') acc.initialArgs = item.arguments;
  return acc;
}

/**
 * Parse assembled tool arguments into the shape the scenarios report on.
 *
 * `JSON.parse`'s own message is kept verbatim: "Unexpected token } in JSON at
 * position 31" tells an operator where the gateway broke, while "invalid JSON"
 * tells them nothing they did not already know.
 */
function parseToolArguments(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (text.length === 0) return { ok: false, error: 'no arguments were accumulated for this call' };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (cause) {
    return { ok: false, error: (cause as Error).message };
  }
}

/**
 * Find the accumulator for one tool-call item, creating and registering it when
 * the gateway never sent an `added` event for that item.
 *
 * Every nested event for one call (`output_item.added`, the argument deltas,
 * `output_item.done`) shares an `output_index`, so that index is the join key;
 * the item id is the fallback for a gateway that only sends the finished item.
 */
function ensureToolCall(
  payload: Record<string, unknown>,
  item: Record<string, unknown>,
  event: DecodedEvent,
  itemByOutputIndex: Map<number, ToolCallAccumulator>,
  toolByKey: Map<string, ToolCallAccumulator>,
  toolOrder: ToolCallAccumulator[],
): ToolCallAccumulator {
  const outputIndex = typeof payload.output_index === 'number' ? (payload.output_index as number) : event.index;
  const existingByIndex = itemByOutputIndex.get(outputIndex);
  if (existingByIndex) return existingByIndex;
  if (typeof item.id === 'string') {
    const existingById = toolByKey.get(item.id);
    if (existingById) return existingById;
  }
  const acc = makeToolAccumulator(event.index, item);
  acc.outputIndex = outputIndex;
  toolOrder.push(acc);
  itemByOutputIndex.set(outputIndex, acc);
  if (typeof item.id === 'string') toolByKey.set(item.id, acc);
  toolByKey.set(acc.itemId ?? `#${event.index}`, acc);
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
