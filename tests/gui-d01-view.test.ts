/**
 * D01's form rules, as the frozen matrix states them: a mode must be chosen
 * before anything can start, a mock configuration never turns into a real
 * request configuration, an unclassifiable endpoint is shown as unconfirmed
 * instead of being guessed at, and a key value cannot enter the command line.
 */
import { describe, expect, it } from 'vitest';
import { buildD01View } from '../src/gui/d01-view.js';

const base = { runId: 'test01', mockScenario: 'pass', outDir: 'gui-reports/test01' };

function row(view: ReturnType<typeof buildD01View>, key: string) {
  return view.rows.find((entry) => entry.key === key);
}

describe('D01 configuration rules', () => {
  it('refuses to prepare anything before a mode is chosen', () => {
    const view = buildD01View({ ...base });
    expect(view.ready).toBe(false);
    expect(view.args).toEqual([]);
    expect(view.blockers.join(' ')).toContain('尚未选择模式');
  });

  it('keeps a mock configuration away from real requests', () => {
    const view = buildD01View({ ...base, mode: 'mock' });
    expect(view.ready).toBe(true);
    expect(view.args).toContain('--mock');
    expect(view.args).toContain('pass');
    expect(view.args).not.toContain('--base-url');
    expect(view.args).not.toContain('--allow-remote');
    expect(view.startLabel).toContain('不外发');
  });

  it('holds a third-party endpoint until it is confirmed', () => {
    const held = buildD01View({ ...base, mode: 'real', baseUrl: 'https://example.invalid/v1' });
    expect(held.ready).toBe(false);
    expect(held.args).toEqual([]);
    expect(held.blockers.join(' ')).toContain('--allow-remote');

    const confirmed = buildD01View({
      ...base,
      mode: 'real',
      baseUrl: 'https://example.invalid/v1',
      allowRemote: true,
      // 0.2 second segment: a real run states where the key comes from, and a page that has no
      // key refuses to start one. The endpoint consent is what this test is about, so the key is
      // supplied the way the new first flow supplies it.
      keySource: 'value',
      // P0-1: the endpoint flag is not the whole authorisation any more — a real run also needs
      // the operator's own confirmation.
      consent: true,
    });
    expect(confirmed.ready).toBe(true);
    expect(confirmed.args).toContain('--base-url');
    expect(confirmed.args).toContain('--allow-remote');
  });

  it('holds a private-network endpoint until it is confirmed', () => {
    const held = buildD01View({ ...base, mode: 'real', baseUrl: 'http://10.1.2.3:8080/v1' });
    expect(held.blockers.join(' ')).toContain('--allow-private');
    const confirmed = buildD01View({
      ...base,
      mode: 'real',
      baseUrl: 'http://10.1.2.3:8080/v1',
      allowPrivate: true,
      keySource: 'value',
      consent: true,
    });
    expect(confirmed.ready).toBe(true);
  });

  it('accepts a loopback endpoint with no extra flag', () => {
    const view = buildD01View({
      ...base,
      mode: 'real',
      baseUrl: 'http://127.0.0.1:4123/v1',
      keySource: 'value',
      // P0-1: loopback is the case with no endpoint flag at all, so the box is the only gate left.
      consent: true,
    });
    expect(view.ready).toBe(true);
    expect(view.args).toContain('--base-url');
    expect(row(view, 'base-url')?.state).toBe('ok');
  });

  it('reports an endpoint it cannot classify as unconfirmed, and does not raise the level', () => {
    const view = buildD01View({ ...base, mode: 'real', baseUrl: 'ftp://example.invalid/v1' });
    expect(view.endpointLabel).toBe('来源归属未确认');
    expect(view.endpointNote).toContain('结论等级不因未知来源而提升');
    expect(row(view, 'endpoint-owner')?.value).toBe('来源归属未确认');
    expect(row(view, 'endpoint-owner')?.state).toBe('warn');
  });

  it('never lets a key value reach the command line', () => {
    const secret = 'sk-live-should-never-be-here';
    const view = buildD01View({
      ...base,
      mode: 'real',
      baseUrl: 'https://example.invalid/v1',
      allowRemote: true,
      apiKeyEnv: secret,
    });
    expect(row(view, 'api-key-env')?.state).toBe('refused');
    expect(row(view, 'api-key-env')?.note).toContain('只接受环境变量名');
    expect(view.ready).toBe(false);
    expect(view.args.join(' ')).not.toContain(secret);
  });

  it('passes a variable name through and says the value stays on the execution side', () => {
    const startable = buildD01View({
      ...base,
      mode: 'real',
      baseUrl: 'https://example.invalid/v1',
      allowRemote: true,
      apiKeyEnv: 'MY_API_KEY',
      apiKeyPresent: true,
      consent: true,
    });
    expect(startable.args).toContain('--api-key-env');
    expect(startable.args).toContain('MY_API_KEY');
    expect(row(startable, 'api-key-env')?.note).toContain('页面从不接收、回显或记录密钥原值');

    // 0.2 second segment: a named variable that does not exist is a run with no key. The page
    // refuses it on the form — nothing is run, so there is no command to preview — rather than
    // letting the CLI refuse it a click later. The variable name still travels when it is there.
    const missing = buildD01View({
      ...base,
      mode: 'real',
      baseUrl: 'https://example.invalid/v1',
      allowRemote: true,
      apiKeyEnv: 'MY_API_KEY',
      apiKeyPresent: false,
    });
    expect(row(missing, 'api-key-env')?.state).toBe('warn');
    expect(row(missing, 'api-key-env')?.note).toContain('该变量在执行侧不存在');
    expect(missing.ready).toBe(false);
    expect(missing.blockers.join('；')).toContain('MY_API_KEY');
    expect(missing.args).toStrictEqual([]);
  });

  it('refuses a limit above the tool ceiling', () => {
    const view = buildD01View({ ...base, mode: 'mock', maxRequests: 65 });
    expect(view.ready).toBe(false);
    expect(row(view, 'max-requests')?.state).toBe('refused');
    expect(row(view, 'max-requests')?.note).toContain('1–64');
  });

  it('shows the report directory inside the command it previews', () => {
    const view = buildD01View({ ...base, mode: 'mock' });
    expect(view.args).toContain('--out');
    expect(view.args).toContain('gui-reports/test01');
  });

  it('lists what it will probe for each scenario', () => {
    const view = buildD01View({ ...base, mode: 'mock' });
    expect(view.choices.map((choice) => choice.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(view.selectionNote).toContain('全部五个场景');
  });
});
