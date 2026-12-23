import type { JsonObject } from './types.js';

/**
 * Anthropic Messages request -> OpenAI Responses request.
 *
 * The mapping is deliberately small and exact; anything Messages-only that
 * Responses cannot express is dropped instead of being guessed at:
 *   system              -> instructions
 *   messages[].text     -> input message items (input_text / output_text)
 *   assistant tool_use  -> function_call items (call_id = tool_use.id)
 *   user tool_result    -> function_call_output items (call_id = tool_use_id)
 *   tools[]             -> [{type:'function', name, description, parameters}]
 *   tool_choice         -> auto | required | {type:'function', name} | none
 *   max_tokens          -> max_output_tokens
 *   stream              -> stream
 *   temperature/top_p   -> copied when present
 *   store               -> false (HTTP boundary: stateless replay only)
 *
 * `stop_sequences`, `metadata` and `thinking` have no Responses equivalent and
 * are intentionally not forwarded.
 */

export class TranslationError extends Error {}

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Flatten Anthropic text content (string or block array) to plain text. */
export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
    } else if (isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string') {
      parts.push(block['text']);
    }
  }
  return parts.join('');
}

function systemToInstructions(system: unknown): string | undefined {
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) {
    const parts = system
      .filter((b): b is JsonObject => isRecord(b) && b['type'] === 'text' && typeof b['text'] === 'string')
      .map((b) => b['text'] as string);
    if (parts.length > 0) return parts.join('\n\n');
  }
  return undefined;
}

interface PendingMessage {
  role: 'user' | 'assistant';
  parts: Array<JsonObject>;
}

function flushMessage(items: JsonObject[], pending: PendingMessage | null): PendingMessage | null {
  if (pending === null) return null;
  if (pending.parts.length === 1 && pending.role === 'user' && pending.parts[0]?.['type'] === 'input_text') {
    // A single user text part is the common case; keep the canonical array form.
  }
  items.push({ type: 'message', role: pending.role, content: pending.parts });
  return null;
}

function textPart(role: 'user' | 'assistant', text: string): JsonObject {
  return role === 'assistant' ? { type: 'output_text', text } : { type: 'input_text', text };
}

function toolUseArguments(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input === undefined || input === null) return '{}';
  return JSON.stringify(input);
}

export function anthropicToResponsesRequest(body: JsonObject, upstreamModel: string): JsonObject {
  const instructions = systemToInstructions(body['system']);
  const messages = body['messages'];
  if (!Array.isArray(messages)) throw new TranslationError('messages must be an array');

  const items: JsonObject[] = [];
  for (const rawMessage of messages) {
    if (!isRecord(rawMessage)) throw new TranslationError('each message must be an object');
    const role = rawMessage['role'];
    if (role !== 'user' && role !== 'assistant') {
      throw new TranslationError('message role must be "user" or "assistant"');
    }
    const content = rawMessage['content'];
    if (typeof content === 'string') {
      let pending: PendingMessage | null = { role, parts: [textPart(role, content)] };
      pending = flushMessage(items, pending);
      continue;
    }
    if (!Array.isArray(content)) throw new TranslationError('message content must be a string or an array of blocks');

    let pending: PendingMessage | null = null;
    for (const rawBlock of content) {
      if (!isRecord(rawBlock)) throw new TranslationError('each content block must be an object');
      const type = rawBlock['type'];
      if (type === 'text') {
        const text = stringValue(rawBlock['text']) ?? '';
        if (pending === null) pending = { role, parts: [] };
        pending.parts.push(textPart(role, text));
        continue;
      }
      if (type === 'tool_use') {
        pending = flushMessage(items, pending);
        if (role !== 'assistant') throw new TranslationError('tool_use blocks are only valid in assistant messages');
        const id = stringValue(rawBlock['id']);
        const name = stringValue(rawBlock['name']);
        if (id === undefined || name === undefined) throw new TranslationError('tool_use block requires id and name');
        items.push({
          type: 'function_call',
          call_id: id,
          name,
          arguments: toolUseArguments(rawBlock['input']),
        });
        continue;
      }
      if (type === 'tool_result') {
        pending = flushMessage(items, pending);
        if (role !== 'user') throw new TranslationError('tool_result blocks are only valid in user messages');
        const toolUseId = stringValue(rawBlock['tool_use_id']);
        if (toolUseId === undefined) throw new TranslationError('tool_result block requires tool_use_id');
        const rawResult = rawBlock['content'];
        const output = typeof rawResult === 'string' || Array.isArray(rawResult)
          ? textOfContent(rawResult)
          : rawResult === undefined || rawResult === null
            ? ''
            : JSON.stringify(rawResult);
        items.push({ type: 'function_call_output', call_id: toolUseId, output });
        continue;
      }
      // Unknown / unsupported block types (image, thinking, ...) are dropped:
      // the upstream Responses API has no equivalent for them in this scope.
    }
    pending = flushMessage(items, pending);
  }

  const out: JsonObject = {
    model: upstreamModel,
    input: items,
    stream: body['stream'] === true,
    store: false,
  };
  if (instructions !== undefined && instructions.length > 0) out['instructions'] = instructions;

  if (typeof body['max_tokens'] === 'number') out['max_output_tokens'] = body['max_tokens'];
  if (typeof body['temperature'] === 'number') out['temperature'] = body['temperature'];
  if (typeof body['top_p'] === 'number') out['top_p'] = body['top_p'];

  const tools = body['tools'];
  if (Array.isArray(tools)) {
    const mapped: JsonObject[] = [];
    for (const tool of tools) {
      if (!isRecord(tool)) continue;
      const name = stringValue(tool['name']);
      if (name === undefined) continue;
      const entry: JsonObject = {
        type: 'function',
        name,
        parameters: isRecord(tool['input_schema']) ? tool['input_schema'] : { type: 'object', properties: {} },
      };
      const description = stringValue(tool['description']);
      if (description !== undefined) entry['description'] = description;
      mapped.push(entry);
    }
    if (mapped.length > 0) out['tools'] = mapped;
  }

  const choice = body['tool_choice'];
  if (isRecord(choice)) {
    const type = stringValue(choice['type']);
    if (type === 'auto') out['tool_choice'] = 'auto';
    else if (type === 'any') out['tool_choice'] = 'required';
    else if (type === 'none') out['tool_choice'] = 'none';
    else if (type === 'tool') {
      const name = stringValue(choice['name']);
      if (name !== undefined) out['tool_choice'] = { type: 'function', name };
    }
    if (choice['disable_parallel_tool_use'] === true) out['parallel_tool_calls'] = false;
  }

  return out;
}
