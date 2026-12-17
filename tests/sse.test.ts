import { describe, expect, it } from 'vitest';

import { SseParser, looksLikeJson, parseSseString } from '../src/sse.js';

const CJK = '北京今天天气不错';

/** Byte offset of the first CJK character in `text`. */
const cjkByteOffset = (text: string): number => Buffer.byteLength(text.slice(0, text.indexOf(CJK)), 'utf8');

describe('looksLikeJson', () => {
  it('accepts objects and arrays and rejects anything else', () => {
    expect(looksLikeJson('{"a":1}')).toBe(true);
    expect(looksLikeJson('  [1,2]  ')).toBe(true);
    expect(looksLikeJson('')).toBe(false);
    expect(looksLikeJson('{"a":1')).toBe(false);
    expect(looksLikeJson('plain text')).toBe(false);
    expect(looksLikeJson('"a string"')).toBe(false);
  });
});

describe('parseSseString', () => {
  it('splits frames on blank lines and keeps event, id, comment and data', () => {
    const text =
      ': keep-alive\n\n' +
      'id: 7\nevent: response.created\ndata: {"type":"response.created"}\n\n' +
      'data: [DONE]\n\n';
    const { frames, issues } = parseSseString(text);
    expect(frames).toHaveLength(3);
    expect(frames[0]).toMatchObject({ data: '', comments: [' keep-alive'], index: 0 });
    expect(frames[0]?.event).toBeUndefined();
    expect(frames[1]).toMatchObject({ event: 'response.created', id: '7', data: '{"type":"response.created"}', index: 1 });
    expect(frames[2]).toMatchObject({ data: '[DONE]', index: 2 });
    // The [DONE] sentinel is not JSON and carries no event field; only the
    // missing event field is worth reporting, and not as a broken payload.
    expect(issues.map((issue) => issue.kind)).toEqual(['no-event-field']);
  });

  it('joins several data lines of one frame with a newline', () => {
    const { frames } = parseSseString('event: x\ndata: {"a":1}\ndata: "tail"\n\n');
    expect(frames).toHaveLength(1);
    expect(frames[0]?.data).toBe('{"a":1}\n"tail"');
  });

  it('tolerates CRLF line endings and strips the carriage return from raw', () => {
    const lf = 'event: a\ndata: {"a":1}\n\n';
    const crlf = 'event: a\r\ndata: {"a":1}\r\n\r\n';
    const lfParsed = parseSseString(lf);
    const crlfParsed = parseSseString(crlf);
    expect(crlfParsed.frames).toHaveLength(1);
    expect(crlfParsed.frames[0]?.data).toBe('{"a":1}');
    expect(crlfParsed.frames[0]?.event).toBe('a');
    expect(crlfParsed.frames[0]?.raw).not.toContain('\r');
    expect(crlfParsed.frames[0]?.index).toBe(lfParsed.frames[0]?.index);
  });

  it('counts comment-only frames as heartbeats', () => {
    const parser = new SseParser();
    parser.push(Buffer.from(': tick\n\n: tock\n\n'));
    parser.end();
    expect(parser.commentFrameCount).toBe(2);
    expect(parser.collected).toHaveLength(2);
  });

  it('emits a trailing frame that never got its blank terminator and reports the truncation', () => {
    const { frames, issues } = parseSseString('event: response.completed\ndata: {"type":"response.completed"}');
    expect(frames).toHaveLength(1);
    expect(frames[0]?.event).toBe('response.completed');
    expect(frames[0]?.data).toBe('{"type":"response.completed"}');
    expect(issues.some((issue) => issue.kind === 'truncated')).toBe(true);
    expect(issues.find((issue) => issue.kind === 'truncated')?.detail).toContain('unconsumed');
  });

  it('reports an empty stream as empty rather than as a problem', () => {
    const parser = new SseParser();
    parser.push(Buffer.from(''));
    expect(parser.end()).toHaveLength(0);
    expect(parser.isEmpty).toBe(true);
    expect(parser.parseIssues).toHaveLength(0);
  });

  it('flags data that is not JSON and data without an event field', () => {
    const { frames, issues } = parseSseString('event: x\ndata: not json at all\n\n' + 'data: {"a":1}\n\n');
    expect(frames).toHaveLength(2);
    expect(issues.some((issue) => issue.kind === 'non-json-data')).toBe(true);
    expect(issues.some((issue) => issue.kind === 'no-event-field')).toBe(true);
    // The payload may legally carry its own `type`; that is the caller's call.
    expect(issues.some((issue) => issue.kind === 'bad-frame')).toBe(false);
  });

  it('records a retry hint as an issue without inventing a frame', () => {
    const { frames, issues } = parseSseString('retry: 1500\n\n' + 'event: a\ndata: {"a":1}\n\n');
    expect(frames).toHaveLength(1);
    const retry = issues.find((issue) => issue.detail.includes('retry=1500'));
    expect(retry?.kind).toBe('no-event-field');
  });

  it('ignores unknown fields and blank padding', () => {
    const { frames } = parseSseString('event: a\ndata: {"a":1}\nunknown-field: x\n\n' + '\n\n' + '\n');
    expect(frames).toHaveLength(1);
  });

  it('assembles a CJK payload that was split inside a multi-byte character', () => {
    const text = `event: response.output_text.delta\ndata: {"delta":"${CJK}"}\n\n`;
    const split = cjkByteOffset(text) + 1;
    const bytes = Buffer.from(text, 'utf8');

    // Negative control: decoding each half on its own does break the character,
    // which is exactly the defect scenario b's transcript is there to catch.
    const naive = bytes.subarray(0, split).toString('utf8') + bytes.subarray(split).toString('utf8');
    expect(naive).toContain('\uFFFD');

    const { frames } = parseSseString(text, [split]);
    expect(frames[0]?.data).toBe(`{"delta":"${CJK}"}`);
    expect(frames[0]?.data).not.toContain('\uFFFD');
  });

  it('produces identical frames however the bytes are chunked', () => {
    const text =
      'event: response.created\ndata: {"type":"response.created"}\n\n' +
      `event: response.output_text.delta\ndata: {"delta":"${CJK}"}\n\n` +
      'event: response.completed\ndata: {"type":"response.completed"}\n\n';
    const oneShot = parseSseString(text);

    const parser = new SseParser();
    const bytes = Buffer.from(text, 'utf8');
    const split = cjkByteOffset(text) + 1;
    for (const part of [bytes.subarray(0, 3), bytes.subarray(3, split), bytes.subarray(split, split + 5), bytes.subarray(split + 5)]) {
      parser.push(part);
    }
    parser.end();

    expect(parser.collected).toEqual(oneShot.frames);
    expect(parser.raw.length).toBeGreaterThan(0);
  });

  it('ignores split offsets that fall outside the buffer', () => {
    const { frames } = parseSseString('event: a\ndata: {"a":1}\n\n', [0, -5, 10_000]);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.data).toBe('{"a":1}');
  });
});
