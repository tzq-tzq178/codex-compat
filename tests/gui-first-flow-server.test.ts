/**
 * The first flow, end to end, on a real HTTP port.
 *
 * It holds the promises §1 owes a visitor who has never seen this tool:
 *  1. the page a browser actually renders is enough to start a run — the form carries the run
 *     id, so a click does not land on the "no precheck recorded" refusal that only the tests
 *     were able to avoid;
 *  2. a key typed into the page reaches the child process, and appears in no command line,
 *     no run record and no report;
 *  3. nothing that cannot be run is run: no key, a bad address and an unconfirmed private
 *     target each send zero requests;
 *  4. the model list comes from the endpoint when it can, and says why when it cannot.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const HISTORY = mkdtempSync(join(tmpdir(), 'gui-first-flow-'));
/** A key-shaped sentinel. It is not a credential, and every assertion below looks for its absence. */
const TYPED_KEY = 'sk-first-flow-sentinel-not-a-real-key';

let gui: ChildProcess;
let base = '';
let stub: Server;
let stubPort = 0;
const seen: Array<{ method: string; url: string; authorization: string | null }> = [];
/** What the stub answers for anything that is not the model list. */
const stubStatus = 401;
/**
 * What the stub answers with for the model list. P0-4 needs the empty answer as a case of its own:
 * a well-formed list with nothing in it is an answer, not a malformed response.
 */
let stubModels = '{"data":[{"id":"m-one"},{"id":"m-two"}]}';

function stubUrl(path = '/v1'): string {
  return `http://127.0.0.1:${stubPort}${path}`;
}

async function post(path: string, form: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: await adminForm(base, form),
    redirect: 'manual',
  });
}

async function snapshot(runId: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}/api/run/${runId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

async function waitForTerminal(runId: string, timeoutMs = 90_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    last = await snapshot(runId);
    if (['completed', 'stopped', 'failed'].includes(String(last.state))) return last;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`run ${runId} did not finish: ${JSON.stringify(last)}`);
}

/**
 * What a browser would submit from the rendered page: every input inside the first-flow form,
 * with the password box left out — a browser never fills it for the operator, the operator does.
 * Radios and checkboxes are left out too: an unticked box is not submitted at all, and the P0
 * rules are exactly about which boxes the operator ticked.
 */
function firstFlowFields(html: string): Record<string, string> {
  const form = /<form method="post" action="\/run" id="firstFlow">([\s\S]*?)<\/form>/.exec(html);
  expect(form).not.toBeNull();
  const fields: Record<string, string> = {};
  for (const tag of (form?.[1] ?? '').matchAll(/<input[^>]*>/g)) {
    const name = /name="([^"]+)"/.exec(tag[0])?.[1];
    if (name === undefined || name === 'apiKey') continue;
    if (/\stype="(radio|checkbox)"/.test(tag[0])) continue;
    fields[name] = /value="([^"]*)"/.exec(tag[0])?.[1] ?? '';
  }
  return fields;
}

/** Everything the execution side wrote for this run except the rendered page, as one string. */
function runArtifactText(runId: string): string {
  const dir = join(HISTORY, runId);
  if (!existsSync(dir)) return '';
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((file) => !file.endsWith('.html'))
    .map((file) => {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return '';
      }
    })
    .join('\n');
}

beforeAll(async () => {
  stub = createHttpServer((request, response) => {
    const url = request.url ?? '/';
    seen.push({ method: request.method ?? '', url, authorization: request.headers.authorization ?? null });
    if (url.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(stubModels);
      return;
    }
    response.writeHead(stubStatus, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'stub refusal', type: 'invalid_request_error' } }));
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', () => resolve()));
  stubPort = (stub.address() as AddressInfo).port;

  gui = spawn(process.execPath, ['--import', 'tsx', join(REPO, 'scripts/gui-run.mjs'), '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GUI_REPORT_ROOT: HISTORY },
  });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('gui-run never printed GUI_PORT')), 90_000);
    gui.stdout?.on('data', (chunk: Buffer) => {
      const match = /GUI_PORT=(\d+)/.exec(String(chunk));
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    gui.on('exit', (code) => reject(new Error(`gui-run exited early: ${String(code)}`)));
  });
  base = `http://127.0.0.1:${port}`;
}, 120_000);

