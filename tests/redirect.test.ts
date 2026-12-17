/**
 * Regression for the redirect surface (review work order T13).
 *
 * Both properties pinned here come from the same fact: a `Location` header is
 * chosen by the endpoint, not by the operator.
 *
 *   1. a cross-origin hop must not carry the credential headers onward;
 *   2. every hop is classified again, so an endpoint cannot hand the run a
 *      private or link-local address and have it followed.
 *
 * The second one is the SSRF shape. The base-URL check that let the operator in
 * says nothing about where a gateway may point next, and
 * `302 http://169.254.169.254/latest/meta-data/` is one line of server code away
 * from any gateway.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Runner, RunnerError, type RunRequest } from '../src/runner.js';
import { DEFAULT_LIMITS, RequestBudget, type Limits } from '../src/security/limits.js';
import { Redactor } from '../src/security/redact.js';
import { makeRedirectGuard } from '../src/security/url-policy.js';

interface Hit {
  server: 'origin' | 'target';
  url: string;
  headers: Record<string, string | string[] | undefined>;
}

const hits: Hit[] = [];
let originPort = 0;
let targetPort = 0;
let origin: Server;
let target: Server;

function listen(server: Server): Promise<void> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('test server reported no port');
  return address.port;
}

beforeAll(async () => {
  target = createServer((request, response) => {
    hits.push({ server: 'target', url: request.url ?? '', headers: request.headers });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, path: request.url }));
  });
  await listen(target);
  targetPort = portOf(target);

  origin = createServer((request, response) => {
    hits.push({ server: 'origin', url: request.url ?? '', headers: request.headers });
    const redirects: Record<string, string> = {
      '/cross': `http://127.0.0.1:${targetPort}/final`,
      '/same': '/same-final',
      '/to-private': 'http://10.11.12.13/v1/responses',
      '/to-metadata': 'http://169.254.169.254/latest/meta-data/',
      '/to-credentials': `http://user:pass@127.0.0.1:${targetPort}/final`,
    };
    const location = redirects[request.url ?? ''];
    if (location !== undefined) {
      response.writeHead(302, { location });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, path: request.url }));
  });
  await listen(origin);
  originPort = portOf(origin);
});

afterAll(async () => {
  origin.closeAllConnections();
  target.closeAllConnections();
  await new Promise<void>((resolve) => origin.close(() => resolve()));
  await new Promise<void>((resolve) => target.close(() => resolve()));
});

function request(path: string): RunRequest {
  return {
    method: 'POST',
    url: `http://127.0.0.1:${originPort}${path}`,
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer sk-live-0123456789abcdef',
      'x-api-key': 'also-a-secret',
    },
    body: { model: 'gpt-5-codex', input: 'hello', stream: false },
    label: 'redirect-test',
    stream: false,
    includeRawSnippets: false,
    snippetBytes: 256,
  };
}

function runner(guard?: (url: string, hop: number) => string, overrides: Partial<Limits> = {}): Runner {
  return new Runner(
    new RequestBudget(8),
    // The one test that lets a hop through to an unroutable address caps its own
    // deadlines, so a non-routable IP cannot turn into a 30-second test.
    { ...DEFAULT_LIMITS, ...overrides },
    new Redactor(),
    guard,
  );
}

function hitsFrom(server: Hit['server'], url: string): Hit | undefined {
  return hits.find((hit) => hit.server === server && hit.url === url);
}

describe('credentials across a redirect hop', () => {
  it('drops every credential header on a cross-origin hop', async () => {
    hits.length = 0;
    const subject = runner();
    const capture = await subject.post(request('/cross'));

    expect(capture.status).toBe(200);
    expect(capture.redirects).toBe(1);
    expect(capture.responseHeaders.redirectNote).toContain('cross-origin');
    expect(capture.responseHeaders.redirectNote).toContain('authorization');
    expect(capture.responseHeaders.redirectNote).toContain('x-api-key');
    expect(subject.stats.redirectsStripped).toBe(1);

    const arrived = hitsFrom('target', '/final');
    expect(arrived).toBeDefined();
    expect(arrived?.headers.authorization).toBeUndefined();
    expect(arrived?.headers['x-api-key']).toBeUndefined();
    // The headers that carry no credential are still sent: this is a hop, not a reset.
    expect(arrived?.headers['content-type']).toBe('application/json');
  });

  it('keeps credentials on a same-origin hop', async () => {
    hits.length = 0;
    const subject = runner();
    const capture = await subject.post(request('/same'));

    expect(capture.status).toBe(200);
    expect(capture.redirects).toBe(1);
    expect(capture.responseHeaders.redirectNote).toBe('');
    expect(subject.stats.redirectsStripped).toBe(0);
    expect(hitsFrom('origin', '/same-final')?.headers.authorization).toBe('Bearer sk-live-0123456789abcdef');
  });
});

describe('the per-hop URL policy', () => {
  it('classifies a hop it follows and records the class', async () => {
    hits.length = 0;
    const subject = runner(makeRedirectGuard({}));
    const capture = await subject.post(request('/cross'));

    expect(capture.status).toBe(200);
    expect(capture.responseHeaders.redirectNote).toContain('hop 1 classified localhost-http');
  });

  it('refuses a hop into a private network the operator never allowed', async () => {
    const subject = runner(makeRedirectGuard({}));
    const error: unknown = await subject.post(request('/to-private')).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(RunnerError);
    expect((error as RunnerError).kind).toBe('unsupported');
    expect((error as RunnerError).message).toContain('refused redirect hop 1');
    expect((error as RunnerError).message).toContain('private network');
    // The request never left the process: the capture still shows zero redirects.
    expect((error as RunnerError).capture?.redirects).toBe(0);
  });

  it('treats the link-local metadata address as private', async () => {
    const subject = runner(makeRedirectGuard({}));
    const error: unknown = await subject.post(request('/to-metadata')).catch((thrown: unknown) => thrown);

    expect((error as RunnerError).message).toContain('refused redirect hop 1');
    expect((error as RunnerError).message).toContain('private network');
  });

  it('refuses a hop that carries credentials inside the URL', async () => {
    const subject = runner(makeRedirectGuard({}));
    const error: unknown = await subject.post(request('/to-credentials')).catch((thrown: unknown) => thrown);

    expect((error as RunnerError).message).toContain('refused redirect hop 1');
    expect((error as RunnerError).message).toContain('embedded credentials');
  });

  it('follows the private hop once --allow-private is given', async () => {
    const subject = runner(makeRedirectGuard({ allowPrivate: true }), { timeoutMs: 1500, idleTimeoutMs: 1500 });
    const error: unknown = await subject.post(request('/to-private')).catch((thrown: unknown) => thrown);

    // The guard let it through, so what fails next is the network — nothing in
    // this suite talks to 10.11.12.13, and that is the honest outcome here.
    expect(error).toBeInstanceOf(RunnerError);
    expect((error as RunnerError).message).not.toContain('refused redirect hop');
    expect((error as RunnerError).kind).not.toBe('budget');
  }, 30_000);
});
