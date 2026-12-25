/**
 * The single redaction layer.
 *
 * Every string that can reach a terminal, a file, a report or a log line goes
 * through `Redactor`. Nothing else in the codebase is allowed to implement its
 * own scrubbing, because scattered `replace()` calls are exactly how one
 * forgotten path leaks a key.
 *
 * Redaction is value-based first (we know the literal secrets we hold) and
 * pattern-based second (for secrets that arrived inside a response body).
 */

import { createHash } from 'node:crypto';
import { secretForms } from './secret-forms.js';

export {
  MIN_SCRUBBABLE_SECRET,
  containsAnySecretForm,
  containsSecretForm,
  secretForms,
} from './secret-forms.js';

export const PLACEHOLDER = '[REDACTED]';

/** The pre-P0-8 host masking form, still exported for readers that check for it. */
export const HOST_PLACEHOLDER = '[REDACTED-HOST]';

/**
 * P0-8 (D-02 方案甲): a registered host is masked into a form a reader can still recognise.
 *
 * `[REDACTED-HOST]` told a reader nothing: two reports of the same gateway could not be told
 * apart, which is what made a redacted report unrecognisable. 方案甲 keeps the *shape* — a
 * readable prefix, five hex characters derived from the full host (stable, so one host always
 * masks to one value and two reports can be compared), and the remaining domain segments — while
 * the host's own first label never appears. An IP literal has no domain to keep, so it becomes
 * `ip-<hash>`.
 */
export function readableHost(host: string): string {
  const hash = createHash('sha256').update(host.toLowerCase()).digest('hex').slice(0, 5);
  const bracketed = host.startsWith('[');
  const withoutPort = bracketed ? host : host.replace(/:\d+$/, '');
  if (bracketed || /^\d{1,3}(\.\d{1,3}){3}$/.test(withoutPort) || withoutPort.includes(':')) {
    return `ip-${hash}`;
  }
  const port = host.slice(withoutPort.length);
  const tail = withoutPort.split('.').slice(1).join('.');
  return tail === '' ? `endpoint-${hash}${port}` : `endpoint-${hash}.${tail}${port}`;
}

/** Header names whose values are always masked. */
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'api-key',
  'x-api-key',
  'openai-api-key',
  'cookie',
  'set-cookie',
  'x-auth-token',
  'x-access-token',
  'x-forwarded-authorization',
]);

/** Result of masking a header bag. */
export interface RedactedHeaders {
  values: Record<string, string>;
  masked: string[];
}

/** Keys inside JSON bodies that look like credentials. */
const SENSITIVE_KEY_PATTERN =
  /(api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|secret|password|passwd|credential|authorization|bearer|session[-_]?id|client[-_]?secret|private[-_]?key)/i;

/** Query parameters that must never be printed verbatim. */
const SENSITIVE_QUERY_PATTERN =
  /^(api[-_]?key|key|token|access[-_]?token|auth|authorization|signature|sig|password|secret|session|sid|code)$/i;

/** Patterns for secrets that show up inside arbitrary text. */
const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'openai-key', re: /\bsk-[A-Za-z0-9_-]{12,}\b/g },
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g },
  { name: 'bearer', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi },
  { name: 'basic-auth', re: /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: 'aws-akid', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'gcp-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'private-key-block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: 'json-secret-field', re: /"(?:api_?key|token|secret|password|authorization)"\s*:\s*"[^"]*"/gi },
];

export interface RedactorOptions {
  /** Extra literal values to mask verbatim (env values, user-supplied names). */
  literals?: string[];
  /** Host names to mask, e.g. a real gateway domain. */
  hosts?: string[];
}

export class Redactor {
  private readonly literals: string[] = [];
  private readonly hosts: string[] = [];
  private readonly masks = new Map<string, number>();
  private readonly forms = new Map<string, string[]>();

  /** Literal plus its common encoded/escaped shapes, longest first (cached). */
  private formsFor(literal: string): string[] {
    let forms = this.forms.get(literal);
    if (forms === undefined) {
      forms = secretForms(literal);
      this.forms.set(literal, forms);
    }
    return forms;
  }

  constructor(options: RedactorOptions = {}) {
    for (const literal of options.literals ?? []) this.addLiteral(literal);
    for (const host of options.hosts ?? []) this.addHost(host);
  }

  /** Register a literal secret. Values shorter than 6 chars are ignored. */
  addLiteral(value: string | undefined | null): void {
    if (!value) return;
    const trimmed = value.trim();
    if (trimmed.length < 6) return;
    if (this.literals.includes(trimmed)) return;
    this.literals.push(trimmed);
  }

  addHost(host: string | undefined | null): void {
    if (!host) return;
    const trimmed = host.trim().toLowerCase();
    if (trimmed.length < 3 || trimmed.includes(' ')) return;
    if (this.hosts.includes(trimmed)) return;
    this.hosts.push(trimmed);
  }