afterAll(() => {
  gui?.kill();
  stub?.close();
  rmSync(HISTORY, { recursive: true, force: true });
});

describe('the first flow as a browser sees it', { timeout: 120_000 }, () => {
  it('starts a run from the rendered page, with the run id the page itself carries', async () => {
    const page = await fetch(`${base}/`);
    const html = await page.text();
    const fields = firstFlowFields(html);
    expect(fields.runId ?? '').not.toBe('');
    // P0-1: the page no longer carries a hidden mode, so a run cannot inherit "real" by omission.
    // Neither radio is ticked, and the button a visitor would click is disabled until one is.
    expect(html).toContain('name="mode" value="mock"');
    expect(html).toContain('name="mode" value="real"');
    expect(html).not.toMatch(/name="mode" value="real"[^>]*checked/);
    expect(html).not.toMatch(/name="mode" value="mock"[^>]*checked/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    // The click itself is under test, not the endpoint: run it offline.
    const started = await post('/run', { ...fields, mode: 'mock', mockScenario: 'pass', model: 'stub-model' });
    expect(started.status).toBe(303);
    const location = started.headers.get('location') ?? '';
    expect(location.startsWith('/run/')).toBe(true);
    const record = await waitForTerminal(location.replace('/run/', ''));
    expect(record.state).toBe('completed');
  });

  it('offers the model as a select, with a manual field for endpoints whose list is unreachable', async () => {
    const html = await (await fetch(`${base}/`)).text();

    // P0-7: a dropdown, populated from the endpoint's own list.
    expect(html).toMatch(/<select[^>]*id="model"/);
    expect(html).toMatch(/<select[^>]*name="model"/);
    // …and a way out when that list cannot be fetched at all — the endpoints that need the
    // most help are exactly the ones whose model list is unavailable.
    expect(html).toContain('name="modelManual"');
    // P0-4: the live region that carries "the list did not load, and why".
    expect(html).toContain('id="modelLookupLive"');
  });

  it('keeps the advanced options inside the same form as the first flow (P0-2)', async () => {
    const html = await (await fetch(`${base}/`)).text();
    const start = html.indexOf('id="firstFlow"');
    const form = html.slice(start, html.indexOf('</form>', start));

    // A separate form would post its own fields nowhere: the panel has to travel with the
    // three fields it is meant to modify.
    expect(form).toContain('name="maxRequests"');
    expect(form).toContain('name="timeoutMs"');
    expect(form).toContain('name="scenarios"');
    expect(form).toContain('<details class="panel advanced"');
  });

  it('hands a typed key to the child process and keeps it out of every record', async () => {
    const before = seen.length;
    // The preview the page shows is the argv that runs, so the promise starts here.
    const preview = await post('/?format=json', {
      runId: 'ff02',
      mode: 'real',
      baseUrl: stubUrl(),
      apiKey: TYPED_KEY,
      model: 'stub-model',
      consent: '1',
    });
    const previewed = (await preview.json()) as { args?: string[]; ready?: boolean };
    expect(previewed.ready).toBe(true);
    const argv = (previewed.args ?? []).join(' ');
    // A typed key is handed over in the child's own environment under the CLI's first
    // candidate name, so the password appears in no argument — not even as a variable name —
    // and the hand-off itself is proven below by the stub seeing it.
    expect(argv).not.toContain(TYPED_KEY);
    expect(argv).not.toContain('--api-key');
    expect(argv).toContain('stub-model');

    const started = await post('/run', { runId: 'ff02' });
    expect(started.status).toBe(303);
    const runId = (started.headers.get('location') ?? '').replace('/run/', '');
    expect(runId).toBe('ff02');
    await waitForTerminal(runId);

    // The value reached the child: the stub saw it in an Authorization header.
    const requests = seen.slice(before);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.some((entry) => entry.authorization === `Bearer ${TYPED_KEY}`)).toBe(true);

    // And it is nowhere else: not in the record, not in the config the record keeps, not in
    // any artifact the run wrote.
    const record = await snapshot(runId);
    const config = (record as { config?: Record<string, unknown> }).config ?? {};
    expect(config.keySource).toBe('value');
    expect(config.keyProvided).toBe(true);
    expect(config.apiKeyEnv).toBe('CODEX_COMPAT_API_KEY');
    expect(JSON.stringify(record)).not.toContain(TYPED_KEY);
    expect(runArtifactText(runId)).not.toContain(TYPED_KEY);

    // §3: the result page is the other place a hand-over could leak, because it is the page that
    // offers a configuration to copy. Fetch it and look for the password there too.
    const resultPage = await fetch(`${base}/report/${runId}`);
    expect(resultPage.status).toBe(200);
    const resultHtml = await resultPage.text();
    expect(resultHtml).toContain('检测结果');
    expect(resultHtml).not.toContain(TYPED_KEY);
  });

  it('asks the endpoint for its model list, and refuses to ask without a key or consent', async () => {
    const before = seen.length;
    // A private-network address without the operator's confirmation: the same rule a run
    // follows, so the endpoint is never contacted. (Loopback is its own class and needs no
    // confirmation — that is why the private address, not the stub's, is used here.)
    const refusedPolicy = await post('/api/models', { baseUrl: 'http://10.0.0.1:8000/v1', apiKey: TYPED_KEY });
    const policyBody = (await refusedPolicy.json()) as { state: string; reasonClass: string };
    expect(policyBody.state).toBe('failed');
    expect(policyBody.reasonClass).toBe('url-policy');
    expect(seen.length).toBe(before);

    const refusedKey = await post('/api/models', { baseUrl: stubUrl(), consent: '1' });
    const keyBody = (await refusedKey.json()) as { state: string; reasonClass: string };
    expect(keyBody.state).toBe('failed');
    expect(keyBody.reasonClass).toBe('no-key');
    expect(seen.length).toBe(before);

    const answered = await post('/api/models', { baseUrl: stubUrl(), apiKey: TYPED_KEY, consent: '1' });
    const listed = (await answered.json()) as { state: string; models?: string[] };
    expect(listed.state).toBe('ok');
    expect(listed.models).toEqual(['m-one', 'm-two']);
    expect(seen.length).toBe(before + 1);
    expect(seen[before]?.url).toBe('/v1/models');
  });

  it('sends nothing when the form cannot be run', async () => {
    const before = seen.length;
    const noKey = await post('/run', { runId: 'ff03', mode: 'real', baseUrl: stubUrl(), model: 'stub-model', consent: '1' });
    expect(noKey.status).toBe(400);
    expect(await noKey.text()).toContain('尚不能启动');

    const badAddress = await post('/run', { runId: 'ff04', mode: 'real', baseUrl: 'not-a-url', apiKey: TYPED_KEY, model: 'stub-model' });
    expect(badAddress.status).toBe(400);

    const unconfirmed = await post('/run', { runId: 'ff05', mode: 'real', baseUrl: 'http://10.0.0.1:8000/v1', apiKey: TYPED_KEY, model: 'stub-model' });
    expect(unconfirmed.status).toBe(400);

    // P0-1: consent is a rule about a real run, not about a class of address — so the same stub a
    // confirmed run may contact is untouchable until the box is ticked.
    const unconfirmedLoopback = await post('/run', { runId: 'ff06', mode: 'real', baseUrl: stubUrl(), apiKey: TYPED_KEY, model: 'stub-model' });
    expect(unconfirmedLoopback.status).toBe(400);

    expect(seen.length).toBe(before);
  });
});

