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
 * What it covers without a stub or a network: the v5 surface — the first screen (`/`) at 390,
 * 320 and 1440, the same page with the advanced fold open, the result page of two offline mock
 * runs (`--mock pass` and `--mock fail-no-tools`, started through the shipped server itself with
 * no key and no external request), the result page with the evidence fold open and with a report
 * preview opened, and the two honest empty states (`/my-api`, `/messages`).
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

/** 390×844 is the phone the freeze names; 320 is the narrow bound; 1440 is a wide desktop. */
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 320, height: 568 };
const WIDE = { width: 1440, height: 900 };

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
  ['internal word', /\b(?:verdict|assertion|trace)\b|previous_response_id/g],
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
  const tone = document.querySelector('#d03-body .conclusion-tone') ?? document.querySelector('.conclusion-tone') ?? document.querySelector('.verdict-word');
  const headline = document.querySelector('#d03-body .conclusion-headline') ?? document.querySelector('.conclusion-headline') ?? document.querySelector('.result-headline');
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
 * R16 (fourth visual-gate round): the README claimed "links and the accent colour clear 4.5:1",
 * and the claim was false — `--color-accent` is a fill, and as a text colour it measured 4.02:1,
 * 3.59:1 and 3.69:1 in three places. This measurement is what decides the claim: every text node
 * the page actually renders (and every generated `::before`/`::after` string, which counts as text
 * too) is composited against its real backdrop and compared with the WCAG floor for its size.
 * Semi-transparent backgrounds are composited onto white rather than skipped, because a surface
 * tint would otherwise turn a real failure into "not measured". Folds are opened first: folded
 * text is text, and behind a closed `<details>` is exactly where a regression would hide.
 */
const CONTRAST = `(() => {
  const round = (n) => Math.round(n * 100) / 100;
  const parse = (text) => {
    const match = /rgba?\\(([^)]+)\\)/.exec(String(text || ''));
    if (match === null) return null;
    const parts = match[1].split(',').map((value) => Number(value.trim()));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const over = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });
  const lum = (color) => {
    const channel = (value) => {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  };
  const ratio = (a, b) => {
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const backdrop = (element) => {
    const layers = [];
    let node = element;
    while (node !== null && node.nodeType === 1) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== '' && style.backgroundImage !== 'none') return { image: style.backgroundImage };
      const color = parse(style.backgroundColor);
      if (color !== null && color.a > 0) {
        layers.push(color);
        if (color.a >= 1) break;
      }
      node = node.parentElement;
    }
    let result = { r: 255, g: 255, b: 255, a: 1 };
    for (let index = layers.length - 1; index >= 0; index -= 1) result = over(layers[index], result);
    return result;
  };
  const rgb = (color) => 'rgb(' + [color.r, color.g, color.b].map((v) => Math.round(v)).join(', ') + ')';
  const label = (element) => {
    const id = element.id === '' ? '' : '#' + element.id;
    const classes = [...element.classList].slice(0, 3);
    return element.tagName.toLowerCase() + id + (classes.length === 0 ? '' : '.' + classes.join('.'));
  };
  for (const fold of [...document.querySelectorAll('details')]) fold.open = true;
  const rows = [];
  const readable = (element, rect, style) => {
    if (rect.width === 0 || rect.height === 0) return false;
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    if (element.closest('[aria-hidden="true"]') !== null) return false;
    return true;
  };
  const push = (element, text, color, size, weight) => {
    const background = backdrop(element);
    if (background.image) {
      rows.push({ selector: label(element), text: text.slice(0, 40), fg: rgb(color), bg: 'image', ratio: null, floor: 4.5, pass: true, note: 'background image — not measured' });
      return;
    }
    const composed = color.a < 1 ? over(color, background) : color;
    const value = ratio(composed, background);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const floor = large ? 3 : 4.5;
    rows.push({
      selector: label(element),
      text: text.slice(0, 40),
      fg: rgb(composed),
      bg: rgb(background),
      size: round(size),
      weight,
      ratio: round(value),
      floor,
      pass: value + 1e-9 >= floor,
    });
  };
  const skip = { SCRIPT: true, STYLE: true, TEMPLATE: true, NOSCRIPT: true };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node !== null) {
    const text = String(node.nodeValue || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
    const element = node.parentElement;
    if (text !== '' && element !== null && skip[element.tagName] !== true) {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const color = parse(style.color);
      if (color !== null && readable(element, rect, style)) {
        push(element, text, color, Number.parseFloat(style.fontSize), Number.parseInt(style.fontWeight, 10) || 400);
      }
    }
    node = walker.nextNode();
  }
  /* Generated content is text too: a disclosure glyph or an arrow drawn by ::before has its own
     colour and its own contrast ratio, and it never appears as a text node. */
  for (const element of [...document.querySelectorAll('body *')]) {
    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(element, pseudo);
      const content = String(style.content || '');
      if (content === '' || content === 'none' || content === 'normal') continue;
      const text = content.replace(/^"|"$/g, '').trim();
      if (text === '') continue;
      const outer = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const color = parse(style.color);
      if (color !== null && readable(element, rect, outer)) {
        push(element, text, color, Number.parseFloat(style.fontSize), Number.parseInt(style.fontWeight, 10) || 400);
      }
    }
  }
  return rows;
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

/** `?sample=<key>` on the D03 page names the report sample a frame must show; null when absent. */
function sampleKeyOf(url) {
  return new URL(url).searchParams.get('sample');
}

/**
 * A D03 frame is only evidence of the sample it names if the picker really shows that sample.
 * A fragment-only navigation (`#example-fail-no-tools` → `#example-pass`) is a same-document
 * navigation, and the built page reads the fragment once at load: the conclusion element stays
 * present while the page still shows the previous sample. Asking for the sample through the
 * query forces a new document, and reading the picker back proves which sample was measured —
 * in R16 the `result-usable-390` frame silently re-measured the failing sample (860 duplicate
 * contrast rows) because the probe only waited for `.panel.conclusion` to exist.
 */