  /** How many times a given literal was masked (audit signal). */
  count(key: string): number {
    return this.masks.get(key) ?? 0;
  }

  /** True when the text still contains a known literal secret (any common encoded form too). */
  leaks(text: string): boolean {
    const lowered = text.toLowerCase();
    return this.literals.some((literal) => {
      if (text.includes(literal) || lowered.includes(literal.toLowerCase())) return true;
      return this.formsFor(literal).some((form) => text.includes(form) || lowered.includes(form.toLowerCase()));
    });
  }

  private bump(key: string): void {
    this.masks.set(key, (this.masks.get(key) ?? 0) + 1);
  }

  /**
   * Replace only registered literal secrets (and their common encoded/escaped
   * forms); no pattern pass. Use this on protocol payloads, where a generic
   * pattern could alter a legitimate field.
   */
  literalText(input: string | undefined | null): string {
    if (!input) return '';
    let out = input;
    for (const literal of this.literals) {
      let hit = false;
      for (const form of this.formsFor(literal)) {
        if (out.includes(form)) {
          out = out.split(form).join(PLACEHOLDER);
          hit = true;
        }
      }
      if (hit) this.bump('literal');
    }
    return out;
  }

  text(input: string | undefined | null): string {
    if (!input) return '';
    let out = this.literalText(input);
    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern.re, (_match, ...rest: unknown[]) => {
        this.bump(pattern.name);
        // Preserve capture groups when the pattern has them, so structural
        // context like `"api_key": "..."` keeps its key name.
        const groups = rest.slice(0, -2) as Array<string | undefined>;
        if (groups.length > 0 && typeof groups[0] === 'string' && groups[0].length > 0) {
          const whole = _match as string;
          const group = groups[0];
          return whole.replace(group, PLACEHOLDER);
        }
        return PLACEHOLDER;
      });
    }
    for (const host of this.hosts) {
      const re = new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      if (re.test(out)) {
        out = out.replace(re, () => readableHost(host));
        this.bump('host');
      }
    }
    return out;
  }

  headers(headers: Record<string, string> | Headers): RedactedHeaders {
    const masked: string[] = [];
    const values: Record<string, string> = {};
    const entries: Array<[string, string]> =
      typeof Headers !== 'undefined' && headers instanceof Headers ? [...headers.entries()] : Object.entries(headers);
    for (const [rawName, value] of entries) {
      const name = rawName.toLowerCase();
      if (SENSITIVE_HEADERS.has(name)) {
        values[rawName] = PLACEHOLDER;
        masked.push(rawName);
        this.bump('header');
        continue;
      }
      values[rawName] = this.text(value);
    }
    return { values, masked };
  }

  /** Mask a URL: credentials, sensitive query values and registered hosts. */
  url(input: string): string {
    if (!input) return '';
    let parsed: URL;
    try {
      parsed = new URL(input);
    } catch {
      return this.text(input);
    }
    if (parsed.username || parsed.password) {
      parsed.username = PLACEHOLDER;
      parsed.password = PLACEHOLDER;
      this.bump('url-credentials');
    }
    for (const [key] of [...parsed.searchParams.entries()]) {
      if (SENSITIVE_QUERY_PATTERN.test(key)) {
        parsed.searchParams.set(key, PLACEHOLDER);
        this.bump('url-query');
      }
    }
    let out = parsed.toString();
    for (const host of this.hosts) {
      const re = new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      if (re.test(out)) {
        out = out.replace(re, () => readableHost(host));
        this.bump('host');
      }
    }
    return out;
  }

  /** Deep-clone a JSON value, masking sensitive keys anywhere in the tree. */
  json<T>(value: T, depth = 0): T {
    if (depth > 12) return PLACEHOLDER as unknown as T;
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return this.text(value) as unknown as T;
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
      return value.map((item) => this.json(item, depth + 1)) as unknown as T;
    }
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
          out[key] = PLACEHOLDER;
          this.bump('json-key');
        } else {
          out[key] = this.json(item, depth + 1);
        }
      }
      return out as unknown as T;
    }
    return value;
  }

  /** Truncate to a byte budget, always cutting on a character boundary. */
  truncate(input: string, maxBytes: number): { text: string; truncated: boolean; bytes: number } {
    const bytes = Buffer.byteLength(input, 'utf8');
    if (bytes <= maxBytes) return { text: input, truncated: false, bytes };
    let out = '';
    let used = 0;
    for (const char of input) {
      const size = Buffer.byteLength(char, 'utf8');
      if (used + size > maxBytes) break;
      out += char;
      used += size;
    }
    return { text: `${out}…`, truncated: true, bytes };
  }
}

/** Mask a single secret-ish value with a stable length hint, for debugging. */
export function maskValue(value: string): string {
  if (!value) return PLACEHOLDER;
  if (value.length <= 4) return PLACEHOLDER;
  return `${PLACEHOLDER}(len=${value.length})`;
}
