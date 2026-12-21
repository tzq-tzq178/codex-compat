/**
 * The 0.2 first flow: three fields, one button, and a key that never reaches the command line.
 *
 * These tests pin the *new* contract (the work order's §1) before the view model carries it:
 * a real run without any key is refused by the page itself, a typed key is delivered through
 * the child process environment (so it appears in no argv), the model list is either fetched
 * or named as un-fetched with its reason class, and the offline demo stays labelled as one.
 */
import { describe, expect, it } from 'vitest';

import { buildD01View } from '../src/gui/d01-view.js';

const LOOPBACK = 'http://127.0.0.1:9/v1';

describe('D01 first flow', () => {
  it('refuses a real run that carries no key at all, and says how to fix it', () => {
    const view = buildD01View({ mode: 'real', baseUrl: LOOPBACK, model: 'x', keySource: 'none' });
    expect(view.ready).toBe(false);
    expect(view.blockers.join('；')).toContain('Key');
    expect(view.args).toStrictEqual([]);
  });

  it('delivers a typed key through the environment and keeps it out of the argv', () => {
    const view = buildD01View({ mode: 'real', baseUrl: LOOPBACK, model: 'x', keySource: 'value', consent: true });
    expect(view.ready).toBe(true);
    expect(view.args.join(' ')).not.toContain('--api-key-env');
    expect(view.args.join(' ')).not.toContain('sk-');
    expect(view.keySource).toBe('value');
  });

  it('still passes a variable name through when the operator chose that route', () => {
    const view = buildD01View({
      mode: 'real',
      baseUrl: LOOPBACK,
      model: 'x',
      keySource: 'name',
      apiKeyEnv: 'MY_KEY',
      // P0-1: a real run now needs the operator's own confirmation, on this route too.
      consent: true,
    });
    expect(view.args.join(' ')).toContain('--api-key-env MY_KEY');
    expect(view.keySource).toBe('name');
  });

  it('keeps refusing a literal value typed into the variable-name field', () => {
    const view = buildD01View({
      mode: 'real',
      baseUrl: LOOPBACK,
      model: 'x',
      keySource: 'name',
      apiKeyEnv: 'sk-literal-value',
    });
    expect(view.ready).toBe(false);
    expect(view.blockers.join('；')).toContain('环境变量名');
  });

  it('says out loud when the model list could not be fetched, and names the reason class', () => {
    const view = buildD01View({
      mode: 'real',
      baseUrl: LOOPBACK,
      model: '',
      keySource: 'value',
      modelLookup: { state: 'failed', reasonClass: 'http-status', reasonText: 'GET /v1/models 返回 HTTP 401' },
      consent: true,
    });
    expect(view.modelLookupState).toBe('failed');
    expect(view.modelLookupNote).toContain('未能自动获取模型列表');
    expect(view.modelLookupNote).toContain('401');
    // A failed lookup never blocks the run: the operator can type the model by hand.
    expect(view.ready).toBe(true);
  });

  it('offers the fetched models as a choice and keeps the typed one selected', () => {
    const view = buildD01View({
      mode: 'real',
      baseUrl: LOOPBACK,
      model: 'gpt-5-codex',
      keySource: 'value',
      modelLookup: { state: 'ok', models: ['gpt-5-codex', 'gpt-4o'] },
      consent: true,
    });
    expect(view.modelLookupState).toBe('ok');
    expect(view.modelOptions).toStrictEqual(['gpt-5-codex', 'gpt-4o']);
    expect(view.modelValue).toBe('gpt-5-codex');
    // P0-4: a lookup that worked says so, instead of leaving the reader to wonder where the
    // list came from.
    expect(view.modelLookupNote).toContain('获取 2 个模型');
  });

  it('gives an empty model list its own sentence, instead of calling the endpoint broken', () => {
    // P0-4: the endpoint answered — a well-formed list with nothing in it. That is not the same
    // thing as a malformed response, and the two used to share one state and one sentence.
    const empty = buildD01View({
      mode: 'real',
      baseUrl: LOOPBACK,
      model: '',
      keySource: 'value',
      modelLookup: { state: 'empty', reasonClass: 'empty-list', reasonText: '端点返回了模型列表，但列表里没有可用的模型 id' },
      consent: true,
    });
    expect(empty.modelLookupState).toBe('empty');
    expect(empty.modelLookupNote).toContain('端点无模型可列');
    expect(empty.modelLookupNote).toContain('手动填写');
    expect(empty.modelLookupNote).not.toContain('未能自动获取模型列表');
    // Typing it by hand is the whole remedy, so the run is never blocked by an empty list.
    expect(empty.ready).toBe(true);

    // A caller that reports a successful lookup with nothing in it lands in the same state: "已获取 0
    // 个模型" is a success nobody can act on.
    const okButEmpty = buildD01View({
      mode: 'real',
      baseUrl: LOOPBACK,
      model: '',
      keySource: 'value',
      modelLookup: { state: 'ok', models: [] },
      consent: true,
    });
    expect(okButEmpty.modelLookupState).toBe('empty');

    // And the malformed case stays what it was.
    const malformed = buildD01View({
      mode: 'real',
      baseUrl: LOOPBACK,
      model: '',
      keySource: 'value',
      modelLookup: { state: 'failed', reasonClass: 'bad-shape', reasonText: '响应里没有模型列表' },
      consent: true,
    });
    expect(malformed.modelLookupState).toBe('failed');
    expect(malformed.modelLookupNote).toContain('未能自动获取模型列表');
  });

  it('keeps the offline demo labelled as a demo, and out of the real-run path', () => {
    const view = buildD01View({ mode: 'mock', mockScenario: 'pass', keySource: 'none' });
    expect(view.isDemo).toBe(true);
    expect(view.args.join(' ')).toContain('--mock pass');
    expect(view.args.join(' ')).not.toContain('--base-url');
    expect(view.ready).toBe(true);
  });

  it('marks a real run as not a demo', () => {
    const view = buildD01View({ mode: 'real', baseUrl: LOOPBACK, model: 'x', keySource: 'value' });
    expect(view.isDemo).toBe(false);
  });
});
