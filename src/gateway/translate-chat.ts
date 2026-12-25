import { anthropicUsage, messageIdFor, parseArgumentsToInput, type AnthropicStopReason } from './translate-response.js';
import { TranslationError } from './translate-request.js';
import { selectChatChoice } from './response-fact.js';
import type { JsonObject } from './types.js';

/**
 * Request/response translation for the OpenAI Chat Completions protocol (0.6).
 *
 * Chat Completions carries the tool loop in a different shape from the other
 * two protocols:
 *   assistant tool call:  message.tool_calls[] = {id, type:'function', function:{name, arguments}}
 *   tool result:          message role 'tool' with tool_call_id
 *   tools:                [{type:'function', function:{name, description, parameters}}]
 *   stream:               chat.completion.chunk objects ending in data: [DONE]
 *
 * Translations are exact where the protocols agree and drop fields with no
 * equivalent (`stop` has no Responses field). Arguments stay JSON strings, as
 * both Chat Completions and Responses carry them that way.
 */

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Flatten OpenAI Chat content (string or part array) to plain text. */
export function chatTextOfContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') parts.push(part);
    else if (isRecord(part)) {
      if (part['type'] === 'text' || part['type'] === 'input_text' || part['type'] === 'output_text') {
        if (typeof part['text'] === 'string') parts.push(part['text']);
      } else if (part['type'] === 'refusal' && typeof part['refusal'] === 'string') {
        parts.push(part['refusal']);
      }
    }
  }
  return parts.join('');
}

function responsesItemText(item: JsonObject): string {
  return chatTextOfContent(item['content']);
}

function argsString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '{}';
  return JSON.stringify(value);
}

/** Chat Completions request -> Responses request (chat entry, Responses upstream). */
export function chatToResponsesRequest(body: JsonObject, upstreamModel: string): JsonObject {
  const messages = body['messages'];
  if (!Array.isArray(messages)) throw new TranslationError('messages must be an array');
  const instructions: string[] = [];
  const input: JsonObject[] = [];

  for (const rawMessage of messages) {
    if (!isRecord(rawMessage)) throw new TranslationError('each message must be an object');
    const role = stringValue(rawMessage['role']);
    const contentText = chatTextOfContent(rawMessage['content']);
    if (role === 'system' || role === 'developer') {
      if (contentText.length > 0) instructions.push(contentText);
      continue;
    }
    if (role === 'user') {
      input.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: contentText }] });
      continue;
    }
    if (role === 'assistant') {
      const toolCalls = Array.isArray(rawMessage['tool_calls']) ? rawMessage['tool_calls'] : [];
      if (contentText.length > 0 || toolCalls.length === 0) {
        input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: contentText }] });
      }
      for (const rawCall of toolCalls) {
        if (!isRecord(rawCall)) throw new TranslationError('each tool call must be an object');
        const fn = rawCall['function'];
        if (!isRecord(fn)) throw new TranslationError('tool call function must be an object');
        const callId = stringValue(rawCall['id']);
        const name = stringValue(fn['name']);
        if (callId === undefined || name === undefined) throw new TranslationError('tool call requires an id and a function name');
        input.push({ type: 'function_call', call_id: callId, name, arguments: argsString(fn['arguments']) });
      }
      continue;
    }
    if (role === 'tool') {
      const callId = stringValue(rawMessage['tool_call_id']);
      if (callId === undefined) throw new TranslationError('tool message requires tool_call_id');
      input.push({ type: 'function_call_output', call_id: callId, output: contentText });
      continue;
    }
    throw new TranslationError(`unsupported message role: ${role ?? '(missing)'}`);
  }

  const out: JsonObject = {
    model: upstreamModel,
    input,
    stream: body['stream'] === true,
    store: false,
  };
  const instructionText = instructions.filter((part) => part.length > 0).join('\n\n');
  if (instructionText.length > 0) out['instructions'] = instructionText;

  const maxTokens = numberValue(body['max_tokens']) ?? numberValue(body['max_completion_tokens']);
  if (maxTokens !== undefined) out['max_output_tokens'] = maxTokens;
  if (typeof body['temperature'] === 'number') out['temperature'] = body['temperature'];
  if (typeof body['top_p'] === 'number') out['top_p'] = body['top_p'];
  if (typeof body['parallel_tool_calls'] === 'boolean') out['parallel_tool_calls'] = body['parallel_tool_calls'];

  const tools = body['tools'];
  if (Array.isArray(tools)) {
    const mapped: JsonObject[] = [];
    for (const tool of tools) {
      if (!isRecord(tool) || tool['type'] !== 'function') continue;
      const fn = tool['function'];
      if (!isRecord(fn)) continue;
      const name = stringValue(fn['name']);
      if (name === undefined) continue;
      const entry: JsonObject = {
        type: 'function',
        name,
        parameters: isRecord(fn['parameters']) ? fn['parameters'] : { type: 'object', properties: {} },
      };
      const description = stringValue(fn['description']);
      if (description !== undefined) entry['description'] = description;
      mapped.push(entry);
    }
    if (mapped.length > 0) out['tools'] = mapped;
  }

  const choice = body['tool_choice'];
  if (typeof choice === 'string' && (choice === 'auto' || choice === 'none' || choice === 'required')) {
    out['tool_choice'] = choice;
  } else if (isRecord(choice) && choice['type'] === 'function') {
    const fn = choice['function'];
    const name = isRecord(fn) ? stringValue(fn['name']) : undefined;
    if (name !== undefined) out['tool_choice'] = { type: 'function', name };
  }
  return out;
}

