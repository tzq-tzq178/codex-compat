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

/** Validation work limits for one untrusted value (see validationBudgetProblem). */
const MAX_VALIDATION_NODES = 20_000;
const MAX_VALIDATION_ARRAY_ITEMS = 5_000;
const MAX_VALIDATION_DEPTH = 200;
const MAX_VALIDATION_STRING_LENGTH = 16 * 1024 * 1024;
const MAX_PARSE_ERROR_CHARS = 240;

interface ValidationBudget {
  nodes: number;
}

/**
 * Parsing work spent on one untrusted root object is cumulative: the same response object is parsed by
 * the envelope check and again per item, so each root carries one budget instead of resetting per call.
 */
const validationBudgets = new WeakMap<object, ValidationBudget>();

function budgetFor(value: unknown): ValidationBudget {
  if (value !== null && typeof value === 'object') {
    const known = validationBudgets.get(value);
    if (known !== undefined) return known;
    const fresh: ValidationBudget = { nodes: 0 };
    validationBudgets.set(value, fresh);
    return fresh;
  }
  return { nodes: 0 };
}

/**
 * Bounded, iterative pre-check run before Zod sees untrusted data. Zod walks the whole value; a body
 * from a hostile or broken gateway could otherwise dictate an unbounded amount of validation work.
 * Returns a short deterministic problem string, or null when the value is within budget. Unknown extra
 * fields are never rejected here — only size, array length, nesting and total node count are bounded.
 */
export function validationBudgetProblem(value: unknown): string | null {
  const budget = budgetFor(value);
  const stack: Array<{ value: unknown; depth: number }> = [];
  const push = (item: unknown, depth: number): string | null => {
    budget.nodes += 1;
    if (budget.nodes > MAX_VALIDATION_NODES) return `value exceeds the validation work budget of ${MAX_VALIDATION_NODES} nodes`;
    if (depth > MAX_VALIDATION_DEPTH) return `value exceeds the nesting depth limit of ${MAX_VALIDATION_DEPTH}`;
    stack.push({ value: item, depth });
    return null;
  };
  const rootProblem = push(value, 0);
  if (rootProblem !== null) return rootProblem;
  while (stack.length > 0) {
    const frame = stack.pop() as { value: unknown; depth: number };
    const current = frame.value;
    if (typeof current === 'string') {
      if (current.length > MAX_VALIDATION_STRING_LENGTH) return `value contains a string longer than ${MAX_VALIDATION_STRING_LENGTH} characters`;
      continue;
    }
    if (current === null || typeof current !== 'object') continue;
    if (Array.isArray(current)) {
      if (current.length > MAX_VALIDATION_ARRAY_ITEMS) return `value contains an array longer than ${MAX_VALIDATION_ARRAY_ITEMS} items`;
      for (let index = current.length - 1; index >= 0; index -= 1) {
        const problem = push(current[index], frame.depth + 1);
        if (problem !== null) return problem;
      }
      continue;
    }
    const keys = Object.keys(current);
    if (keys.length > MAX_VALIDATION_ARRAY_ITEMS) return `value contains an object with more than ${MAX_VALIDATION_ARRAY_ITEMS} keys`;
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      const key = keys[index];
      if (key === undefined) continue;
      const problem = push((current as Record<string, unknown>)[key], frame.depth + 1);
      if (problem !== null) return problem;
    }
  }
  return null;
}

/** Issue text is bounded: a failed validation must not echo an unbounded path/issue list back. */
function formatIssues(error: z.ZodError): string {
  let text = '';
  for (const issue of error.issues) {
    const part = `${issue.path.join('.')}: ${issue.message}`;
    const separator = text.length === 0 ? '' : '; ';
    if (text.length + separator.length + part.length > MAX_PARSE_ERROR_CHARS) {
      const room = MAX_PARSE_ERROR_CHARS - text.length - separator.length - 1;
      if (room > 0) text += `${separator}${part.slice(0, room)}…`;
      else if (text.length < MAX_PARSE_ERROR_CHARS - 1) text += '…';
      break;
    }
    text += `${separator}${part}`;
  }
  return text;
}

export function parseResponseEnvelope(value: unknown): ParseResult<z.infer<typeof ResponseEnvelopeSchema>> {
  const excessive = validationBudgetProblem(value);
  if (excessive !== null) return { ok: false, error: excessive };
  const result = ResponseEnvelopeSchema.safeParse(value);
  if (!result.success) return { ok: false, error: formatIssues(result.error) };
  return { ok: true, value: result.data };
}

export function parseMessageItem(value: unknown): ParseResult<z.infer<typeof MessageItemSchema>> {
  const excessive = validationBudgetProblem(value);
  if (excessive !== null) return { ok: false, error: excessive };
  const result = MessageItemSchema.safeParse(value);
  if (!result.success) return { ok: false, error: formatIssues(result.error) };
  return { ok: true, value: result.data };
}

export function parseFunctionCallItem(value: unknown): ParseResult<z.infer<typeof FunctionCallItemSchema>> {
  const excessive = validationBudgetProblem(value);
  if (excessive !== null) return { ok: false, error: excessive };
  const result = FunctionCallItemSchema.safeParse(value);
  if (!result.success) return { ok: false, error: formatIssues(result.error) };
  return { ok: true, value: result.data };
}

export function parseErrorEnvelope(value: unknown): ParseResult<z.infer<typeof ErrorEnvelopeSchema>> {
  const excessive = validationBudgetProblem(value);
  if (excessive !== null) return { ok: false, error: excessive };
  const result = ErrorEnvelopeSchema.safeParse(value);
  if (!result.success) return { ok: false, error: formatIssues(result.error) };
  return { ok: true, value: result.data };
}