describe('the consent the first screen never asked for (P0-1)', { timeout: 120_000 }, () => {
  async function page(query = ''): Promise<string> {
    return (await fetch(`${base}/${query}`)).text();
  }

  it('keeps the consent row in the page, hidden until the operator picks a real run', async () => {
    const html = await page();
    const start = html.indexOf('id="firstFlow"');
    const form = html.slice(start, html.indexOf('</form>', start));

    // The row travels with the form the browser renders: it is there to be revealed, not only
    // after a precheck round trip.
    expect(form).toContain('id="consentRow"');
    expect(form).toContain('name="consentField"');
    expect(form).toMatch(/<div class="consent-row" id="consentRow"[^>]*hidden/);
    // The banner a visitor reads is the one the mode switch rewrites, and the page script is
    // where that happens — the row and the banner have to be named in it.
    expect(html).toContain('id="modeBanner"');
    expect(html).toContain('consentRow');
    expect(html).toContain('modeBanner');

    // A page that already holds a real precheck renders the row visible: the server state and
    // the checkbox agree before the visitor touches anything.
    const real = await page(`?mode=real&baseUrl=${encodeURIComponent(stubUrl())}&consent=1`);
    const realForm = real.slice(
      real.indexOf('id="firstFlow"'),
      real.indexOf('</form>', real.indexOf('id="firstFlow"')),
    );
    expect(realForm).not.toMatch(/<div class="consent-row" id="consentRow"[^>]*hidden/);
  });

  it('carries a consent ticked on the first screen into the run, over a precheck that stored the opposite', async () => {
    const before = seen.length;
    const runId = firstFlowFields(await page()).runId ?? 'ffp1';

    // The precheck round the visitor makes while the box is still unticked.
    const precheck = await post('/run', {
      runId,
      mode: 'real',
      baseUrl: stubUrl(),
      apiKey: TYPED_KEY,
      model: 'stub-model',
      action: 'precheck',
      wantHtml: '0',
    });
    expect(precheck.status).toBe(200);
    expect(((await precheck.json()) as { ready?: boolean }).ready).toBe(false);

    // Then they tick the box and click start, on the same first screen.
    const started = await post('/run', { runId, consent: '1', consentField: '1' });
    expect(started.status).toBe(303);
    const realId = (started.headers.get('location') ?? '').replace('/run/', '');
    await waitForTerminal(realId);
    expect(seen.length).toBeGreaterThan(before);
  });

  it('starts a private-network run after the box is ticked, over a precheck that stored no consent', async () => {
    // P0-1, second half: the two CLI flags follow from the consent plus the address class. They are
    // not fields the first flow submits, so inheriting them from the stored round left a private
    // target refused after the box had been ticked — the page said 「该端点需要显式确认」 with the
    // checkbox visibly ticked, and the click never reached the runner. A loopback stub cannot see
    // this (it needs no flag), which is why the first round of tests passed over it.
    const privateUrl = 'http://10.0.0.1:8000/v1';
    const runId = 'ffp1-private';

    // The stored round holds no consent at all, so it also holds no flag.
    const held = await post('/run', {
      runId,
      mode: 'real',
      baseUrl: privateUrl,
      apiKey: TYPED_KEY,
      model: 'stub-model',
      action: 'precheck',
      wantHtml: '0',
    });
    const heldBody = (await held.json()) as { ready?: boolean; blockers?: string[]; args?: string[] };
    expect(heldBody.ready).toBe(false);
    expect((heldBody.blockers ?? []).join(' ')).toContain('--allow-private');
    expect(heldBody.args ?? []).not.toContain('--allow-private');

    // The merge path the first screen actually uses: the stored round held no consent, and the
    // submitted form holds nothing but the tick. Before the fix this came back 400 with the
    // 「该端点需要显式确认」 blocker, because the flags were inherited instead of derived.
    const started = await post('/run', { runId, consent: '1', consentField: '1' });
    expect(started.status).toBe(303);

    // And the flags the page never submits are derived from the consent it does submit.
    const confirmed = await post('/run', {
      runId: `${runId}-again`,
      mode: 'real',
      baseUrl: privateUrl,
      apiKey: TYPED_KEY,
      model: 'stub-model',
      consent: '1',
      consentField: '1',
      action: 'precheck',
      wantHtml: '0',
    });
    const confirmedBody = (await confirmed.json()) as { ready?: boolean; args?: string[] };
    expect(confirmedBody.ready).toBe(true);
    expect(confirmedBody.args ?? []).toContain('--allow-private');
  });

  it('reads an unticked box on the first screen as no consent, whatever a precheck stored', async () => {
    const before = seen.length;
    const runId = 'ffp2';

    const precheck = await post('/run', {
      runId,
      mode: 'real',
      baseUrl: stubUrl(),
      apiKey: TYPED_KEY,
      model: 'stub-model',
      consent: '1',
      consentField: '1',
      action: 'precheck',
      wantHtml: '0',
    });
    expect(precheck.status).toBe(200);
    expect(((await precheck.json()) as { ready?: boolean }).ready).toBe(true);

    // The box is unticked, so the browser sends the marker and no `consent`: the run must not
    // inherit the earlier tick.
    const started = await post('/run', { runId, consentField: '1' });
    expect(started.status).toBe(400);
    expect(await started.text()).toContain('尚不能启动');
    expect(seen.length).toBe(before);
  });
});