/** Responses request -> Chat Completions request (Responses entry, chat upstream). */
export function responsesToChatRequest(body: JsonObject, upstreamModel: string): JsonObject {
  const messages: JsonObject[] = [];
  const instructions = stringValue(body['instructions']);
  if (instructions !== undefined && instructions.length > 0) messages.push({ role: 'system', content: instructions });

  const input = body['input'];
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
  } else if (Array.isArray(input)) {
    for (const rawItem of input) {
      if (typeof rawItem === 'string') {
        messages.push({ role: 'user', content: rawItem });
        continue;
      }
      if (!isRecord(rawItem)) throw new TranslationError('each input item must be an object');
      const itemType = rawItem['type'];
      // Responses allows the shorthand EasyInputMessage {role, content} with no
      // type field; expand it like a full message so it is not dropped.
      if (itemType === 'message' || (itemType === undefined && typeof rawItem['role'] === 'string')) {
        const rawRole = rawItem['role'];
        const role = rawRole === 'assistant' ? 'assistant' : rawRole === 'system' || rawRole === 'developer' ? 'system' : 'user';
        messages.push({ role, content: responsesItemText(rawItem) });
        continue;
      }
      if (itemType === 'function_call') {
        const fn = isRecord(rawItem['function']) ? rawItem['function'] : undefined;
        const name = stringValue(rawItem['name']) ?? (fn !== undefined ? stringValue(fn['name']) : undefined);
        if (name === undefined) throw new TranslationError('function_call item requires a name');
        const callId = stringValue(rawItem['call_id']) ?? stringValue(rawItem['id']) ?? `call_${messages.length}`;
        const call: JsonObject = {
          id: callId,
          type: 'function',
          function: { name, arguments: argsString(rawItem['arguments']) },
        };
        const last = messages[messages.length - 1];
        if (last !== undefined && last['role'] === 'assistant') {
          const existing = Array.isArray(last['tool_calls']) ? (last['tool_calls'] as JsonObject[]) : [];
          existing.push(call);
          last['tool_calls'] = existing;
          if (last['content'] === '') last['content'] = null;
        } else {
          messages.push({ role: 'assistant', content: null, tool_calls: [call] });
        }
        continue;
      }
      if (itemType === 'function_call_output') {
        const callId = stringValue(rawItem['call_id']) ?? stringValue(rawItem['id']);
        if (callId === undefined) throw new TranslationError('function_call_output item requires call_id');
        // function_call_output carries its payload in `output`, not `content`.
        // An empty or absent output becomes the protocol's empty string.
        messages.push({ role: 'tool', tool_call_id: callId, content: chatTextOfContent(rawItem['output']) });
        continue;
      }
      // Reasoning and other Responses-only items have no Chat equivalent.
    }
  } else if (input !== undefined) {
    throw new TranslationError('input must be a string or an array of items');
  }

  const out: JsonObject = {
    model: upstreamModel,
    messages,
    stream: body['stream'] === true,
  };
  if (out['stream'] === true) out['stream_options'] = { include_usage: true };

  const maxTokens = numberValue(body['max_output_tokens']);
  if (maxTokens !== undefined) out['max_tokens'] = maxTokens;
  if (typeof body['temperature'] === 'number') out['temperature'] = body['temperature'];
  if (typeof body['top_p'] === 'number') out['top_p'] = body['top_p'];
  if (typeof body['parallel_tool_calls'] === 'boolean') out['parallel_tool_calls'] = body['parallel_tool_calls'];

  const tools = body['tools'];
  if (Array.isArray(tools)) {
    const mapped: JsonObject[] = [];
    for (const tool of tools) {
      if (!isRecord(tool) || tool['type'] !== 'function') continue;
      const name = stringValue(tool['name']);
      if (name === undefined) continue;
      const fn: JsonObject = {
        name,
        parameters: isRecord(tool['parameters']) ? tool['parameters'] : { type: 'object', properties: {} },
      };
      const description = stringValue(tool['description']);
      if (description !== undefined) fn['description'] = description;
      mapped.push({ type: 'function', function: fn });
    }
    if (mapped.length > 0) out['tools'] = mapped;
  }

  const choice = body['tool_choice'];
  if (typeof choice === 'string' && (choice === 'auto' || choice === 'none' || choice === 'required')) {
    out['tool_choice'] = choice;
  } else if (isRecord(choice) && choice['type'] === 'function') {
    const name = stringValue(choice['name']) ?? (isRecord(choice['function']) ? stringValue(choice['function']['name']) : undefined);
    if (name !== undefined) out['tool_choice'] = { type: 'function', function: { name } };
  }
  return out;
}

