/**
 * Bounded, streaming redaction for bytes on their way to a gateway client.
 *
 * F06: an upstream error body can echo the credential the gateway used for that
 * request. Plain JSON error bodies go through `Redactor.text`; streaming bodies
 * (including native byte pass-through) are scrubbed here, chunk by chunk, so the
 * credential never reaches the downstream response.
 *
 * The scrubber holds back only bytes that are a proper prefix of a registered
 * secret. A stream that contains no secret is therefore relayed chunk for chunk
 * without waiting for a frame boundary and without buffering the whole body.
 */
import { PLACEHOLDER } from './redact.js';

/** Encodings a credential commonly appears in when an upstream quotes it back. */
function secretVariants(secret: string): string[] {
  const trimmed = secret.trim();
  if (trimmed.length === 0) return [];
  const variants = new Set<string>([trimmed]);
  try {
    variants.add(encodeURIComponent(trimmed));
  } catch {
    // lone surrogates: only the literal is used
  }
  variants.add(JSON.stringify(trimmed).slice(1, -1));
  return [...variants];
}

interface Hit {
  index: number;
  length: number;
}

export class SecretStreamScrubber {
  private readonly needles: Buffer[];
  private readonly maxNeedle: number;
  private pending: Buffer = Buffer.alloc(0);

  constructor(secrets: readonly string[]) {
    const seen = new Set<string>();
    const needles: Buffer[] = [];
    for (const secret of secrets) {
      for (const variant of secretVariants(secret)) {
        if (variant.length < 6 || seen.has(variant)) continue;
        seen.add(variant);
        needles.push(Buffer.from(variant, 'utf8'));
      }
    }
    needles.sort((a, b) => b.length - a.length);
    this.needles = needles;
    const longest = needles[0];
    this.maxNeedle = longest === undefined ? 0 : longest.length;
  }

  get active(): boolean {
    return this.needles.length > 0;
  }

  push(chunk: Uint8Array): Uint8Array {
    if (this.needles.length === 0) return chunk;
    if (chunk.byteLength === 0) return chunk;
    const incoming = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const input = this.pending.length > 0 ? Buffer.concat([this.pending, incoming]) : incoming;
    const out: Buffer[] = [];
    let cursor = 0;
    for (;;) {
      const hit = this.earliest(input, cursor);
      if (hit === null) break;
      if (hit.index > cursor) out.push(input.subarray(cursor, hit.index));
      out.push(Buffer.from(PLACEHOLDER, 'utf8'));
      cursor = hit.index + hit.length;
    }
    const rest = input.subarray(cursor);
    const hold = this.holdBackLength(rest);
    if (rest.length > hold) out.push(rest.subarray(0, rest.length - hold));
    this.pending = hold > 0 ? Buffer.from(rest.subarray(rest.length - hold)) : Buffer.alloc(0);
    if (out.length === 0) return Buffer.alloc(0);
    if (out.length === 1) {
      const only = out[0];
      return only === undefined ? Buffer.alloc(0) : only;
    }
    return Buffer.concat(out);
  }

  /** Emit the held-back tail. It is shorter than any secret, so it needs no scrub. */
  end(): Uint8Array {
    const tail = this.pending;
    this.pending = Buffer.alloc(0);
    return tail;
  }

  private earliest(input: Buffer, from: number): Hit | null {
    let best: Hit | null = null;
    for (const needle of this.needles) {
      const index = input.indexOf(needle, from);
      if (index < 0) continue;
      if (best === null || index < best.index) best = { index, length: needle.length };
    }
    return best;
  }

  /** Longest suffix of `rest` that is a proper prefix of a registered secret. */
  private holdBackLength(rest: Buffer): number {
    const max = Math.min(rest.length, this.maxNeedle - 1);
    for (let length = max; length > 0; length -= 1) {
      const suffix = rest.subarray(rest.length - length);
      for (const needle of this.needles) {
        if (needle.length > length && suffix.equals(needle.subarray(0, length))) return length;
      }
    }
    return 0;
  }
}