/*
 * P0-2: the folded section is decoration if the server drops its fields on the way to the process.
 *
 * A direct start is where that shows: the page render already stored a precheck of its own (the
 * page is addressable, and the model lookup refreshes it), the operator then types into both the
 * first screen and the folded section and clicks start — and nothing else is left to rescue the
 * fields the merge forgot. The command the process actually runs is the only honest witness.
 */
describe('a direct start that carries the advanced fields (P0-2)', { timeout: 120_000 }, () => {
  it('runs what the form said: the typed model, every limit, one scenario, the level floor', async () => {
    const rendered = firstFlowFields(
      await (await fetch(`${base}/?mode=real&baseUrl=${encodeURIComponent(stubUrl())}`)).text(),
    );
    const runId = rendered.runId ?? '';
    expect(runId).not.toBe('');
    const seenBefore = seen.length;

    const started = await post('/run', {
      ...rendered,
      mode: 'real',
      baseUrl: stubUrl(),
      apiKey: TYPED_KEY,
      model: 'm-one',
      modelManual: 'm-manual',
      maxRequests: '3',
      timeoutMs: '12345',
      idleTimeoutMs: '2345',
      maxResponseBytes: '4096',
      minLevel: 'CODEX-SMOKE-TESTED',
      scenarios: 'a',
      consent: '1',
      consentField: '1',
      action: 'run',
    });
    expect(started.status).toBe(303);

    const done = await waitForTerminal(runId);
    const notes = (done.notes as Array<{ text?: string }>).map((entry) => entry.text ?? '').join('\n');
    const config = done.config as {
      modelManual?: string;
      scenarios?: string[];
      minLevel?: string;
      limits?: Record<string, number | null>;
    };

    // What the child process was actually told to run.
    expect(notes).toContain('--model m-manual');
    expect(notes).toContain('--max-requests 3');
    expect(notes).toContain('--timeout 12345');
    expect(notes).toContain('--idle-timeout 2345');
    expect(notes).toContain('--max-response-bytes 4096');
    expect(notes).toContain('--min-level CODEX-SMOKE-TESTED');
    expect(notes).toContain('--only a');

    // And what the page reads back afterwards.
    expect(config.modelManual).toBe('m-manual');
    expect(config.scenarios).toEqual(['a']);
    expect(config.minLevel).toBe('CODEX-SMOKE-TESTED');
    expect(config.limits).toEqual({
      maxRequests: 3,
      timeoutMs: 12345,
      idleTimeoutMs: 2345,
      maxResponseBytes: 4096,
    });

    // 0.7 regression: a real run whose model was typed into the manual field still reaches the
    // two minimal protocol probes with that same model. The probes used to require the select's
    // `model` value and silently skipped a typo-tolerant manual-model run, leaving both rows
    // "not-run" on a real result page.
    const probeDeadline = Date.now() + 10_000;
    let protocols = done.protocols as Record<string, { status?: string }>;
    while (
      Date.now() < probeDeadline &&
      (protocols.chat?.status === 'running' || protocols.messages?.status === 'running')
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      protocols = (await snapshot(runId)).protocols as Record<string, { status?: string }>;
    }
    const probePaths = seen
      .slice(seenBefore)
      .filter((entry) => /\/chat\/completions$/.test(entry.url) || /\/messages$/.test(entry.url))
      .map((entry) => entry.url)
      .sort();
    expect(probePaths).toEqual(['/v1/chat/completions', '/v1/messages']);
    expect(protocols.chat?.status).toBe('failed');
    expect(protocols.messages?.status).toBe('failed');
  });

  it('leaves an untouched folded section alone instead of inventing limits for it', async () => {
    const rendered = firstFlowFields(
      await (await fetch(`${base}/?mode=real&baseUrl=${encodeURIComponent(stubUrl())}`)).text(),
    );
    const runId = rendered.runId ?? '';

    // Nothing in the folded section is touched: the stored round keeps the defaults, so the run
    // carries no invented limit of its own.
    const started = await post('/run', {
      ...rendered,
      mode: 'real',
      baseUrl: stubUrl(),
      apiKey: TYPED_KEY,
      model: 'm-one',
      consent: '1',
      consentField: '1',
      action: 'run',
    });
    expect(started.status).toBe(303);
    const done = await waitForTerminal(runId);
    const notes = (done.notes as Array<{ text?: string }>).map((entry) => entry.text ?? '').join('\n');
    expect(notes).not.toContain('--max-requests 0');
    expect(done.config).toMatchObject({ minLevel: null, scenarios: [], modelManual: null });
  });
});

