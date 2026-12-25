/**
 * R2 matrix of the 0.8.1 trust work order: response facts that must never be
 * reported as a normal completion, and the shared credential-form handling
 * (literal, JSON/Unicode escaped, percent-encoded, base64; short credentials
 * are blocked instead of blindly replaced).
 */
import { describe, expect, it } from 'vitest';
import { responseFactOf } from '../src/gateway/response-fact.js';
import { MIN_SCRUBBABLE_SECRET, secretForms } from '../src/security/secret-forms.js';
import { SecretStreamScrubber } from '../src/security/stream-redact.js';

describe('R2-A: Responses completion facts', () => {
  it.each([
    ['completed with a text item', { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }] }, 'ok'],
    ['completed with empty output', { status: 'completed', output: [] }, 'ok'],
    ['completed with output only missing status', { output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }] }, 'ok'],
    ['completed with simplified output_text', { status: 'completed', output_text: 'pong' }, 'ok'],
    ['in_progress', { status: 'in_progress', output: [] }, 'unfinished'],
    ['queued', { status: 'queued', output: [] }, 'unfinished'],
    ['unknown status', { status: 'half_done', output: [] }, 'unfinished'],
    ['missing status and no output', { output: [] }, 'malformed'],
    ['missing status and no output array', {}, 'malformed'],
    ['non-string status', { status: 7, output: [] }, 'malformed'],
    ['incomplete max_output_tokens', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }, 'partial'],
    ['incomplete max_tokens alias', { status: 'incomplete', incomplete_details: { reason: 'max_tokens' }, output: [] }, 'partial'],
    ['incomplete content_filter', { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] }, 'partial'],
    ['incomplete without a reason', { status: 'incomplete', output: [] }, 'malformed'],
    ['failed', { status: 'failed', output: [] }, 'failure'],
    ['cancelled', { status: 'cancelled', output: [] }, 'failure'],
    ['output item is null', { status: 'completed', output: [null] }, 'malformed'],
    ['message content part is not an object', { status: 'completed', output: [{ type: 'message', content: [1] }] }, 'malformed'],
    ['output_text is not a string', { status: 'completed', output_text: 5 }, 'malformed'],
    ['error object despite completed output', { status: 'completed', output: [], error: { message: 'boom' } }, 'failure'],
    ['error object with output fields', { error: { message: 'no' }, output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }] }, 'failure'],
  ])('%s', (_name, payload, kind) => {
    const fact = responseFactOf('openai-responses', payload as Record<string, unknown>);
    expect(fact.kind).toBe(kind);
    if (kind === 'failure') expect(fact.kind === 'failure' && fact.message.length > 0).toBe(true);
  });
});

describe('R2-A: Chat completion facts', () => {
  const text = (extra: Record<string, unknown> = {}) => ({
    choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop', ...extra }],
  });

  it.each([
    ['normal stop', text(), 'ok'],
    ['empty text with stop', text({ message: { role: 'assistant', content: '' } }), 'ok'],
    ['tool_calls without tool evidence', { choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: 'tool_calls' }] }, 'malformed'],
    ['tool_calls with evidence', { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fn', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }, 'ok'],
    ['length', text({ finish_reason: 'length' }), 'partial'],
    ['content_filter', text({ finish_reason: 'content_filter' }), 'partial'],
    ['finish_reason null', text({ finish_reason: null }), 'unfinished'],
    ['finish_reason missing', { choices: [{ index: 0, message: { role: 'assistant', content: 'hi' } }] }, 'unfinished'],
    ['finish_reason empty', text({ finish_reason: '' }), 'malformed'],
    ['unknown finish_reason', text({ finish_reason: 'weird' }), 'malformed'],
    ['choices empty', { choices: [] }, 'malformed'],
    ['choices missing', {}, 'malformed'],
    ['choices [null]', { choices: [null] }, 'malformed'],
    ['choices [{}]', { choices: [{}] }, 'malformed'],
    ['message null', { choices: [{ index: 0, message: null, finish_reason: 'stop' }] }, 'malformed'],
    ['message content number', { choices: [{ index: 0, message: { role: 'assistant', content: 5 }, finish_reason: 'stop' }] }, 'malformed'],
    ['tool_calls not array', { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: {} }, finish_reason: 'tool_calls' }] }, 'malformed'],
    ['tool call arguments not a string', { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ type: 'function', function: { name: 'fn', arguments: {} } }] }, finish_reason: 'tool_calls' }] }, 'malformed'],
    ['tool call without a name', { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ type: 'function', function: { arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }, 'malformed'],
  ])('%s', (_name, payload, kind) => {
    expect(responseFactOf('openai-chat-completions', payload as Record<string, unknown>).kind).toBe(kind);
  });
});

describe('R2-B: credential forms', () => {
  const secret = 'ab"c\\d é+%';

  it('covers literal, JSON escaped, Unicode escaped, percent encoded and base64 forms', () => {
    const forms = secretForms(secret);
    expect(forms).toContain(secret);
    expect(forms).toContain(JSON.stringify(secret).slice(1, -1));
    expect(forms).toContain('\\u0061\\u0062\\u0022\\u0063\\u005c\\u0064\\u0020\\u00e9\\u002b\\u0025');
    expect(forms).toContain(encodeURIComponent(secret));
    expect(forms).toContain(Buffer.from(secret, 'utf8').toString('base64'));
    const upper = encodeURIComponent(secret).replace(/%[0-9a-f]{2}/g, (m) => m.toUpperCase());
    expect(forms).toContain(upper);
  });

  it('returns an empty list for blank credentials', () => {
    expect(secretForms('   ')).toEqual([]);
  });

  it('blocks a short credential even when it is split across two chunks', () => {
    const scrubber = new SecretStreamScrubber(['abc']);
    const first = scrubber.push(Buffer.from('hello ab'));
    expect(scrubber.isBlocked).toBe(false);
    const second = scrubber.push(Buffer.from('c world'));
    expect(scrubber.isBlocked).toBe(true);
    expect(Buffer.concat([Buffer.from(first), Buffer.from(second)]).toString('utf8')).not.toContain('abc');
    expect(Buffer.from(scrubber.end()).length).toBe(0);
  });

  it('redacts a long credential split across chunks and leaves normal text intact', () => {
    const key = 'sk-test-key-0123456789';
    const scrubber = new SecretStreamScrubber([key]);
    expect(key.length).toBeGreaterThanOrEqual(MIN_SCRUBBABLE_SECRET);
    const out = Buffer.concat([
      Buffer.from(scrubber.push(Buffer.from(`{"t":"x${key.slice(0, 8)}`))),
      Buffer.from(scrubber.push(Buffer.from(`${key.slice(8)}y"}`))),
      Buffer.from(scrubber.end()),
    ]).toString('utf8');
    expect(out).toBe('{"t":"x[REDACTED]y"}');
    expect(out).not.toContain(key);
  });

  it('redacts an encoded form of a long credential', () => {
    const scrubber = new SecretStreamScrubber(['sk-é+%012345']);
    const encoded = encodeURIComponent('sk-é+%012345');
    const out = Buffer.concat([Buffer.from(scrubber.push(Buffer.from(`pre ${encoded} post`))), Buffer.from(scrubber.end())]).toString('utf8');
    expect(out).toBe('pre [REDACTED] post');
  });
});
