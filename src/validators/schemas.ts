import { z } from 'zod';

/**
 * Zod schemas for the Responses API envelopes we actually inspect.
 *
 * These are intentionally permissive: a gateway that adds fields is fine, a
 * gateway that renames a required field is not. Every schema uses `.passthrough()`
 * so unknown-but-harmless extensions never fail a run.
 */

export const UsageSchema = z
  .object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    total_tokens: z.number().optional(),
  })
  .passthrough();

export const OutputTextContentSchema = z
  .object({
    type: z.literal('output_text'),
    text: z.string(),
    annotations: z.array(z.unknown()).optional(),
  })
  .passthrough();

export const RefusalContentSchema = z
  .object({
    type: z.literal('refusal'),
    refusal: z.string(),
  })
  .passthrough();

export const MessageItemSchema = z
  .object({
    type: z.literal('message'),
    id: z.string().optional(),
    role: z.enum(['assistant', 'user', 'system', 'developer']).optional(),
    status: z.string().optional(),
    content: z.array(z.union([OutputTextContentSchema, RefusalContentSchema, z.object({ type: z.string() }).passthrough()])),
  })
  .passthrough();

export const FunctionCallItemSchema = z
  .object({
    type: z.literal('function_call'),
    id: z.string().optional(),
    call_id: z.string().optional(),
    name: z.string().optional(),
    arguments: z.string().optional(),
    status: z.string().optional(),
  })
  .passthrough();

export const ReasoningItemSchema = z
  .object({
    type: z.literal('reasoning'),
    id: z.string().optional(),
    summary: z.array(z.unknown()).optional(),
  })
  .passthrough();

export const KnownOutputItemSchema = z.union([
  MessageItemSchema,
  FunctionCallItemSchema,
  ReasoningItemSchema,
  z.object({ type: z.string() }).passthrough(),
]);

export const ResponseEnvelopeSchema = z
  .object({
    id: z.string().optional(),
    object: z.string().optional(),
    created_at: z.number().optional(),
    status: z.string().optional(),
    model: z.string().optional(),
    output: z.array(z.unknown()).optional(),
    output_text: z.string().optional(),
    usage: UsageSchema.nullable().optional(),
    error: z.unknown().nullable().optional(),
    incomplete_details: z.unknown().nullable().optional(),
    previous_response_id: z.string().nullable().optional(),
  })
  .passthrough();

export const ErrorEnvelopeSchema = z
  .object({
    error: z
      .object({
        message: z.string().optional(),
        type: z.string().optional(),
        code: z.string().nullable().optional(),
        param: z.string().nullable().optional(),
      })
      .passthrough()
      .optional(),
    message: z.string().optional(),
    detail: z.unknown().optional(),
  })
  .passthrough();

/** Event types the Responses API is known to emit. Used for classification. */
export const RESPONSE_EVENT_TYPES = [
  'response.created',
  'response.in_progress',
  'response.queued',
  'response.output_item.added',
  'response.output_item.done',
  'response.content_part.added',
  'response.content_part.done',
  'response.output_text.delta',
  'response.output_text.done',
  'response.refusal.delta',
  'response.refusal.done',
  'response.function_call_arguments.delta',
  'response.function_call_arguments.done',
  'response.reasoning_summary_text.delta',
  'response.reasoning_summary_text.done',
  'response.reasoning_summary_part.added',
  'response.reasoning_summary_part.done',
  'response.completed',
  'response.failed',
  'response.incomplete',
  'error',
] as const;

export type KnownResponseEventType = (typeof RESPONSE_EVENT_TYPES)[number];

const KNOWN = new Set<string>(RESPONSE_EVENT_TYPES);

export function isKnownEventType(type: string): boolean {
  return KNOWN.has(type);
}

/** The output item types this tool recognises; the single source for item-type checks. */
export const KNOWN_ITEM_TYPES = new Set([
  'message',
  'function_call',
  'function_call_output',
  'reasoning',
  'web_search_call',
  'file_search_call',
  'computer_call',
  'image_generation_call',
  'code_interpreter_call',
  'local_shell_call',
  'mcp_call',
  'mcp_list_tools',
  'mcp_approval_request',
]);

export const TERMINAL_EVENT_TYPES = new Set(['response.completed', 'response.failed', 'response.incomplete', 'error']);

export const OPTIONAL_INTERMEDIATE_EVENT_TYPES = new Set([
  'response.content_part.added',
  'response.content_part.done',
  'response.output_text.done',
  'response.refusal.delta',
  'response.refusal.done',
  'response.reasoning_summary_text.delta',
  'response.reasoning_summary_text.done',
  'response.reasoning_summary_part.added',
  'response.reasoning_summary_part.done',
]);

/** One battery of safe parsers so callers never touch JSON.parse directly. */
export function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseResponseEnvelope(value: unknown): ParseResult<z.infer<typeof ResponseEnvelopeSchema>> {
  const result = ResponseEnvelopeSchema.safeParse(value);
  if (!result.success) return { ok: false, error: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  return { ok: true, value: result.data };
}

export function parseMessageItem(value: unknown): ParseResult<z.infer<typeof MessageItemSchema>> {
  const result = MessageItemSchema.safeParse(value);
  if (!result.success) return { ok: false, error: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  return { ok: true, value: result.data };
}

export function parseFunctionCallItem(value: unknown): ParseResult<z.infer<typeof FunctionCallItemSchema>> {
  const result = FunctionCallItemSchema.safeParse(value);
  if (!result.success) return { ok: false, error: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  return { ok: true, value: result.data };
}

export function parseErrorEnvelope(value: unknown): ParseResult<z.infer<typeof ErrorEnvelopeSchema>> {
  const result = ErrorEnvelopeSchema.safeParse(value);
  if (!result.success) return { ok: false, error: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  return { ok: true, value: result.data };
}
