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

async function snapshot(session, name, url, viewport, expandFold) {
  await session.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
  await session.send('Page.navigate', { url });
  await sleep(900);
  if (sampleKeyOf(url) !== null) {
    try {
      await waitForSample(session, url);
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (url.includes('#')) {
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
    sample: sampleKeyOf(url),
    fold: expandFold === true,
    measured: await session.evaluate(MEASURE),
    scanned: await session.evaluate(SCAN),
    contrast: await session.evaluate(CONTRAST),
  };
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
  const states = pages.map((page) => `${page.url} | ${String(page.viewport.width)}x${String(page.viewport.height)} | ${page.fold === true ? 'fold open' : 'fold closed'}`);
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
      // R16 fix: the sample is asked for through `?sample=` (a new document), never `#<key>` —
      // a fragment-only navigation is same-document, and the page reads the fragment once at load.
      await snapshot(session, 'result-protocol-390', `${base}/d03?sample=example-fail-no-tools`, PHONE, false),
      await shoot(await snapshot(session, 'result-protocol-390-fold', `${base}/d03?sample=example-fail-no-tools`, PHONE, true)),
      // R16: the fourth conclusion class and the neutral pages have their own palettes, so they are
      // measured too — a usable result page carries the pass tones, the workspace page the counters.
      await snapshot(session, 'result-usable-390', `${base}/d03?sample=example-pass`, PHONE, false),
      await snapshot(session, 'workspace-empty-390', `${base}/runs`, PHONE, false),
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
      await waitForSample(session, page.url);
      const injected = await session.evaluate(LONG_TOKEN_INJECT);
      if (injected === null) throw new Error(`no <code> in the open fold of ${page.name}`);
      const loaded = await session.evaluate('location.href');
      if (loaded !== page.url) throw new Error(`${page.name}: injected into ${String(loaded)}, not ${page.url}`);
      longTokens.push({ name: page.name, injected, measured: await session.evaluate(MEASURE) });
      shots.push(await screenshot(session, join(shotsDir, `${page.name}-long-token.png`)));
      await snapshot(session, page.name, page.url, page.viewport, true);
    }
    report = { base, root, generatedAt: new Date().toISOString(), pages, longTokens, shots };
    const sampleChecks = pages
      .filter((page) => page.sample !== null)
      .map((page) => ({
        name: `${page.name}: the frame shows report sample ${String(page.sample)}`,
        ok: page.sample === sampleKeyOf(page.url),
        detail: `sample-select=${String(page.sample)} contrast-rows=${String(page.contrast.length)}`,
      }));
    all = pages.flatMap((page) => checksFor(page))
      .concat(sampleChecks, snapshotUniquenessChecks(pages))
      .concat(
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
