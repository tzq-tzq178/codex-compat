#!/usr/bin/env node
/**
 * The acceptance probe for the UI visual gate (work order §五.3 / §六).
 *
 * Why this exists: 豆包's re-verification reads the DOM of a real browser at 390×844 and measures
 * computed values, while the unit suite can only parse server-produced HTML. A statement about
 * narrow screens, touch targets or main-area wording that no one can re-run is not evidence, so
 * this script is committed instead of living in a scratch directory: it starts the shipped GUI
 * (`node dist/cli.js gui`), drives Edge headless over CDP, and prints one PASS/FAIL line per
 * check together with the numbers it measured.
 *
 * What it covers without a stub or a network: the three pages that render from bundled content —
 * the first screen (`/`), the same page with the advanced fold open, and the archived
 * protocol-failure sample (`/d03#example-fail-no-tools`). Live run pages (402 / partial / usable)
 * are measured by the acceptance probe in the delivery evidence, because they need a local stub.
 *
 * Usage: node scripts/gui-acceptance-probe.mjs [--out <file.json>] [--keep]
 * Exit code: 0 when every check passes, 1 otherwise (the JSON is written either way).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/microsoft-edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

/** 390×844 is the phone the freeze names; 1200×900 is a desktop that must not regress. */
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1200, height: 900 };

/** §三.1 frozen word list: what the main area may not show. Details folds are stripped first. */
const FROZEN_WORDS = [
  ['incomplete=true', /incomplete=true/g],
  ['scenario step id', /\bscenario-[A-Za-z0-9-]+\/[A-Za-z0-9-]+\b/g],
  ['verdict.level', /verdict\.level/g],
  ['schemaVersion', /schemaVersion/g],
  ['scope.notTested', /scope\.notTested/g],
  ['assertion id', /\b[A-E]-[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+/g],
  ['page code', /\bD0[1-6]\b/g],
  ['sample path', /gui\/d03\/samples/g],
  ['absolute path', /(?:^|[^A-Za-z0-9])(?:[A-Za-z]:\\|\\\\)(?:[^\\\s]+\\+)+[^\\\s]+/g],
];

const MEASURE = `(() => {
  const round = (n) => Math.round(n * 100) / 100;
  const box = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id ? '#' + el.id : '',
      cls: String(el.className || '').slice(0, 24),
      x: round(rect.left),
      right: round(rect.right),
      w: round(rect.width),
      h: round(rect.height),
      radius: style.borderTopLeftRadius,
      transition: style.transitionDuration,
      weight: style.fontWeight,
      text: String(el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 24),
    };
  };
  const doc = document.documentElement;
  const ownScroller = (el) => {
    for (let node = el.parentElement; node !== null && node !== document.body; node = node.parentElement) {
      if (['auto', 'scroll', 'hidden'].includes(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  };
  const overflowing = [...document.querySelectorAll('body *')]
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((entry) => entry.rect.width > 0 && (entry.rect.right > doc.clientWidth + 1 || entry.rect.left < -1))
    .filter((entry) => !ownScroller(entry.el))
    .slice(0, 12)
    .map((entry) => ({ tag: entry.el.tagName.toLowerCase(), cls: String(entry.el.className || '').slice(0, 30), right: round(entry.rect.right), left: round(entry.rect.left) }));
  const tappable = [...document.querySelectorAll('a, button, select, input, summary, label')]
    .filter((el) => { const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; })
    .map(box);
  return {
    innerWidth: window.innerWidth,
    docScrollWidth: doc.scrollWidth,
    docClientWidth: doc.clientWidth,
    overflowing,
    undersized: tappable.filter((entry) => entry.tag !== 'input' && (entry.h < 44 || entry.w < 44)),
    buttons: tappable.filter((entry) => entry.tag === 'button'),
    links: tappable.filter((entry) => entry.tag === 'a'),
  };
})()`;

const SCAN = `(() => {
  const frozen = ${JSON.stringify(FROZEN_WORDS.map(([name]) => name))};
  const patterns = ${JSON.stringify(FROZEN_WORDS.map(([, pattern]) => ({ source: pattern.source, flags: pattern.flags })))};
  const clone = document.body.cloneNode(true);
  for (const tag of ['script', 'style', 'details', 'template']) {
    for (const el of [...clone.querySelectorAll(tag)]) el.remove();
  }
  const text = String(clone.innerText || clone.textContent || '').replace(/\\u00a0/g, ' ');
  const hits = [];
  patterns.forEach((pattern, index) => {
    const matcher = new RegExp(pattern.source, pattern.flags);
    let match;
    while ((match = matcher.exec(text)) !== null) {
      hits.push({
        rule: frozen[index],
        hit: match[0],
        context: text.slice(Math.max(0, match.index - 60), match.index + 60).replace(/\\s+/g, ' '),
      });
      if (match[0] === '') matcher.lastIndex += 1;
      if (hits.length > 60) break;
    }
  });
  const conclusion = document.querySelector('#d03-body .panel.conclusion') ?? document.querySelector('.panel.conclusion');
  const tone = document.querySelector('#d03-body .conclusion-tone') ?? document.querySelector('.conclusion-tone');
  const headline = document.querySelector('#d03-body .conclusion-headline') ?? document.querySelector('.conclusion-headline');
  return {
    hits,
    conclusion: conclusion === null ? null : {
      classList: String(conclusion.className),
      borderLeftColor: getComputedStyle(conclusion).borderLeftColor,
      background: getComputedStyle(conclusion).backgroundColor,
      toneWord: tone === null ? null : tone.textContent.trim(),
      headline: headline === null ? null : headline.textContent.trim(),
    },
  };
})()`;

/**
 * R12 (third visual-gate round): monospace tokens — absolute paths, 64-character SHA-256 — are
 * single unbreakable words when they contain no hyphen or slash. On a 390px screen they must wrap
 * instead of widening the document. A local checkout with a short path would pass without ever
 * exercising the rule, so the check injects a 64-character hash (no break opportunity at all) into
 * the open fold's `<code>` and measures again: the measurement, not the machine's path length,
 * decides whether the rule exists. Measured before the fix on 651d512: scrollWidth=481 vs 390.
 */
const LONG_TOKEN = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const LONG_TOKEN_INJECT = `(() => {
  const folds = [...document.querySelectorAll('details')];
  for (const fold of folds) fold.open = true;
  const candidates = [...document.querySelectorAll('code')];
  const target = candidates.sort((a, b) => b.textContent.length - a.textContent.length)[0] ?? null;
  if (target === null) return null;
  target.textContent = ${JSON.stringify(LONG_TOKEN)};
  return { length: target.textContent.length, inFold: target.closest('details') !== null };
})()`;

class Session {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id === undefined) return;
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    });
  }

  send(method, params = {}) {
    this.id += 1;
    const id = this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
}