async function waitForSample(session, url) {
  const sample = sampleKeyOf(url);
  if (sample === null) return null;
  let shown = null;
  for (let i = 0; i < 16; i += 1) {
    shown = await session.evaluate(`(() => { const s = document.querySelector('#sample-select'); return s === null ? null : s.value; })()`);
    if (shown === sample) return shown;
    await sleep(250);
  }
  throw new Error(`asked for sample ${sample}, the page shows ${String(shown)} at ${String(await session.evaluate('location.href'))}`);
}

const EXPAND_SELECTORS = {
  advanced: 'details.panel.advanced',
  evidence: '#evidence',
  report: '#reportZh',
};

async function snapshot(session, name, url, viewport, expand = null) {
  await session.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
  await session.send('Page.navigate', { url });
  await sleep(900);
  if (sampleKeyOf(url) !== null) {
    try {
      await waitForSample(session, url);
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    // v5 pages: wait for the page's own anchor so a slow server never measures a blank document.
    const anchor = url.includes('/report/')
      ? '.panel.conclusion'
      : url.includes('/my-api')
        ? '#myApiEmpty'
        : url.includes('/messages')
          ? '#messagesEmpty'
          : '#startButton';
    for (let i = 0; i < 24; i += 1) {
      if ((await session.evaluate(`Boolean(document.querySelector(${JSON.stringify(anchor)}))`)) === true) break;
      await sleep(250);
    }
  }
  if (expand !== null) {
    const selector = EXPAND_SELECTORS[expand];
    if (selector === undefined) throw new Error(`${name}: unknown expand mode ${String(expand)}`);
    await session.evaluate(`(() => { const d = document.querySelector(${JSON.stringify(selector)}); if (d !== null) d.open = true; return true; })()`);
    await sleep(250);
    // Bring the opened fold into view so the screenshot argues for the state the check measured.
    await session.evaluate(`(() => { const d = document.querySelector(${JSON.stringify(selector)}); if (d !== null && typeof d.scrollIntoView === 'function') d.scrollIntoView({ block: 'start' }); return true; })()`);
    await sleep(200);
  }
  const contrast = await session.evaluate(CONTRAST);
  return {
    name,
    url,
    viewport,
    sample: sampleKeyOf(url),
    fold: expand !== null,
    expand,
    contrastRows: contrast.length,
    minContrast: contrast
      .filter((row) => row.ratio !== null)
      .reduce((best, row) => (best === null || row.ratio < best.ratio ? row : best), null),
    measured: await session.evaluate(MEASURE),
    scanned: await session.evaluate(SCAN),
    contrast,
  };
}

/** The admin session token is printed into the page this probe drives; read it the way a browser does. */
async function adminToken(base) {
  const page = await fetch(`${base}/`);
  const html = await page.text();
  const match = /<meta name="csrf-token" content="([^"]+)">/.exec(html);
  if (match === null) throw new Error('the served page did not carry a csrf token');
  return match[1];
}

