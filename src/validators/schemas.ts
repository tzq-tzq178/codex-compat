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

interface StructureInspection {
  nodes: number;
  problem: string | null;
}

/**
 * Bounded, iterative inspection of one value tree. The walk is deliberately pure: repeating it, doing
 * it in a different order, or re-entering it from a getter can never change an answer. The optional
 * member set only records identities for a single response's validation scope; it never stores the
 * budget or the parse result, so a changed object is not mistaken for a previously accepted one.
 */
function inspectStructure(value: unknown, members?: WeakSet<object>): StructureInspection {
  let nodes = 0;
  const stack: Array<{ value: unknown; depth: number }> = [];
  const push = (item: unknown, depth: number): string | null => {
    nodes += 1;
    if (nodes > MAX_VALIDATION_NODES) return `value exceeds the validation work budget of ${MAX_VALIDATION_NODES} nodes`;
    if (depth > MAX_VALIDATION_DEPTH) return `value exceeds the nesting depth limit of ${MAX_VALIDATION_DEPTH}`;
    stack.push({ value: item, depth });
    return null;
  };
  const rootProblem = push(value, 0);
  if (rootProblem !== null) return { nodes, problem: rootProblem };
  while (stack.length > 0) {
    const frame = stack.pop() as { value: unknown; depth: number };
    const current = frame.value;
    if (typeof current === 'string') {
      if (current.length > MAX_VALIDATION_STRING_LENGTH) {
        return { nodes, problem: `value contains a string longer than ${MAX_VALIDATION_STRING_LENGTH} characters` };
      }
      continue;
    }
    if (current === null || typeof current !== 'object') continue;
    members?.add(current);
    if (Array.isArray(current)) {
      if (current.length > MAX_VALIDATION_ARRAY_ITEMS) {
        return { nodes, problem: `value contains an array longer than ${MAX_VALIDATION_ARRAY_ITEMS} items` };
      }
      for (let index = current.length - 1; index >= 0; index -= 1) {
        const problem = push(current[index], frame.depth + 1);
        if (problem !== null) return { nodes, problem };
      }
      continue;
    }
    const keys = Object.keys(current);
    if (keys.length > MAX_VALIDATION_ARRAY_ITEMS) {
      return { nodes, problem: `value contains an object with more than ${MAX_VALIDATION_ARRAY_ITEMS} keys` };
    }
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      const key = keys[index];
      if (key === undefined) continue;
      const problem = push((current as Record<string, unknown>)[key], frame.depth + 1);
      if (problem !== null) return { nodes, problem };
    }
  }
  return { nodes, problem: null };
}

/**
 * Bounded, iterative pre-check run before Zod sees untrusted data. Zod walks the whole value; a body
 * from a hostile or broken gateway could otherwise dictate an unbounded amount of validation work.
 * Returns a short deterministic problem string, or null when the value is within budget. Unknown extra
 * fields are never rejected here — only size, array length, nesting and total node count are bounded.
 *
 * This is a *structure* check, not a usage counter: no state is attached to the value, so one parser
 * call cannot consume another call's budget. For envelope + item validation, use ValidationScope.
 */
export function validationBudgetProblem(value: unknown): string | null {
  return inspectStructure(value).problem;
}

/** Count every node below an already-inspected value; iterative for the same reason as the pre-check. */
function countNodes(value: unknown): number {
  let nodes = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    nodes += 1;
    if (typeof current === 'string' || current === null || typeof current !== 'object') continue;
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }
    const keys = Object.keys(current);
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      const key = keys[index];
      if (key === undefined) continue;
      stack.push((current as Record<string, unknown>)[key]);
    }
  }
  return nodes;
}

/** The largest union below is message.content's three alternatives. A bound must include that factor. */
const MAX_SCHEMA_UNION_BRANCHES = 3;

