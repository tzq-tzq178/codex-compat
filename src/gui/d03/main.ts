/**
 * D03 page wiring — read the embedded samples, build the view, hand it to the renderer.
 *
 * WHY the samples are embedded instead of fetched: the page must open from
 * `file://` on a review machine with no server and no network, and it must not read
 * anything outside the file it was opened from. The build script inlines the fixed
 * sample bytes and their SHA-256s, so what the reviewer sees is exactly the archived
 * bytes.
 *
 * WHY the DOM is declared locally: this project compiles with the pure-Node type
 * environment (no `lib: dom`), so the handful of browser APIs the page touches are
 * declared here instead of widening the whole repository's type environment for one
 * page. Anything beyond this shim would be a sign that page logic belongs in the
 * renderer (which stays a pure string builder).
 *
 * `render.ts` does the HTML; this file only picks a sample and re-renders on change.
 */

import { buildD03View } from '../d03-view.js';
import { renderD03Page } from './render.js';
import { esc } from '../shared/view-helpers.js';

interface DomNode {
  textContent: string | null;
  innerHTML: string;
  className: string;
  value: string;
  insertAdjacentElement(position: 'afterend', element: DomNode): unknown;
  addEventListener(type: 'change', listener: () => void): void;
}

interface DomDocument {
  title: string;
  getElementById(id: string): DomNode | null;
  querySelector(selector: string): DomNode | null;
  createElement(tag: string): DomNode;
}

declare const document: DomDocument;

/**
 * `location.hash` picks the sample so a reviewer (or a headless screenshot run) can
 * deep-link one report: `index.html#real-callbox`. Unknown or missing hashes fall back
 * to the build's initial sample.
 */
declare const location: { hash: string; search: string };

interface SampleEntry {
  label: string;
  note: string;
  path: string;
  origin: string;
  sha256: string;
  raw: string;
}

interface SampleBundle {
  initial: string;
  samples: Record<string, SampleEntry>;
  manifest: { generatedAt: string; samples: Record<string, { path: string; sha256: string }> };
}

function readBundle(): SampleBundle {
  const holder = document.getElementById('d03-samples');
  const text = holder === null ? '{}' : (holder.textContent ?? '{}');
  return JSON.parse(text) as SampleBundle;
}

function renderSample(bundle: SampleBundle, key: string): void {
  const entry = bundle.samples[key];
  const body = document.getElementById('d03-body');
  if (body === null) return;
  if (entry === undefined) {
    body.textContent = `样本 ${key} 不在构建清单里。`;
    return;
  }
  const view = buildD03View(entry.raw);
  body.innerHTML = renderD03Page(view, { samples: bundle.manifest.samples, active: key });

  const select = document.getElementById('sample-select');
  if (select !== null) {
    select.innerHTML = Object.entries(bundle.samples)
      .map(([id, sample]) => `<option value="${esc(id)}"${id === key ? ' selected' : ''}>${esc(sample.label)}</option>`)
      .join('');
    select.addEventListener('change', () => renderSample(bundle, select.value));
  }

  const note = document.createElement('p');
  note.className = 'note';
  note.textContent = entry.note;
  const header = document.querySelector('.header');
  if (header !== null) header.insertAdjacentElement('afterend', note);

  // The tab title is user-facing chrome: the internal page code belongs in the technical
  // fold, so the title names the sample and the verdict instead of the page's file name.
  document.title = `${entry.label} · ${view.verdict.levelLabel}`;
}

const bundle = readBundle();

/**
 * Which sample to show: `?sample=<key>` first, then `#<key>`, then the build's
 * initial sample. The query form is what the screenshot script uses — a fragment
 * survives a normal browser navigation, a query survives a headless `--screenshot`
 * invocation, and reviewers use whichever their tool keeps.
 */
function requestedSample(): string {
  const query = location.search.replace(/^\?/, '');
  for (const pair of query.split('&')) {
    const [key, value] = pair.split('=');
    if (key === 'sample' && value !== undefined && value !== '') {
      const decoded = decodeURIComponent(value);
      if (bundle.samples[decoded] !== undefined) return decoded;
    }
  }
  const fromHash = location.hash.replace(/^#/, '');
  if (fromHash !== '' && bundle.samples[fromHash] !== undefined) return fromHash;
  return bundle.initial;
}

renderSample(bundle, requestedSample());