/*
 * The acceptance row that says the merge must leave the demo alone. The demo entry posts from its
 * own form, with its own run id and its own hidden mode, so it never passes through
 * `mergeMainFields` — and completing the list above must not have changed that.
 */
describe('the demo entry, after the merge grew (P0-2)', { timeout: 120_000 }, () => {
  it('still runs offline from its own form without touching the endpoint', async () => {
    const rendered = firstFlowFields(await (await fetch(`${base}/`)).text());
    const demoRunId = `${rendered.runId ?? ''}-demo`;
    expect(rendered.runId).toBeDefined();
    const before = seen.length;

    const started = await post('/run', {
      runId: demoRunId,
      mode: 'mock',
      mockScenario: 'pass',
      demoRun: '1',
    });
    expect(started.status).toBe(303);

    const done = await waitForTerminal(demoRunId);
    expect(done.state).toBe('completed');
    expect(seen.length).toBe(before);
  });
});

/*
 * P0-4, the two halves of it.
 *
 * The page half: the script that writes the lookup message has to find the node it writes into. It
 * used to read it once at parse time while the node still sat below the script, so the reference was
 * null and every message — success, empty, failure — went nowhere. That is a page-order fact, and it
 * is asserted as one, because the failure mode is invisible: nothing errors, nothing appears.
 *
 * The server half: an endpoint that answers with a well-formed empty list has answered. It used to
 * share the "not a model list" state with a genuinely malformed response, so a working endpoint that
 * offers nothing to pick read as a broken one.
 */