export interface ValidationScopeWork {
  /** Nodes counted before the root inspection completed or rejected the structure. */
  readonly rootNodes: number;
  /** Number of Zod safeParse calls charged in this scope. */
  readonly schemaCalls: number;
  /** Nodes in the inputs handed to those calls. Envelope and item subtrees are charged separately. */
  readonly schemaInputNodes: number;
  /** Conservative ceiling: every charged input node may be visited once per union branch. */
  readonly schemaWorkCeiling: number;
  readonly maxUnionBranches: number;
}

/**
 * Short-lived validation state for one untrusted root and its items.
 *
 * The root is inspected exactly once. Every parser call in the scope then reuses that bounded
 * structure, while Zod still validates each item itself. The work counter is diagnostic: it records
 * what was actually handed to Zod. A message item is parsed at most once by its caller, so the total
 * work is at most root nodes (envelope) + the disjoint item nodes (items), times the fixed union
 * factor — never a sum of repeated subtree budgets. The scope is not a cache, is never global, and
 * rejects objects that were not part of the inspected root.
 */
export class ValidationScope {
  private readonly rootValue: unknown;
  private readonly inspected: StructureInspection;
  private readonly members = new WeakSet<object>();
  private schemaCalls = 0;
  private schemaInputNodes = 0;
  private rootEntered = false;

  constructor(root: unknown) {
    this.rootValue = root;
    this.inspected = inspectStructure(root, this.members);
  }

  /** Non-null when the root itself failed the structure check; all parses in the scope then fail. */
  get problem(): string | null {
    return this.inspected.problem;
  }

  get work(): ValidationScopeWork {
    return {
      rootNodes: this.inspected.nodes,
      schemaCalls: this.schemaCalls,
      schemaInputNodes: this.schemaInputNodes,
      schemaWorkCeiling: this.schemaInputNodes * MAX_SCHEMA_UNION_BRANCHES,
      maxUnionBranches: MAX_SCHEMA_UNION_BRANCHES,
    };
  }

  /** Charge the one root parse. The caller must pass the exact value the scope was built for. */
  enterRoot(value: unknown): string | null {
    if (this.inspected.problem !== null) return this.inspected.problem;
    if (value !== this.rootValue) return 'value is not the root of this validation scope';
    if (this.rootEntered) return 'validation scope has already parsed its root';
    this.rootEntered = true;
    this.charge(this.inspected.nodes);
    return null;
  }

  /** Charge one item parse. The item must be an identity discovered during the root inspection. */
  enterChild(value: unknown): string | null {
    if (this.inspected.problem !== null) return this.inspected.problem;
    if (value !== null && typeof value === 'object' && !this.members.has(value)) {
      return 'value is not part of the validated response';
    }
    this.charge(countNodes(value));
    return null;
  }

  private charge(nodes: number): void {
    this.schemaCalls += 1;
    this.schemaInputNodes += nodes;
  }
}

function beginValidation(value: unknown, scope: ValidationScope | undefined, root: boolean): string | null {
  if (scope !== undefined) return root ? scope.enterRoot(value) : scope.enterChild(value);
  return validationBudgetProblem(value);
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

export function parseResponseEnvelope(
  value: unknown,
  scope?: ValidationScope,
): ParseResult<z.infer<typeof ResponseEnvelopeSchema>> {
  const excessive = beginValidation(value, scope, true);
  if (excessive !== null) return { ok: false, error: excessive };
  const result = ResponseEnvelopeSchema.safeParse(value);
  if (!result.success) return { ok: false, error: formatIssues(result.error) };
  return { ok: true, value: result.data };
}

export function parseMessageItem(
  value: unknown,
  scope?: ValidationScope,
): ParseResult<z.infer<typeof MessageItemSchema>> {
  const excessive = beginValidation(value, scope, false);
  if (excessive !== null) return { ok: false, error: excessive };
  const result = MessageItemSchema.safeParse(value);
  if (!result.success) return { ok: false, error: formatIssues(result.error) };
  return { ok: true, value: result.data };
}

export function parseFunctionCallItem(
  value: unknown,
  scope?: ValidationScope,
): ParseResult<z.infer<typeof FunctionCallItemSchema>> {
  const excessive = beginValidation(value, scope, false);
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