/** Anthropic Messages request -> Chat Completions request (Messages entry, chat upstream). */
export function messagesToChatRequest(body: JsonObject, upstreamModel: string): JsonObject {
  const messages: JsonObject[] = [];
  const system = body['system'];
  if (typeof system === 'string') {
    if (system.length > 0) messages.push({ role: 'system', content: system });
  } else if (Array.isArray(system)) {
    const text = system
      .filter((block): block is JsonObject => isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string')
      .map((block) => block['text'] as string)
      .join('\n\n');
    if (text.length > 0) messages.push({ role: 'system', content: text });
  }

  const rawMessages = body['messages'];
  if (!Array.isArray(rawMessages)) throw new TranslationError('messages must be an array');
  for (const rawMessage of rawMessages) {
    if (!isRecord(rawMessage)) throw new TranslationError('each message must be an object');
    const role = rawMessage['role'];
    if (role !== 'user' && role !== 'assistant') throw new TranslationError('message role must be "user" or "assistant"');
    const content = rawMessage['content'];
    if (typeof content === 'string') {
      messages.push({ role, content });
      continue;
    }
    if (!Array.isArray(content)) throw new TranslationError('message content must be a string or an array of blocks');

    const texts: string[] = [];
    const toolCalls: JsonObject[] = [];
    const toolResults: JsonObject[] = [];
    for (const rawBlock of content) {
      if (!isRecord(rawBlock)) throw new TranslationError('each content block must be an object');
      const type = rawBlock['type'];
      if (type === 'text') {
        if (typeof rawBlock['text'] === 'string') texts.push(rawBlock['text']);
      } else if (type === 'tool_use') {
        if (role !== 'assistant') throw new TranslationError('tool_use blocks are only valid in assistant messages');
        const id = stringValue(rawBlock['id']);
        const name = stringValue(rawBlock['name']);
        if (id === undefined || name === undefined) throw new TranslationError('tool_use block requires id and name');
        toolCalls.push({ id, type: 'function', function: { name, arguments: argsString(rawBlock['input']) } });
      } else if (type === 'tool_result') {
        if (role !== 'user') throw new TranslationError('tool_result blocks are only valid in user messages');
        const toolUseId = stringValue(rawBlock['tool_use_id']);
        if (toolUseId === undefined) throw new TranslationError('tool_result block requires tool_use_id');
        toolResults.push({ role: 'tool', tool_call_id: toolUseId, content: chatTextOfContent(rawBlock['content']) });
      }
    }
    const text = texts.join('');
    if (role === 'assistant') {
      if (text.length > 0 || toolCalls.length === 0) {
        const message: JsonObject = { role: 'assistant', content: text };
        if (toolCalls.length > 0) message['tool_calls'] = toolCalls;
        messages.push(message);
      } else {
        messages.push({ role: 'assistant', content: null, tool_calls: toolCalls });
      }
    } else {
      for (const result of toolResults) messages.push(result);
      if (text.length > 0) messages.push({ role: 'user', content: text });
    }
  }

  const out: JsonObject = {
    model: upstreamModel,
    messages,
    stream: body['stream'] === true,
  };
  if (out['stream'] === true) out['stream_options'] = { include_usage: true };
  if (typeof body['max_tokens'] === 'number') out['max_tokens'] = body['max_tokens'];
  if (typeof body['temperature'] === 'number') out['temperature'] = body['temperature'];
  if (typeof body['top_p'] === 'number') out['top_p'] = body['top_p'];
  if (Array.isArray(body['stop_sequences'])) out['stop'] = body['stop_sequences'];

  const tools = body['tools'];
  if (Array.isArray(tools)) {
    const mapped: JsonObject[] = [];
    for (const tool of tools) {
      if (!isRecord(tool)) continue;
      const name = stringValue(tool['name']);
      if (name === undefined) continue;
      const fn: JsonObject = {
        name,
        parameters: isRecord(tool['input_schema']) ? tool['input_schema'] : { type: 'object', properties: {} },
      };
      const description = stringValue(tool['description']);
      if (description !== undefined) fn['description'] = description;
      mapped.push({ type: 'function', function: fn });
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
      if (name !== undefined) out['tool_choice'] = { type: 'function', function: { name } };
    }
    if (choice['disable_parallel_tool_use'] === true) out['parallel_tool_calls'] = false;
  }
  return out;
}

function chatUsageFromResponses(usage: unknown): JsonObject | undefined {
  if (!isRecord(usage)) return undefined;
  const input = numberValue(usage['input_tokens']) ?? 0;
  const output = numberValue(usage['output_tokens']) ?? 0;
  const result: JsonObject = { prompt_tokens: input, completion_tokens: output, total_tokens: input + output };
  const details = isRecord(usage['input_tokens_details']) ? usage['input_tokens_details'] : undefined;
  const cached = details !== undefined ? numberValue(details['cached_tokens']) : undefined;
  if (cached !== undefined) result['prompt_tokens_details'] = { cached_tokens: cached };
  return result;
}

function responsesUsageFromChat(usage: unknown): JsonObject | undefined {
  if (!isRecord(usage)) return undefined;
  const prompt = numberValue(usage['prompt_tokens']) ?? 0;
  const completion = numberValue(usage['completion_tokens']) ?? 0;
  const result: JsonObject = { input_tokens: prompt, output_tokens: completion, total_tokens: prompt + completion };
  const details = isRecord(usage['prompt_tokens_details']) ? usage['prompt_tokens_details'] : undefined;
  const cached = details !== undefined ? numberValue(details['cached_tokens']) : undefined;
  if (cached !== undefined) result['input_tokens_details'] = { cached_tokens: cached };
  return result;
}

export function chatCompletionIdFor(upstreamId: unknown): string {
  if (typeof upstreamId === 'string' && upstreamId.length > 0) {
    return upstreamId.startsWith('chatcmpl-') ? upstreamId : `chatcmpl-${upstreamId}`;
  }
  return `chatcmpl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function finishReasonToResponses(status: unknown, incompleteReason: unknown, hasToolCalls: boolean): { status: string; reason?: string } {
  if (status === 'incomplete' || incompleteReason === 'max_output_tokens' || incompleteReason === 'content_filter') {
    return { status: 'incomplete', reason: incompleteReason === 'max_output_tokens' ? 'max_output_tokens' : incompleteReason === 'content_filter' ? 'content_filter' : 'max_output_tokens' };
  }
  void hasToolCalls;
  return { status: 'completed' };
}

/** Responses response object -> Chat Completions response object. */
export function responsesJsonToChatCompletion(payload: JsonObject, requestedModel: string): JsonObject {
  const output = Array.isArray(payload['output']) ? payload['output'] : [];
  let content = '';
  const toolCalls: JsonObject[] = [];
  let hasMessageText = false;
  // Partial (incomplete) responses keep their text but never advertise a
  // truncated tool call as executable.
  const partial = payload['status'] === 'incomplete';
  for (const rawItem of output) {
    if (!isRecord(rawItem)) continue;
    const itemType = rawItem['type'];
    if (itemType === 'message') {
      const text = responsesItemText(rawItem);
      if (text.length > 0) hasMessageText = true;
      content += text;
    } else if (itemType === 'function_call') {
      if (partial) continue;
      const fn = isRecord(rawItem['function']) ? rawItem['function'] : undefined;
      const name = stringValue(rawItem['name']) ?? (fn !== undefined ? stringValue(fn['name']) : undefined) ?? '';
      const callId = stringValue(rawItem['call_id']) ?? stringValue(rawItem['id']) ?? `call_${toolCalls.length}`;
      toolCalls.push({
        id: callId,
        type: 'function',
        function: { name, arguments: argsString(rawItem['arguments']) },
      });
    }
  }
  // Simplified Responses payloads (X5/X6): the text lives in top-level
  // `output_text` / a string message content; never drop it after a 200.
  if (!hasMessageText && typeof payload['output_text'] === 'string' && payload['output_text'].length > 0) {
    content = payload['output_text'];
  }
  const incompleteDetails = isRecord(payload['incomplete_details']) ? payload['incomplete_details'] : {};
  const mapped = finishReasonToResponses(payload['status'], incompleteDetails['reason'], toolCalls.length > 0);
  const finishReason = mapped.status === 'incomplete'
    ? mapped.reason === 'content_filter' ? 'content_filter' : 'length'
    : toolCalls.length > 0 ? 'tool_calls' : 'stop';

  const message: JsonObject = { role: 'assistant', content: content.length > 0 ? content : toolCalls.length > 0 ? null : '' };
  if (toolCalls.length > 0) message['tool_calls'] = toolCalls;
  const completion: JsonObject = {
    id: chatCompletionIdFor(payload['id']),
    object: 'chat.completion',
    created: numberValue(payload['created_at']) ?? Math.floor(Date.now() / 1000),
    model: requestedModel,
    choices: [{ index: 0, message, finish_reason: finishReason }],
  };
  const usage = chatUsageFromResponses(payload['usage']);
  if (usage !== undefined) completion['usage'] = usage;
  return completion;
}

/** Chat Completions response object -> Responses response object. */
export function chatJsonToResponses(payload: JsonObject, requestedModel: string): JsonObject {
  const first = selectChatChoice(payload);
  const message = first !== null && isRecord(first['message']) ? first['message'] : {};
  const text = chatTextOfContent(message['content']);
  const toolCalls = Array.isArray(message['tool_calls']) ? message['tool_calls'] : [];
  const finishReason = first !== null ? stringValue(first['finish_reason']) : undefined;
  const partial = finishReason === 'length' || finishReason === 'content_filter';
  const output: JsonObject[] = [];
  if (text.length > 0) {
    output.push({
      id: `msg_${String(payload['id'] ?? 'chat')}`,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }],
    });
  }
  let index = 0;
  for (const rawCall of toolCalls) {
    if (partial) break;
    if (!isRecord(rawCall)) continue;
    const fn = isRecord(rawCall['function']) ? rawCall['function'] : {};
    const callId = stringValue(rawCall['id']) ?? `call_${index}`;
    output.push({
      id: `fc_${index}`,
      type: 'function_call',
      status: 'completed',
      call_id: callId,
      name: stringValue(fn['name']) ?? '',
      arguments: argsString(fn['arguments']),
    });
    index += 1;
  }
  let status = 'completed';
  let incompleteDetails: JsonObject | undefined;
  if (finishReason === 'length') {
    status = 'incomplete';
    incompleteDetails = { reason: 'max_output_tokens' };
  } else if (finishReason === 'content_filter') {
    status = 'incomplete';
    incompleteDetails = { reason: 'content_filter' };
  }
  const response: JsonObject = {
    id: messageIdFor(payload['id'] === undefined ? undefined : String(payload['id'])),
    object: 'response',
    created_at: numberValue(payload['created']) ?? Math.floor(Date.now() / 1000),
    status,
    model: requestedModel,
    output,
  };
  if (incompleteDetails !== undefined) response['incomplete_details'] = incompleteDetails;
  const usage = responsesUsageFromChat(payload['usage']);
  if (usage !== undefined) response['usage'] = usage;
  return response;
}

/** Chat Completions response object -> Anthropic Messages response object. */
export function chatJsonToAnthropicMessage(payload: JsonObject, requestedModel: string): JsonObject {
  const first = selectChatChoice(payload);
  const message = first !== null && isRecord(first['message']) ? first['message'] : {};
  const text = chatTextOfContent(message['content']);
  const finishReason = first !== null ? stringValue(first['finish_reason']) : undefined;
  const partial = finishReason === 'length' || finishReason === 'content_filter';
  const content: JsonObject[] = [];
  if (text.length > 0) content.push({ type: 'text', text });
  const toolCalls = Array.isArray(message['tool_calls']) ? message['tool_calls'] : [];
  for (const rawCall of toolCalls) {
    if (partial) break;
    if (!isRecord(rawCall)) continue;
    const fn = isRecord(rawCall['function']) ? rawCall['function'] : {};
    content.push({
      type: 'tool_use',
      id: stringValue(rawCall['id']) ?? `toolu_${content.length}`,
      name: stringValue(fn['name']) ?? '',
      input: parseArgumentsToInput(fn['arguments']),
    });
  }
  let stopReason: AnthropicStopReason;
  if (partial) stopReason = finishReason === 'length' ? 'max_tokens' : 'refusal';
  else if (finishReason === 'tool_calls' || content.some((block) => block['type'] === 'tool_use')) stopReason = 'tool_use';
  else stopReason = 'end_turn';
  const rawUsage = isRecord(payload['usage'])
    ? {
        input_tokens: numberValue(payload['usage']['prompt_tokens']) ?? 0,
        output_tokens: numberValue(payload['usage']['completion_tokens']) ?? 0,
        input_tokens_details: isRecord(payload['usage']['prompt_tokens_details']) ? payload['usage']['prompt_tokens_details'] : {},
      }
    : undefined;
  return {
    id: messageIdFor(payload['id'] === undefined ? undefined : String(payload['id'])),
    type: 'message',
    role: 'assistant',
    model: requestedModel,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: anthropicUsage(rawUsage),
  };
}
