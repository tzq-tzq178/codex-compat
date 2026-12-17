/**
 * Hard guards. Every one of these is a budget the tool refuses to exceed even
 * when asked nicely, so a mistaken invocation cannot turn into an accidental
 * load test against somebody's gateway.
 */

export interface Limits {
  /** Total HTTP requests the run may spend across all scenarios. */
  maxRequests: number;
  /**
   * Overall deadline for one exchange, in milliseconds. It covers everything a
   * single scenario request does — connect, response headers, the whole body,
   * and any redirect hop it was asked to follow — and it is *not* cleared when
   * the headers arrive. Clearing it there was the defect that let a gateway
   * which answers instantly and then stalls mid-body hang the tool forever.
   */
  timeoutMs: number;
  /**
   * Gap between two pieces of the response body, in milliseconds. A separate
   * knob on purpose: a stall is a different diagnosis from a slow-but-moving
   * endpoint, and the tool has to be able to name which one it saw.
   */
  idleTimeoutMs: number;
  /** Maximum bytes read from a single response body. */
  maxResponseBytes: number;
  /** Maximum redirects followed before giving up. */
  maxRedirects: number;
  /** Byte budget for an opt-in raw snippet. */
  maxSnippetBytes: number;
}

export const DEFAULT_LIMITS: Limits = {
  // The live suite spends exactly 7 requests: a:1, b:1, c:1, d:3 (one
  // continuation per supported style), e:1. The extended fixture shapes (empty
  // output, minimal event stream, two calls in one response, unknown model) are
  // deliberately not requested over the wire — a healthy endpoint cannot be
  // asked to produce a truncated stream or a lost call_id on command, so those
  // shapes are covered by the mock fail modes and the unit tests instead.
  // Deliberately finite, with one request of headroom: a run against a paid
  // endpoint has to be cheap by default, and raising it is one flag away
  // (--max-requests).
  maxRequests: 8,
  timeoutMs: 30_000,
  idleTimeoutMs: 30_000,
  maxResponseBytes: 2 * 1024 * 1024,
  maxRedirects: 3,
  maxSnippetBytes: 2048,
};

export const ABSOLUTE_LIMITS = {
  maxRequests: 64,
  timeoutMs: 300_000,
  idleTimeoutMs: 300_000,
  maxResponseBytes: 32 * 1024 * 1024,
  maxRedirects: 5,
  maxSnippetBytes: 16 * 1024,
} as const;

export class BudgetExceededError extends Error {
  constructor(
    message: string,
    readonly kind: 'requests' | 'timeout' | 'bytes',
  ) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

/** Clamp a user-supplied limit into the allowed range, warning when clamped. */
export function clampLimit<K extends keyof Limits>(
  key: K,
  value: number | undefined,
  warnings: string[],
): number {
  const fallback = DEFAULT_LIMITS[key];
  if (value === undefined || Number.isNaN(value)) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    warnings.push(`--${kebab(key)} must be a positive number; using default ${fallback}`);
    return fallback;
  }
  const ceiling = ABSOLUTE_LIMITS[key];
  if (value > ceiling) {
    warnings.push(`--${kebab(key)}=${value} exceeds the hard ceiling ${ceiling}; clamped`);
    return ceiling;
  }
  return Math.floor(value);
}

function kebab(key: string): string {
  return key
    .replace(/Ms$/, '')
    .replace(/Bytes$/, '-bytes')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

/** Tracks a shared request budget across the whole run. */
export class RequestBudget {
  private spent = 0;

  constructor(readonly max: number) {}

  get used(): number {
    return this.spent;
  }

  get remaining(): number {
    return Math.max(0, this.max - this.spent);
  }

  /** Reserve one request slot; throws when the budget is exhausted. */
  reserve(scenario: string): void {
    if (this.spent >= this.max) {
      throw new BudgetExceededError(
        `request budget exhausted (${this.max}) before scenario ${scenario}`,
        'requests',
      );
    }
    this.spent += 1;
  }

  /** Reserve only when possible; returns false when out of budget. */
  tryReserve(): boolean {
    if (this.spent >= this.max) return false;
    this.spent += 1;
    return true;
  }
}
