import { describe, expect, it } from 'vitest';
import {
  MAX_CHANNELS,
  StreamContentGuard,
} from '../src/security/stream-content-guard.js';

function deltaFrame(text: string, itemId = 'm1', contentIndex = 0): Buffer {
  return Buffer.from(
    `event: response.output_text.delta\ndata: ${JSON.stringify({
      type: 'response.output_text.delta',
      item_id: itemId,
      content_index: contentIndex,
      delta: text,
    })}\n\n`,
  );
}

function argsFrame(partial: string, itemId = 'fc1'): Buffer {
  return Buffer.from(
    `event: response.function_call_arguments.delta\ndata: ${JSON.stringify({
      type: 'response.function_call_arguments.delta',
      item_id: itemId,
      output_index: 0,
      delta: partial,
    })}\n\n`,
  );
}

function terminalFrame(text: string): Buffer {
  return Buffer.from(
    `event: response.completed\ndata: ${JSON.stringify({
      type: 'response.completed',
      response: {
        id: 'r1',
        status: 'completed',
        output: [
          {
            type: 'message',
            id: 'm1',
            status: 'completed',
            role: 'assistant',
            content: [{ type: 'output_text', text }],
          },
        ],
      },
    })}\n\n`,
  );
}

function collect(
  guard: StreamContentGuard,
  frames: readonly Buffer[],
): string {
  const out: Buffer[] = [];
  for (const frame of frames) out.push(guard.push(frame));
  out.push(guard.end());
  return Buffer.concat(out).toString('utf8');
}

describe('R3 B2: logical-channel stream guard', () => {
  it('stops when a long credential is split one character per delta', () => {
    const secret = 'sk-live-0123456789abcdef';
    const guard = new StreamContentGuard('openai-responses', [secret]);
    const out: Buffer[] = [];
    for (const ch of secret) out.push(guard.push(deltaFrame(ch)));
    expect(guard.isBlocked).toBe(true);
    expect(Buffer.concat(out).toString('utf8')).not.toContain(secret);
    expect(guard.end().length).toBe(0);
  });

  it('stops when a short credential is split across two deltas', () => {
    const guard = new StreamContentGuard('openai-responses', ['abcde']);
    const first = guard.push(deltaFrame('ab'));
    expect(guard.isBlocked).toBe(false);
    const second = guard.push(deltaFrame('cde'));
    expect(guard.isBlocked).toBe(true);
    expect(Buffer.concat([first, second]).toString('utf8')).not.toContain('abcde');
    expect(guard.end().length).toBe(0);
  });

  it('stops when tool arguments are split across deltas', () => {
    const secret = 'sk-live-0123456789abcdef';
    const guard = new StreamContentGuard('openai-responses', [secret]);
    const frames = [0, 6, 12, 18, secret.length].slice(0, -1).map((from, index) => {
      const to = [6, 12, 18, secret.length][index] ?? secret.length;
      return argsFrame(secret.slice(from, to));
    });
    expect(collect(guard, frames)).not.toContain(secret);
    expect(guard.isBlocked).toBe(true);
  });

  it('does not join separate logical channels', () => {
    const guard = new StreamContentGuard('openai-responses', ['abcde']);
    const frames = [deltaFrame('ab', 'm1'), deltaFrame('cde', 'm2')];
    const text = collect(guard, frames);
    expect(guard.isBlocked).toBe(false);
    expect(text).toBe(Buffer.concat(frames).toString('utf8'));
  });

  it('keeps bytes unchanged for legal frames containing no credential', () => {
    const guard = new StreamContentGuard('openai-responses', ['sk-live-secret']);
    const frames = [
      deltaFrame('hello '),
      deltaFrame('world'),
      argsFrame('{"a":1}'),
      terminalFrame('hello world'),
    ];
    const text = collect(guard, frames);
    expect(guard.isBlocked).toBe(false);
    expect(text).toBe(Buffer.concat(frames).toString('utf8'));
  });

  it('releases legal output before the stream ends and preserves order', () => {
    const guard = new StreamContentGuard('openai-responses', ['sk-live-secret']);
    const first = guard.push(deltaFrame('ordinary text'));
    expect(first.toString('utf8')).toContain('ordinary text');
    const second = guard.push(deltaFrame(' more text'));
    expect(guard.isBlocked).toBe(false);
    expect(second.toString('utf8')).toContain(' more text');
  });

  it('holds back a prefix but releases it once the next event rules the secret out', () => {
    const secret = 'sk-live-0123456789abcdef';
    const guard = new StreamContentGuard('openai-responses', [secret]);
    const prefix = guard.push(deltaFrame('hello sk-live-01'));
    const rest = deltaFrame('ZZZ');
    const tail = guard.push(rest);
    const end = guard.end();
    const all = Buffer.concat([prefix, tail, end]).toString('utf8');
    expect(guard.isBlocked).toBe(false);
    const deltas = all
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => (JSON.parse(line.slice(6)) as { delta?: string }).delta ?? '');
    expect(deltas.join('')).toBe('hello sk-live-01ZZZ');
  });

  it('stops when the same credential appears inside a terminal snapshot', () => {
    const guard = new StreamContentGuard('openai-responses', ['abcde']);
    const out = Buffer.concat([
      guard.push(terminalFrame('echo abcde')),
      guard.end(),
    ]).toString('utf8');
    expect(guard.isBlocked).toBe(true);
    expect(out).not.toContain('abcde');
  });

  it('stops when a credential is assembled from CRLF-separated frames', () => {
    const guard = new StreamContentGuard('openai-responses', ['abcde']);
    const frame = (text: string): Buffer =>
      Buffer.from(
        `event: response.output_text.delta\r\ndata: ${JSON.stringify({
          type: 'response.output_text.delta',
          item_id: 'm1',
          content_index: 0,
          delta: text,
        })}\r\n\r\n`,
      );
    const out = Buffer.concat([
      guard.push(frame('ab')),
      guard.push(frame('cde')),
      guard.end(),
    ]).toString('utf8');
    expect(guard.isBlocked).toBe(true);
    expect(out).not.toContain('abcde');
  });

  it('starts a fresh channel per content index', () => {
    const guard = new StreamContentGuard('openai-responses', ['abcde']);
    const frames = [deltaFrame('ab', 'm1', 0), deltaFrame('cde', 'm1', 1)];
    const text = collect(guard, frames);
    expect(guard.isBlocked).toBe(false);
    expect(text).toBe(Buffer.concat(frames).toString('utf8'));
  });

  it('uses at most the configured number of channels', () => {
    const guard = new StreamContentGuard('openai-responses', ['abcde']);
    for (let i = 0; i <= MAX_CHANNELS; i += 1) {
      // Each channel holds a lone "a", the first character of a known secret,
      // so its frame cannot be released and the channel stays alive.
      guard.push(deltaFrame('a', `m${String(i)}`));
      if (guard.isBlocked) break;
    }
    expect(guard.isBlocked).toBe(true);
  });

  it('stops instead of buffering an unbounded chain of held frames', () => {
    const secret = 'a'.repeat(600);
    const guard = new StreamContentGuard('openai-responses', [secret]);
    for (let i = 0; i < 600 && !guard.isBlocked; i += 1) {
      guard.push(deltaFrame('a'));
    }
    expect(guard.isBlocked).toBe(true);
    expect(guard.end().length).toBe(0);
  });
});
