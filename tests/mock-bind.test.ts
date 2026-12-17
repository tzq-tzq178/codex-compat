/**
 * Where the fake endpoint listens.
 *
 * `codex-compat mock` is the one place this tool opens a socket somebody else
 * could reach, so the bind address is resolved, reported and warned about
 * explicitly instead of defaulting to "whatever the machine allows".
 */

import { afterAll, describe, expect, it } from 'vitest';

import { resolveMockBind } from '../src/cli.js';
import { ConfigError } from '../src/config.js';
import { MockEndpoint, buildQueues } from '../src/mock/server.js';
import type { FixtureScenario } from '../src/types.js';

describe('mock bind resolution', () => {
  it('defaults to loopback', () => {
    expect(resolveMockBind({})).toEqual({ host: '127.0.0.1', exposed: false });
    expect(resolveMockBind({ host: '127.0.0.1' }).exposed).toBe(false);
    expect(resolveMockBind({ host: 'localhost' }).exposed).toBe(false);
    expect(resolveMockBind({ host: '::1' }).exposed).toBe(false);
    expect(resolveMockBind({ host: '[::1]' }).exposed).toBe(false);
  });

  it('treats --bind as a synonym for --host', () => {
    expect(resolveMockBind({ bind: '10.0.0.9' })).toEqual({ host: '10.0.0.9', exposed: true });
  });

  it('refuses two disagreeing addresses instead of silently picking one', () => {
    expect(() => resolveMockBind({ host: '127.0.0.1', bind: '0.0.0.0' })).toThrow(ConfigError);
    expect(() => resolveMockBind({ host: '127.0.0.1', bind: '127.0.0.1' })).not.toThrow();
  });

  it('calls anything that is not loopback exposed', () => {
    for (const host of ['0.0.0.0', '10.0.0.9', '192.168.1.5', 'box.local', 'eth0']) {
      expect(resolveMockBind({ bind: host }).exposed, host).toBe(true);
    }
  });
});

describe('the endpoint binds what it was given', () => {
  const started: MockEndpoint[] = [];

  afterAll(async () => {
    for (const endpoint of started) await endpoint.stop();
  });

  it('answers on loopback after being told to bind every interface', async () => {
    const endpoint = await MockEndpoint.start({
      mode: 'pass',
      queues: buildQueues({ mode: 'pass', tracesByScenario: new Map<string, FixtureScenario[]>(), order: [] }),
      port: 0,
      host: '0.0.0.0',
    });
    started.push(endpoint);
    const port = new URL(endpoint.baseUrl).port;
    expect(endpoint.baseUrl.startsWith('http://0.0.0.0:')).toBe(true);
    const response = await fetch(`http://127.0.0.1:${port}/v1/meta`);
    expect(response.status).toBe(200);
  });
});