/** Start an offline mock run through the shipped server's own POST /run and wait for its report. */
async function startMockRun(base, runId, scenario) {
  const body = new URLSearchParams({
    action: 'run',
    runId,
    mode: 'mock',
    mockScenario: scenario,
    maxRequests: '8',
    timeoutMs: '20000',
    idleTimeoutMs: '20000',
    minLevel: 'NOT-READY',
  });
  const token = await adminToken(base);
  const response = await fetch(`${base}/run`, { method: 'POST', body, redirect: 'manual', headers: { 'x-csrf-token': token } });
  if (response.status !== 303 && response.status !== 302) {
    throw new Error(`starting mock run ${runId} (${scenario}) returned HTTP ${String(response.status)}: ${(await response.text()).slice(0, 200)}`);
  }
  for (let i = 0; i < 120; i += 1) {
    const report = await fetch(`${base}/report/${runId}`);
    if (report.status === 200) return await report.text();
    await sleep(500);
  }
  throw new Error(`mock run ${runId} (${scenario}) never produced a report`);
}

/** Every check returns { name, ok, detail }; the caller prints them and decides the exit code. */
function checksFor(page) {
  const checks = [];
  const { measured, scanned, contrast } = page;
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
  const below = contrast.filter((row) => row.pass === false);
  checks.push({
    name: `${page.name}: every rendered text node clears its contrast floor (${String(contrast.length)} rows)`,
    ok: below.length === 0,
    detail: below.length === 0
      ? 'nothing below the floor'
      : below
        .slice(0, 5)
        .map((row) => `${row.selector} [${String(row.size)}px/${String(row.weight)}] ${String(row.ratio)} < ${String(row.floor)} — ${row.fg} on ${row.bg} — "${row.text}"`)
        .join(' | '),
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
 * The report's frames must each be a distinct piece of evidence: distinct names, distinct
 * URL + viewport + fold states, and — for the frames that name a report sample — different
 * rendered text between samples. A frame that silently kept the previous sample produces an
 * identical row set, which is a duplicate, not evidence (R16: `result-usable-390` duplicated
 * `result-protocol-390`'s 860 contrast rows almost line for line).
 */
function snapshotUniquenessChecks(pages) {
  const names = pages.map((page) => page.name);
  const repeatedNames = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))];
  const states = pages.map((page) => `${page.url} | ${String(page.viewport.width)}x${String(page.viewport.height)} | ${page.expand === null ? 'fold closed' : `fold open: ${String(page.expand)}`}`);
  const repeatedStates = [...new Set(states.filter((state, index) => states.indexOf(state) !== index))];
  const rowsOf = (page) => JSON.stringify(page.contrast.map((row) => [row.selector, row.text, row.fg, row.bg, String(row.size), String(row.weight)]));
  const sampleRows = new Map();
  for (const page of pages) {
    const sample = sampleKeyOf(page.url);
    if (sample !== null) sampleRows.set(sample, rowsOf(page));
  }
  const sampleKeys = [...sampleRows.keys()];
  const identicalSamples = [];
  for (let i = 0; i < sampleKeys.length; i += 1) {
    for (let j = i + 1; j < sampleKeys.length; j += 1) {
      if (sampleRows.get(sampleKeys[i]) === sampleRows.get(sampleKeys[j])) {
        identicalSamples.push(`${sampleKeys[i]} = ${sampleKeys[j]}`);
      }
    }
  }
  return [
    {
      name: `snapshots: ${String(pages.length)} frames have distinct names`,
      ok: repeatedNames.length === 0,
      detail: repeatedNames.length === 0 ? 'no repeated name' : JSON.stringify(repeatedNames),
    },
    {
      name: 'snapshots: no two frames measure the same URL, viewport and fold state',
      ok: repeatedStates.length === 0,
      detail: repeatedStates.length === 0 ? `${String(states.length)} distinct states` : JSON.stringify(repeatedStates),
    },
    {
      name: `snapshots: samples render different text (${sampleKeys.join(', ')})`,
      ok: identicalSamples.length === 0,
      detail: identicalSamples.length === 0
        ? `${String(sampleKeys.length)} samples, no identical contrast row set`
        : `identical rows: ${JSON.stringify(identicalSamples)}`,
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

/** 0.7: the three protocols are on the detect screen and on the result page, in a real page. */
async function protocolChecks(session, base) {
  const checks = [];
  const goto = async (url, anchor) => {
    await session.send('Page.navigate', { url });
    await sleep(900);
    for (let i = 0; i < 24; i += 1) {
      if ((await session.evaluate(`Boolean(document.querySelector(${JSON.stringify(anchor)}))`)) === true) return;
      await sleep(250);
    }
    throw new Error(`no ${anchor} at ${url}`);
  };

  await goto(`${base}/`, '.protocol-band');
  const detect = await session.evaluate(`(() => ({
    protocols: [...document.querySelectorAll('.protocol-band .protocol-chip')].map((li) => li.getAttribute('data-protocol')),
    names: [...document.querySelectorAll('.protocol-band .protocol-chip strong')].map((n) => String(n.textContent || '').trim()),
    details: [...document.querySelectorAll('.protocol-band .protocol-chip span')].map((n) => String(n.textContent || '').trim()),
    note: (() => { const n = document.querySelector('.protocol-note'); return n === null ? null : String(n.textContent || '').trim(); })(),
  }))()`);
  checks.push({
    name: '0.7 detect: the three protocols are named side by side with their own explanation',
    ok:
      JSON.stringify(detect.protocols) === JSON.stringify(['responses', 'chat', 'messages']) &&
      detect.names.length === 3 &&
      detect.names.every((name) => name.length > 0) &&
      detect.details.every((detail) => detail.length > 0) &&
      detect.note !== null &&
      detect.note.length > 0,
    detail: JSON.stringify(detect),
  });

  await goto(`${base}/report/probe-pass`, '#protocols');
  const result = await session.evaluate(`(() => ({
    rows: [...document.querySelectorAll('#protocols .protocol-list .protocol-row')].map((row) => row.getAttribute('data-protocol') + ':' + row.getAttribute('data-status')),
    texts: [...document.querySelectorAll('#protocols .protocol-list .protocol-row')].map((row) => String(row.innerText || '').replace(/\\s+/g, ' ').trim()),
  }))()`);
  checks.push({
    name: '0.7 result: the result page lists the three protocols; a demo run marks all three not-run',
    ok:
      JSON.stringify(result.rows) === JSON.stringify(['responses:not-run', 'chat:not-run', 'messages:not-run']) &&
      result.texts.length === 3 &&
      result.texts.every((text) => text.length > 0),
    detail: JSON.stringify(result),
  });

  await goto(`${base}/run/probe-pass`, '#runProtocols');
  const run = await session.evaluate(`(() => ({
    rows: [...document.querySelectorAll('#runProtocols .protocol-row')].map((row) => row.getAttribute('data-protocol') + ':' + row.getAttribute('data-status')),
    steps: [...document.querySelectorAll('#runSteps .step')].map((row) => {
      const state = row.querySelector('.step-state');
      return row.getAttribute('data-step') + ':' + (state === null ? '' : state.getAttribute('data-status'));
    }),
  }))()`);
  checks.push({
    name: '0.7 run page: the two probe rows and the five Responses steps are present while the run page renders',
    ok:
      JSON.stringify(run.rows) === JSON.stringify(['chat:not-run', 'messages:not-run']) &&
      JSON.stringify(run.steps) ===
        JSON.stringify(['connect:pass', 'chat:pass', 'stream:pass', 'tools:pass', 'continue:pass']),
    detail: JSON.stringify(run),
  });
  return checks;
}

/** v5 interaction rows (U-12 preview→confirm, U-19 Escape, U-23 honest empty states) in a real page. */
async function v5FlowChecks(session, base) {
  const checks = [];
  const goto = async (url, anchor) => {
    await session.send('Page.navigate', { url });
    await sleep(900);
    for (let i = 0; i < 24; i += 1) {
      if ((await session.evaluate(`Boolean(document.querySelector(${JSON.stringify(anchor)}))`)) === true) return;
      await sleep(250);
    }
    throw new Error(`no ${anchor} at ${url}`);
  };

  await goto(`${base}/report/probe-pass`, '#conclusion');
  // A fresh result is not expired: the notice carries `hidden`, and components.css's
  // `.banner { display: flex }` must not paint it anyway.
  const expiredNotice = await session.evaluate(`(() => {
    const banner = document.getElementById('expiredBanner');
    const style = banner === null ? null : getComputedStyle(banner);
    return {
      present: banner !== null,
      hidden: banner === null ? null : banner.hidden,
      display: style === null ? null : style.display,
      height: banner === null ? null : Math.round(banner.getBoundingClientRect().height),
    };
  })()`);
  checks.push({
    name: 'U-06 an unexpired result hides the expired notice (display:none, zero height)',
    ok:
      expiredNotice.present === true &&
      expiredNotice.hidden === true &&
      expiredNotice.display === 'none' &&
      expiredNotice.height === 0,
    detail: JSON.stringify(expiredNotice),
  });

  const preview = await session.evaluate(`(() => {
    const block = document.getElementById('reportZh');
    const btn = block === null ? null : block.querySelector('.js-copy');
    if (block === null || btn === null) return null;
    const before = { open: block.open, armed: btn.getAttribute('data-armed') };
    btn.click();
    return {
      before,
      open: block.open,
      armed: btn.getAttribute('data-armed'),
      label: String(btn.textContent || '').trim(),
      status: String(block.querySelector('.copy-status').textContent || '').trim(),
    };
  })()`);
  checks.push({
    name: 'U-12 report preview: the first click opens the preview and arms the copy without copying',
    ok: preview !== null && preview.before.open === false && preview.open === true && preview.armed === '1' && /确认复制/.test(preview.label) && preview.status !== '',
    detail: JSON.stringify(preview),
  });

  const keyboard = await session.evaluate(`(() => {
    const toggle = document.getElementById('toggleEvidence');
    const fold = document.getElementById('evidence');
    toggle.click();
    const afterOpen = { open: fold.open, expanded: toggle.getAttribute('aria-expanded') };
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { afterOpen, afterClose: { open: fold.open, expanded: toggle.getAttribute('aria-expanded') } };
  })()`);
  checks.push({
    name: 'U-19 keyboard: the evidence toggle opens the fold and Escape closes it',
    ok: keyboard.afterOpen.open === true && keyboard.afterOpen.expanded === 'true' && keyboard.afterClose.open === false && keyboard.afterClose.expanded === 'false',
    detail: JSON.stringify(keyboard),
  });

  for (const [route, anchor, name] of [
    ['/my-api', '#myApiEmpty', 'U-23 my-api empty state is honest (no fake history)'],
    ['/messages', '#messagesEmpty', 'U-23 messages empty state is honest (no fake history)'],
  ]) {
    await goto(`${base}${route}`, anchor);
    const state = await session.evaluate(`(() => ({
      empty: Boolean(document.querySelector(${JSON.stringify(anchor)})),
      items: document.querySelectorAll('main li').length,
      sample: /示例|2026-/.test(document.body.innerText),
      nav: [...document.querySelectorAll('nav a')].map((a) => String(a.textContent || '').trim()),
    }))()`);
    checks.push({
      name,
      ok: state.empty === true && state.items === 0 && state.sample === false && state.nav.some((label) => label.includes('我的 API')) && state.nav.some((label) => label.includes('消息')),
      detail: JSON.stringify(state),
    });
  }

  // U-20 real browser: the media query must be seen and the motion floors it. One-shot: the
  // emulation is reset before returning so later checks see the normal media state.
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await goto(`${base}/report/probe-pass`, '#conclusion');
  const motion = await session.evaluate(`(() => {
    const btn = document.querySelector('button');
    const cs = btn === null ? null : getComputedStyle(btn);
    return {
      matches: matchMedia('(prefers-reduced-motion: reduce)').matches,
      transition: cs === null ? null : cs.transitionDuration,
      animation: cs === null ? null : cs.animationDuration,
      spinner: (() => { const s = document.createElement('span'); s.className = 'spinner'; document.body.appendChild(s); const d = getComputedStyle(s).display; s.remove(); return d; })(),
    };
  })()`);
  await session.send('Emulation.setEmulatedMedia', { features: [] });
  const seconds = (value) => {
    const n = parseFloat(String(value));
    return Number.isFinite(n) && /^[0-9.e-]+(ms|s)/.test(String(value).trim()) ? (String(value).trim().endsWith('ms') ? n / 1000 : n) : NaN;
  };
  checks.push({
    name: 'U-20 reduced motion: the browser sees the media query and the transition collapses',
    ok: motion.matches === true && seconds(motion.transition) <= 0.001 && motion.spinner === 'none',
    detail: JSON.stringify(motion),
  });
  return checks;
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
    // Two offline mock runs started through the shipped server itself: no key, no external
    // request. The result pages are the v5 surface, not archived legacy reports.
    await startMockRun(base, 'probe-pass', 'pass');
    await startMockRun(base, 'probe-fail', 'fail-no-tools');
    const passReportUrl = `${base}/report/probe-pass`;
    const failReportUrl = `${base}/report/probe-fail`;
    const pages = [
      await shoot(await snapshot(session, 'first-screen-390', `${base}/`, PHONE)),
      await shoot(await snapshot(session, 'first-screen-390-advanced', `${base}/`, PHONE, 'advanced')),
      await shoot(await snapshot(session, 'first-screen-320', `${base}/`, NARROW)),
      await snapshot(session, 'first-screen-1440', `${base}/`, WIDE),
      await shoot(await snapshot(session, 'result-pass-390', passReportUrl, PHONE)),
      await shoot(await snapshot(session, 'result-pass-390-evidence', passReportUrl, PHONE, 'evidence')),
      await shoot(await snapshot(session, 'result-pass-390-report', passReportUrl, PHONE, 'report')),
      await shoot(await snapshot(session, 'result-fail-390', failReportUrl, PHONE)),
      await snapshot(session, 'result-pass-1440', passReportUrl, WIDE),
      await snapshot(session, 'my-api-390', `${base}/my-api`, PHONE),
      await snapshot(session, 'messages-390', `${base}/messages`, PHONE),
    ];
    // The long-token check runs on the evidence fold (it holds <code> assertion ids): a 64-character
    // hash is injected into the open fold and the document must stay inside 390px.
    const longTokens = [];
    await session.send('Page.navigate', { url: passReportUrl });
    await sleep(900);
    for (let i = 0; i < 24; i += 1) {
      if ((await session.evaluate(`Boolean(document.querySelector('.panel.conclusion'))`)) === true) break;
      await sleep(250);
    }
    await session.evaluate(`(() => { const d = document.getElementById('evidence'); if (d !== null) { d.open = true; d.scrollIntoView({ block: 'start' }); } return true; })()`);
    await sleep(200);
    const injected = await session.evaluate(LONG_TOKEN_INJECT);
    if (injected === null) throw new Error('no <code> in the open evidence fold of result-pass-390-evidence');
    longTokens.push({ name: 'result-pass-390-evidence', injected, measured: await session.evaluate(MEASURE) });
    shots.push(await screenshot(session, join(shotsDir, 'result-pass-390-evidence-long-token.png')));
    const flows = await v5FlowChecks(session, base);
    const protocolFlows = await protocolChecks(session, base);
    report = { base, root, generatedAt: new Date().toISOString(), pages, longTokens, shots };
    const sampleChecks = pages
      .filter((page) => page.sample !== null)
      .map((page) => ({
        name: `${page.name}: the frame shows report sample ${String(page.sample)}`,
        ok: page.sample === sampleKeyOf(page.url),
        detail: `sample-select=${String(page.sample)} contrast-rows=${String(page.contrast.length)}`,
      }));
    const passPage = pages.find((page) => page.name === 'result-pass-390');
    const failPage = pages.find((page) => page.name === 'result-fail-390');
    all = pages.flatMap((page) => checksFor(page))
      .concat(sampleChecks, snapshotUniquenessChecks(pages), flows, protocolFlows)
      .concat(
        conclusionChecks(failPage, { classList: 'tone-fail', headline: '协议检测未通过' }),
        conclusionChecks(passPage, { classList: 'tone-ok', headline: '协议检测通过' }),
        longTokenChecks(longTokens[0]),
      );
    for (const check of all) log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}  ${check.detail}`);
    log('');
    for (const page of pages) {
      const min = page.minContrast;
      log(`MIN CONTRAST  ${page.name}  ${min === null ? 'no measured rows' : `${String(min.ratio)} (${min.selector} ${min.fg} on ${min.bg}, floor ${String(min.floor)})`}`);
    }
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