const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/** Windows keeps the browser's profile files open for a moment after the exit signal. */
function waitForExit(child, budgetMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, budgetMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function log(line) {
  process.stdout.write(`${line}\n`);
}

async function waitHttp(url, attempts = 60) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* the server is still coming up */
    }
    await sleep(250);
  }
  throw new Error(`no answer from ${url}`);
}

async function connect(cdpPort) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = list.find((entry) => entry.type === 'page');
      if (page !== undefined && page.webSocketDebuggerUrl !== undefined) {
        const ws = new globalThis.WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener('open', resolve, { once: true });
          ws.addEventListener('error', reject, { once: true });
        });
        return new Session(ws);
      }
    } catch {
      /* the browser is still coming up */
    }
    await sleep(250);
  }
  throw new Error('the headless browser never offered a page target');
}

function edgePath() {
  for (const candidate of EDGE_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * One PNG of the frame as it stands. Headless Edge hands back the previous paint for a moment
 * after a navigation, so the first capture is discarded and the second one is kept — and the URL
 * the shot belongs to is read back, because a picture that cannot name its own page is not
 * evidence.
 */
async function screenshot(session, file) {
  await session.send('Page.captureScreenshot', { format: 'png' });
  await sleep(300);
  const shot = await session.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, shot.data, 'base64');
  return { file, url: await session.evaluate('location.href') };
}

async function snapshot(session, name, url, viewport, expandFold) {
  await session.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
  await session.send('Page.navigate', { url });
  await sleep(900);
  if (url.includes('#')) {
    for (let i = 0; i < 12; i += 1) {
      if ((await session.evaluate(`Boolean(document.querySelector('.panel.conclusion'))`)) === true) break;
      await sleep(250);
    }
  }
  if (expandFold === true) {
    await session.evaluate(`(() => { const d = document.querySelector('details.panel.advanced'); if (d !== null) d.open = true; return true; })()`);
    await sleep(250);
  }
  return {
    name,
    url,
    viewport,
    measured: await session.evaluate(MEASURE),
    scanned: await session.evaluate(SCAN),
  };
}

/** Every check returns { name, ok, detail }; the caller prints them and decides the exit code. */
function checksFor(page) {
  const checks = [];
  const { measured, scanned } = page;
  checks.push({
    name: `${page.name}: no frozen word in the main area`,
    ok: scanned.hits.length === 0,
    detail: scanned.hits.length === 0 ? '0 hits' : JSON.stringify(scanned.hits.slice(0, 3)),
  });
  checks.push({
    name: `${page.name}: document does not scroll sideways (${measured.innerWidth}px)`,
    ok: measured.docScrollWidth <= measured.innerWidth,
    detail: `scrollWidth=${String(measured.docScrollWidth)} innerWidth=${String(measured.innerWidth)}${
      measured.overflowing.length === 0 ? '' : ` offenders=${JSON.stringify(measured.overflowing.slice(0, 3))}`
    }`,
  });
  checks.push({
    name: `${page.name}: every tap target reaches 44px in both directions`,
    ok: measured.undersized.length === 0,
    detail: measured.undersized.length === 0
      ? 'none under 44px'
      : JSON.stringify(measured.undersized.map((entry) => `${entry.tag}${entry.id} ${String(entry.w)}x${String(entry.h)} ${entry.text}`).slice(0, 5)),
  });
  checks.push({
    name: `${page.name}: every button carries the control spec (10px, ≥44px, an eased transition, weight ≤600)`,
    ok: measured.buttons.every((entry) => entry.radius === '10px' && entry.h >= 44 && entry.transition !== '0s' && Number(entry.weight) <= 600),
    detail: measured.buttons.map((entry) => `${entry.text || '(unlabelled)'} r=${entry.radius} h=${String(entry.h)} t=${entry.transition} wght=${entry.weight}`).join(' | '),
  });
  return checks;
}

function conclusionChecks(page, expectation) {
  if (expectation === null) return [];
  const { scanned } = page;
  const c = scanned.conclusion;
  const got = c === null ? null : c.classList;
  return [
    {
      name: `${page.name}: conclusion class is ${expectation.classList}`,
      ok: got !== null && got.includes(expectation.classList),
      detail: `class="${String(got)}" tone="${String(c === null ? null : c.toneWord)}"`,
    },
    {
      name: `${page.name}: conclusion headline says ${expectation.headline}`,
      ok: c !== null && c.headline.includes(expectation.headline),
      detail: String(c === null ? null : c.headline),
    },
  ];
}

/**
 * R12: the long-token wrap. Runs on a snapshot whose fold was opened and whose first `<code>` was
 * replaced by LONG_TOKEN; a document that stays inside the viewport proves the stylesheet wraps
 * unbreakable words instead of relying on local paths happening to be short.
 */
function longTokenChecks(entry) {
  const { measured, injected } = entry;
  return [{
    name: `${entry.name}: a ${String(injected.length)}-character token in the open fold wraps (document stays inside ${String(measured.innerWidth)}px)`,
    ok: measured.docScrollWidth <= measured.innerWidth,
    detail: `inFold=${String(injected.inFold)} scrollWidth=${String(measured.docScrollWidth)} innerWidth=${String(measured.innerWidth)}${
      measured.overflowing.length === 0 ? '' : ` offenders=${JSON.stringify(measured.overflowing.slice(0, 3))}`
    }`,
  }];
}

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const outFile = outIndex === -1 ? join(tmpdir(), 'gui-acceptance-probe', 'gui-acceptance-probe.json') : args[outIndex + 1];
  const keep = args.includes('--keep');
  const edge = edgePath();
  if (edge === null) {
    log('FAIL  no headless browser found (looked for Edge, Chrome and Chromium in their default places)');
    process.exit(1);
  }
  const root = mkdtempSync(join(tmpdir(), 'gui-acceptance-'));
  mkdirSync(dirname(outFile), { recursive: true });
  const cdpPort = 9411;

  log(`repository: ${REPO}`);
  log(`browser: ${edge}`);
  log(`report root: ${root}`);

  const server = spawn(process.execPath, [join(REPO, 'dist', 'cli.js'), 'gui', '--port', '0'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GUI_REPORT_ROOT: root },
  });
  let base = null;
  const noted = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the GUI server never printed GUI_PORT')), 60_000);
    server.stdout.on('data', (chunk) => {
      const text = String(chunk);
      const match = /GUI_PORT=(\d+)/.exec(text);
      if (match !== null && base === null) {
        base = `http://127.0.0.1:${match[1]}`;
        clearTimeout(timer);
        resolve();
      }
    });
    server.stderr.on('data', (chunk) => noted.push(String(chunk).trim()));
  });
  if (base === null) throw new Error('the GUI server never printed GUI_PORT');
  await waitHttp(`${base}/`);

  const browser = spawn(edge, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    `--remote-debugging-port=${String(cdpPort)}`,
    `--user-data-dir=${join(root, 'edge-profile')}`,
    'about:blank',
  ], { stdio: 'ignore' });
  const session = await connect(cdpPort);

  let report;
  let all = [];
  try {
    // Pictures for the reviewer's own eye: each phone frame is captured while it is the current
    // page (a later capture would photograph whichever page was loaded last), so a reading of
    // 375/390 can be checked against a screenshot of the same frame.
    const shotsDir = join(dirname(outFile), 'gui-acceptance-shots');
    mkdirSync(shotsDir, { recursive: true });
    const shots = [];
    const shoot = async (page) => {
      shots.push(await screenshot(session, join(shotsDir, `${page.name}.png`)));
      return page;
    };
    const pages = [
      await shoot(await snapshot(session, 'first-screen-390', `${base}/`, PHONE, false)),
      await shoot(await snapshot(session, 'first-screen-390-advanced', `${base}/`, PHONE, true)),
      await snapshot(session, 'first-screen-1200', `${base}/`, DESKTOP, false),
      await snapshot(session, 'result-protocol-390', `${base}/d03#example-fail-no-tools`, PHONE, false),
      await shoot(await snapshot(session, 'result-protocol-390-fold', `${base}/d03#example-fail-no-tools`, PHONE, true)),
    ];
    // The two fold-open snapshots get a long path injected and are measured again, then reloaded
    // clean: the reading that decides the R12 check must come from the injected page, never from
    // the length of the path this machine happens to use.
    const longTokens = [];
    for (const page of [pages[1], pages[4]]) {
      // Navigate again before injecting: the pages array has already moved the browser on to the
      // last frame, and a check that measures whatever happens to be loaded measures the wrong page.
      await session.send('Page.navigate', { url: page.url });
      await sleep(900);
      if (page.url.includes('#')) {
        for (let i = 0; i < 12; i += 1) {
          if ((await session.evaluate(`Boolean(document.querySelector('.panel.conclusion'))`)) === true) break;
          await sleep(250);
        }
      }
      const injected = await session.evaluate(LONG_TOKEN_INJECT);
      if (injected === null) throw new Error(`no <code> in the open fold of ${page.name}`);
      const loaded = await session.evaluate('location.href');
      if (loaded !== page.url) throw new Error(`${page.name}: injected into ${String(loaded)}, not ${page.url}`);
      longTokens.push({ name: page.name, injected, measured: await session.evaluate(MEASURE) });
      shots.push(await screenshot(session, join(shotsDir, `${page.name}-long-token.png`)));
      await snapshot(session, page.name, page.url, page.viewport, true);
    }
    report = { base, root, generatedAt: new Date().toISOString(), pages, longTokens, shots };
    all = checksFor(pages[0]).concat(
      checksFor(pages[1]),
      checksFor(pages[2]),
      checksFor(pages[3]),
      checksFor(pages[4]),
      conclusionChecks(pages[3], { classList: 'unusable tone-fail', headline: '不能用' }),
      longTokenChecks(longTokens[0]),
      longTokenChecks(longTokens[1]),
    );
    for (const check of all) log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}  ${check.detail}`);
  } finally {
    browser.kill();
    server.kill();
    await waitForExit(browser, 3000);
    await waitForExit(server, 3000);
    writeFileSync(outFile, `${JSON.stringify(
      { report, checks: all.map((check) => ({ name: check.name, ok: check.ok })) },
      null,
      2,
    )}\n`, 'utf8');
    if (keep !== true) {
      try {
        rmSync(join(root, 'edge-profile'), { recursive: true, force: true, maxRetries: 3 });
      } catch {
        /* Best effort: Windows can still hold the profile, and the directory sits under the temp
           root either way. Cleanup never decides this script's exit code. */
      }
    }
  }

  const failed = all.filter((check) => !check.ok);
  log(`\nUI acceptance probe: ${String(all.length - failed.length)}/${String(all.length)} checks passed`);
  log(`evidence: ${outFile}`);
  for (const line of noted) if (line !== '') log(`[server] ${line}`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