describe('the model lookup, the page and the empty list (P0-4)', { timeout: 120_000 }, () => {
  it('renders the status node before the script that writes into it', async () => {
    const html = await (await fetch(`${base}/`)).text();
    const node = html.indexOf('id="modelLookupLive"');
    const script = html.indexOf('<script>');
    expect(node).toBeGreaterThan(-1);
    expect(script).toBeGreaterThan(-1);
    expect(node).toBeLessThan(script);
    expect(html).toContain('aria-live="polite"');
    // Exactly one such node: a second copy would leave the script writing into the wrong one.
    expect(html.match(/id="modelLookupLive"/g)).toHaveLength(1);
  });

  it('answers a well-formed empty list with its own state, and a malformed one with bad-shape', async () => {
    const before = seen.length;
    try {
      stubModels = '{"data":[]}';
      const empty = await post('/api/models', { baseUrl: stubUrl(), apiKey: TYPED_KEY, consent: '1' });
      const emptyBody = (await empty.json()) as { state: string; models?: string[]; reasonClass: string };
      expect(emptyBody.state).toBe('empty');
      expect(emptyBody.reasonClass).toBe('empty-list');
      expect(emptyBody.models).toEqual([]);

      // The contrast case: no list at all is still a malformed response, and stays distinct.
      stubModels = '{"unexpected":true}';
      const malformed = await post('/api/models', { baseUrl: stubUrl(), apiKey: TYPED_KEY, consent: '1' });
      const malformedBody = (await malformed.json()) as { state: string; reasonClass: string };
      expect(malformedBody.state).toBe('failed');
      expect(malformedBody.reasonClass).toBe('bad-shape');
    } finally {
      stubModels = '{"data":[{"id":"m-one"},{"id":"m-two"}]}';
    }
    expect(seen.length).toBe(before + 2);
  });

  it('still offers the models it does have, unchanged', async () => {
    const answered = await post('/api/models', { baseUrl: stubUrl(), apiKey: TYPED_KEY, consent: '1' });
    const listed = (await answered.json()) as { state: string; models?: string[] };
    expect(listed.state).toBe('ok');
    expect(listed.models).toEqual(['m-one', 'm-two']);
  });
});
