/**
 * Bounded, streaming redaction for bytes on their way to a gateway client.
 *
 * F06: an upstream error body can echo the credential the gateway used for that
 * request. Plain JSON error bodies go through `Redactor.text`; streaming bodies
 * (including native byte pass-through) are scrubbed here, chunk by chunk, so the
 * credential never reaches the downstream response.
 *
 * Two credential classes share this scrubber:
 *   - values of at least `MIN_SCRUBBABLE_SECRET` characters are replaced, in
 *     every common encoded form (`secretForms`), with `[REDACTED]`;
 *   - shorter values cannot be replaced without shredding ordinary protocol
 *     content, so seeing any form of one *blocks* the stream instead. The caller
 *     sees `isBlocked`, stops relaying and ends the response with a safe error
 *     frame that never quotes upstream text.
 *
 * The scrubber holds back only bytes that are a proper prefix of a registered
 * secret. A stream that contains no secret is therefore relayed chunk for chunk
 * without waiting for a frame boundary and without buffering the whole body.
 */
import { MIN_SCRUBBABLE_SECRET, PLACEHOLDER, secretForms } from './redact.js';

interface Needle {
  bytes: Buffer;
  /** True for a credential too short to scrub: seeing it stops the stream. */
  block: boolean;
}

interface Hit {
  index: number;
  needle: Needle;
}

export class SecretStreamScrubber {
  private readonly needles: Needle[];
  private readonly maxNeedle: number;
  private pending: Buffer = Buffer.alloc(0);
  private blocked = false;

  constructor(secrets: readonly string[]) {
    const seen = new Set<string>();
    const needles: Needle[] = [];
    for (const secret of secrets) {
      const trimmed = secret.trim();
      if (trimmed.length === 0) continue;
      const block = trimmed.length < MIN_SCRUBBABLE_SECRET;
      for (const variant of secretForms(trimmed)) {
        if (block) {
          if (variant.length === 0 || seen.has(variant)) continue;
          seen.add(variant);
          needles.push({ bytes: Buffer.from(variant, 'utf8'), block: true });
        } else {
          if (variant.length < MIN_SCRUBBABLE_SECRET || seen.has(variant)) continue;
          seen.add(variant);
          needles.push({ bytes: Buffer.from(variant, 'utf8'), block: false });
        }
      }
    }
    needles.sort((a, b) => b.bytes.length - a.bytes.length);
    this.needles = needles;
    const longest = needles[0];
    this.maxNeedle = longest === undefined ? 0 : longest.bytes.length;
  }

  get active(): boolean {
    return this.needles.length > 0;
  }

  /** True once a short credential (or one of its encoded forms) was seen. */
  get isBlocked(): boolean {
    return this.blocked;
  }

  push(chunk: Uint8Array): Uint8Array {
    if (this.needles.length === 0) return chunk;
    if (this.blocked) return Buffer.alloc(0);
    if (chunk.byteLength === 0) return chunk;
    const incoming = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const input = this.pending.length > 0 ? Buffer.concat([this.pending, incoming]) : incoming;
    const out: Buffer[] = [];
    let cursor = 0;
    for (;;) {
      const hit = this.earliest(input, cursor);
      if (hit === null) break;
      if (hit.needle.block) {
        // Never relay any part of a chunk (or held prefix) that carries a
        // credential we cannot replace safely; the caller ends the stream.
        this.blocked = true;
        this.pending = Buffer.alloc(0);
        return Buffer.alloc(0);
      }
      if (hit.index > cursor) out.push(input.subarray(cursor, hit.index));
      out.push(Buffer.from(PLACEHOLDER, 'utf8'));
      cursor = hit.index + hit.needle.bytes.length;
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

  /** Emit the held-back tail. A blocked stream emits nothing further. */
  end(): Uint8Array {
    const tail = this.blocked ? Buffer.alloc(0) : this.pending;
    this.pending = Buffer.alloc(0);
    return tail;
  }

  private earliest(input: Buffer, from: number): Hit | null {
    let best: Hit | null = null;
    for (const needle of this.needles) {
      const index = input.indexOf(needle.bytes, from);
      if (index < 0) continue;
      if (best === null || index < best.index) best = { index, needle };
    }
    return best;
  }

  /** Longest suffix of `rest` that is a proper prefix of a registered secret. */
  private holdBackLength(rest: Buffer): number {
    const max = Math.min(rest.length, this.maxNeedle - 1);
    for (let length = max; length > 0; length -= 1) {
      const suffix = rest.subarray(rest.length - length);
      for (const needle of this.needles) {
        if (needle.bytes.length > length && suffix.equals(needle.bytes.subarray(0, length))) return length;
      }
    }
    return 0;
  }
}
