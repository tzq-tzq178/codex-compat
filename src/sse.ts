import type { SseFrame, SseParseIssue } from './types.js';

/**
 * Incremental SSE parser.
 *
 * Three rules matter here and they are all things naive implementations get
 * wrong:
 *
 * 1. A chunk boundary is not a frame boundary. Frames are separated by a blank
 *    line, and one `read()` may deliver half a frame, three frames, or a single
 *    byte.
 * 2. A chunk boundary is not a character boundary. `TextDecoder` must run in
 *    streaming mode so that a UTF-8 sequence split across two chunks (extremely
 *    common for CJK text) is reassembled instead of turning into U+FFFD.
 * 3. `data:` may legitimately appear multiple times in one frame; the value is
 *    the lines joined with "\n". Comment lines (`:heartbeat`) carry no data.
 */
export class SseParser {
  private readonly decoder = new TextDecoder('utf-8', { fatal: false });
  private buffer = '';
  private frameIndex = 0;
  private readonly issues: SseParseIssue[] = [];
  private readonly frames: SseFrame[] = [];
  /** Everything consumed so far, for debugging and negative tests. */
  private rawConsumed = '';

  /** Feed one chunk. Returns the frames completed by this chunk. */
  push(chunk: Uint8Array): SseFrame[] {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    return this.drain(false);
  }

  /**
   * Signal end of stream. Flushes the decoder and emits a trailing partial
   * frame (which is legal: a final frame does not need the blank-line
   * terminator), then reports truncation when something is left over.
   */
  end(): SseFrame[] {
    this.buffer += this.decoder.decode();
    const frames = this.drain(true);
    const leftover = this.buffer;
    this.buffer = '';
    if (leftover.trim().length > 0) {
      this.issues.push({
        kind: 'truncated',
        detail: `stream ended with ${leftover.length} unconsumed character(s) inside an unterminated frame`,
      });
      // A final frame is allowed to skip its blank-line terminator. The last
      // line belongs to the field set the drain already collected, so it has to
      // go through feedLine — re-parsing it standalone would drop the `event:`
      // line that arrived on an earlier, complete line.
      frames.push(...this.feedLine(leftover.replace(/\r$/, ''), true));
    }
    // Whatever is pending belongs to the last frame either way: a stream that
    // ends right after a newline still owes us that frame.
    const final = this.flushPending(true);
    if (final) frames.push(final);
    return frames;
  }

  /** All frames seen so far, in order. */
  get collected(): SseFrame[] {
    return [...this.frames];
  }

  /** Parser-level problems (never thrown, always reported). */
  get parseIssues(): SseParseIssue[] {
    return [...this.issues];
  }

  get raw(): string {
    return this.rawConsumed;
  }

  /** True when the stream produced no frames at all. */
  get isEmpty(): boolean {
    return this.frames.length === 0;
  }

  /** Number of comment-only frames, a good heartbeat/warning signal. */
  get commentFrameCount(): number {
    return this.frames.filter((frame) => frame.comments.length > 0 && frame.data === '').length;
  }

  private drain(atEnd: boolean): SseFrame[] {
    const out: SseFrame[] = [];
    // Normalize CRLF to LF first so splitting is uniform.
    for (;;) {
      const lfIndex = this.buffer.indexOf('\n');
      if (lfIndex === -1) break;
      const line = this.buffer.slice(0, lfIndex).replace(/\r$/, '');
      this.buffer = this.buffer.slice(lfIndex + 1);
      out.push(...this.feedLine(line, atEnd));
    }
    if (atEnd && this.buffer.length > 0) {
      // Handled by end(): last line has no trailing newline.
    }
    return out;
  }

  private pending: { event?: string; id?: string; dataLines: string[]; comments: string[]; rawLines: string[] } = {
    dataLines: [],
    comments: [],
    rawLines: [],
  };

  private feedLine(line: string, _atEnd: boolean): SseFrame[] {
    if (line === '') {
      const frame = this.flushPending();
      return frame ? [frame] : [];
    }
    this.pending.rawLines.push(line);
    this.rawConsumed += `${line}\n`;
    if (line.startsWith(':')) {
      this.pending.comments.push(line.slice(1));
      return [];
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'event':
        this.pending.event = value;
        break;
      case 'data':
        this.pending.dataLines.push(value);
        break;
      case 'id':
        this.pending.id = value;
        break;
      case 'retry':
        // Reconnection hint; carried through in the issues list for visibility.
        this.issues.push({ kind: 'no-event-field', detail: `server suggested retry=${value}` });
        break;
      default:
        // Unknown field: SSE says ignore it. We keep the raw line instead.
        break;
    }
    return [];
  }

  private flushPending(atEnd = false): SseFrame | null {
    const pending = this.pending;
    this.pending = { dataLines: [], comments: [], rawLines: [] };
    if (pending.dataLines.length === 0 && pending.comments.length === 0 && !pending.event && !pending.id) {
      return null; // blank padding
    }
    return this.parseFrame(pending.rawLines.join('\n'), atEnd, pending);
  }

  private parseFrame(
    raw: string,
    atEnd: boolean,
    pending?: { event?: string; id?: string; dataLines: string[]; comments: string[]; rawLines: string[] },
  ): SseFrame | null {
    let event = pending?.event;
    let id = pending?.id;
    const comments = pending?.comments ?? [];
    let dataLines = pending?.dataLines ?? [];
    let rawLines = pending?.rawLines;
    if (!rawLines) {
      // Re-parse a leftover blob (no terminating blank line before EOF).
      rawLines = raw.split(/\r?\n/);
      dataLines = [];
      comments.length = 0;
      event = undefined;
      id = undefined;
      for (const line of rawLines) {
        if (line.startsWith(':')) {
          comments.push(line.slice(1));
          continue;
        }
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') dataLines.push(value);
        else if (field === 'id') id = value;
      }
    }
    const frame: SseFrame = {
      data: dataLines.join('\n'),
      comments,
      index: this.frameIndex++,
      raw,
    };
    if (event !== undefined) frame.event = event;
    if (id !== undefined) frame.id = id;
    if (frame.data === '' && comments.length === 0) {
      if (atEnd) this.issues.push({ kind: 'bad-frame', detail: 'frame carried no data and no comment', frameIndex: frame.index });
      return null;
    }
    if (frame.data !== '' && frame.event === undefined) {
      this.issues.push({
        kind: 'no-event-field',
        detail: 'frame has data but no explicit event: field (the payload may carry its own `type`)',
        frameIndex: frame.index,
      });
    }
    if (frame.data !== '' && frame.data !== '[DONE]' && !looksLikeJson(frame.data)) {
      this.issues.push({
        kind: 'non-json-data',
        detail: `data is not JSON: ${frame.data.slice(0, 60)}`,
        frameIndex: frame.index,
      });
    }
    this.frames.push(frame);
    return frame;
  }
}

/** Cheap structural check, deliberately not a parser. */
export function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  return (first === '{' && last === '}') || (first === '[' && last === ']');
}

/**
 * Convenience wrapper for tests and the mock client: parse a whole transcript
 * in one call, with an optional split pattern to simulate chunk boundaries.
 */
export function parseSseString(input: string, splits: number[] = []): {
  frames: SseFrame[];
  issues: SseParseIssue[];
} {
  const parser = new SseParser();
  const bytes = Buffer.from(input, 'utf8');
  if (splits.length === 0) {
    parser.push(bytes);
  } else {
    let cursor = 0;
    const points = [...splits].sort((a, b) => a - b);
    for (const point of points) {
      const end = Math.max(cursor, Math.min(point, bytes.length));
      if (end > cursor) parser.push(bytes.subarray(cursor, end));
      cursor = end;
    }
    if (cursor < bytes.length) parser.push(bytes.subarray(cursor));
  }
  parser.end();
  return { frames: parser.collected, issues: parser.parseIssues };
}
