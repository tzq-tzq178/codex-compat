/**
 * Frozen timing matrix for the 0.3 U-11 model lookup on the detect page.
 *
 * The `#fetchModels` lookup used to leave its button permanently `disabled`
 * when the address or key changed while a lookup was in flight: `clearList()`
 * bumped the generation, the late answer saw `thisGen !== generation` and
 * returned before the final `.then`, so the button never came back and the
 * only way out was a page refresh.
 *
 * These tests do not depend on a DOM library. They render the real detect
 * page, take its inline script from the HTML, and run it against the smallest
 * fake DOM that script touches, with `fetch` returning promises the test
 * resolves by hand. Every row below is frozen: a row that fails is a
 * regression, not a flaky timing guess.
 *
 *   T1  one lookup: click disables the button, success fills the list and
 *       re-enables it
 *   T2  address edited while in flight: the button is usable at once, and the
 *       late success neither fills the list nor writes a stale message
 *   T3  key edited while in flight: same as T2 for the key field
 *   T4  input edited, late failure: no stale error message, button usable
 *   T5  second lookup started after an edit: the late answer for the first
 *       neither re-enables the button nor fills the list; the second fills it
 *   T6  second lookup finished first, then the older success arrives: the list
 *       is not overwritten and the button stays usable
 *   T7  second lookup finished first, then the older failure arrives: the
 *       message is not overwritten and the button stays usable
 *   T8  empty address: no request, the "fill the address first" message
 *   T9  click while in flight: still exactly one request
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderV5DetectPage, type V5DetectOptions } from '../src/gui/v5/render.js';
import { V5_STRINGS } from '../src/gui/v5/strings.js';

const CSS = readFileSync('src/gui/shared/v5.css', 'utf8');
const NEED_URL = V5_STRINGS['detect.model.lookupNeedUrl'] ?? '';
const FETCHING = '正在读取模型列表…';

function lookupOk(count: number): string {
  return (V5_STRINGS['detect.model.lookupOk'] ?? '').replace('{n}', String(count));
}

function detectOptions(): V5DetectOptions {
  return {
    css: CSS,
    runId: 'probe',
    runAction: '/run',
    modelsAction: '/api/models',
    values: {
      mode: '',
      baseUrl: '',
      apiKeyEnv: '',
      model: '',
      modelManual: '',
      mockScenario: 'pass',
      maxRequests: '8',
      timeoutMs: '20000',
      idleTimeoutMs: '20000',
      maxResponseBytes: '',
      minLevel: 'NOT-READY',
      scenarios: [],
      consent: false,
    },
    choices: [
      { id: 'real', label: V5_STRINGS['detect.mode.real'] ?? '', selected: false },
      { id: 'mock', label: V5_STRINGS['detect.mode.mock'] ?? '', selected: false },
    ],
    modelOptions: [],
    modelLookupState: 'not-run',
    modelLookupCount: 0,
    modelLookupReason: '',
    errors: {},
    blockers: [],
    ready: false,
    inFlight: false,
  };
}

interface FakeTextNode {
  textContent: string;
}

interface FakeEvent {
  preventDefault(): void;
  target?: unknown;
}

type FakeListener = (event: FakeEvent) => void;

interface FakeRadio {
  value: string;
  checked: boolean;
  getAttribute(name: string): string | null;
}

class FakeElement {
  value = '';
  textContent = '';
  hidden = false;
  disabled = false;
  checked = false;
  className = '';
  href = '';
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly children: Array<FakeElement | FakeTextNode> = [];
  readonly listeners = new Map<string, FakeListener[]>();
  private inner = '';

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get innerHTML(): string {
    return this.inner;
  }

  set innerHTML(value: string) {
    this.inner = value;
    if (value === '') this.children.length = 0;
  }

  get options(): FakeElement[] {
    return this.children.filter((child): child is FakeElement => child instanceof FakeElement && child.tagName === 'option');
  }

  appendChild(child: FakeElement | FakeTextNode): void {
    this.children.push(child);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, listener: FakeListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: Partial<FakeEvent> = {}): void {
    const full: FakeEvent = { preventDefault: () => undefined, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(full);
  }

  querySelector(_selector: string): FakeElement | FakeRadio | null {
    return null;
  }

  focus(): void {
    // The script only moves focus; nothing to observe here.
  }
}

interface PendingFetch {
  url: string;
  body: string;
  resolve(payload: unknown): void;
  reject(error: Error): void;
}

interface OpenedPage {
  base: FakeElement;
  key: FakeElement;
  select: FakeElement;
  live: FakeElement;
  tools: FakeElement;
  fetchBtn: FakeElement;
  calls: PendingFetch[];
  session: Map<string, string>;
}

function openPage(): OpenedPage {
  const ids = [
    'firstFlow',
    'baseUrl',
    'apiKey',
    'model',
    'modelManual',
    'startButton',
    'formStatus',
    'modeBanner',
    'consentRow',
    'confirm',
    'modelLookupLive',
    'modelTools',
    'modelSearch',
    'fetchModels',
    'demoLink',
    'staleNotice',
  ];
  const elements = new Map<string, FakeElement>();
  for (const id of ids) elements.set(id, new FakeElement(id));
  const element = (id: string): FakeElement => {
    const found = elements.get(id);
    if (found === undefined) throw new Error(`test DOM is missing #${id}`);
    return found;
  };

  const form = element('firstFlow');
  const base = element('baseUrl');
  const key = element('apiKey');
  const select = element('model');
  const live = element('modelLookupLive');
  const tools = element('modelTools');
  const fetchBtn = element('fetchModels');

  const radios: FakeRadio[] = [
    { value: 'real', checked: true, getAttribute: (name) => (name === 'name' ? 'mode' : null) },
    { value: 'mock', checked: false, getAttribute: (name) => (name === 'name' ? 'mode' : null) },
  ];
  form.querySelector = (selector: string): FakeRadio | null => {
    if (selector === 'input[name="mode"]:checked') return radios.find((radio) => radio.checked) ?? null;
    if (selector === 'input[name="mode"][value="mock"]') return radios.find((radio) => radio.value === 'mock') ?? null;
    return null;
  };

  base.value = 'https://gw.example/v1';
  key.value = 'sk-test';
  element('confirm').checked = true;

  const calls: PendingFetch[] = [];
  const fetchStub = (url: string, init?: { body?: unknown }): Promise<{ json: () => Promise<unknown> }> =>
    new Promise((resolve, reject) => {
      calls.push({
        url,
        body: String(init?.body ?? ''),
        resolve: (payload) => resolve({ json: async () => payload }),
        reject: (error) => reject(error),
      });
    });

  const session = new Map<string, string>();
  const window = {
    sessionStorage: {
      getItem: (name: string): string | null => session.get(name) ?? null,
      setItem: (name: string, value: string): void => {
        session.set(name, value);
      },
      removeItem: (name: string): void => {
        session.delete(name);
      },
    },
  };
  const document = {
    getElementById: (id: string): FakeElement | null => elements.get(id) ?? null,
    createElement: (tag: string): FakeElement => new FakeElement(tag),
    createTextNode: (text: string): FakeTextNode => ({ textContent: text }),
  };

  const html = renderV5DetectPage(detectOptions());
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (match === null) throw new Error('detect page has no inline script');
  const run = new Function('window', 'document', 'fetch', match[1] ?? '') as (
    w: unknown,
    d: unknown,
    f: unknown,
  ) => void;
  run(window, document, fetchStub);

  return { base, key, select, live, tools, fetchBtn, calls, session };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

function optionValues(page: OpenedPage): string[] {
  return page.select.options.map((option) => option.value);
}

describe('model lookup timing matrix (U-11)', () => {
  it('T1 one lookup disables the button, fills the list on success and re-enables it', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');

    expect(page.calls).toHaveLength(1);
    expect(page.fetchBtn.disabled).toBe(true);
    expect(page.live.textContent).toBe(FETCHING);
    const body = new URLSearchParams(page.calls[0]?.body ?? '');
    expect(body.get('baseUrl')).toBe('https://gw.example/v1');
    expect(body.get('apiKey')).toBe('sk-test');

    page.calls[0]?.resolve({ state: 'ok', models: ['m-a', 'm-b'] });
    await settle();

    expect(optionValues(page)).toEqual(['m-a', 'm-b']);
    expect(page.tools.hidden).toBe(false);
    expect(page.live.textContent).toBe(lookupOk(2));
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T2 address edited in flight: button comes back at once, late success is dropped', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');
    expect(page.fetchBtn.disabled).toBe(true);

    page.base.value = 'https://other.example/v1';
    page.base.dispatch('input');
    expect(optionValues(page)).toEqual([]);
    expect(page.live.textContent).toBe('');
    expect(page.fetchBtn.disabled).toBe(false);

    page.calls[0]?.resolve({ state: 'ok', models: ['m-stale'] });
    await settle();

    expect(optionValues(page)).toEqual([]);
    expect(page.live.textContent).toBe('');
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T3 key edited in flight: button comes back at once, late success is dropped', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');
    expect(page.fetchBtn.disabled).toBe(true);

    page.key.value = 'sk-other';
    page.key.dispatch('input');
    expect(page.fetchBtn.disabled).toBe(false);

    page.calls[0]?.resolve({ state: 'ok', models: ['m-stale'] });
    await settle();

    expect(optionValues(page)).toEqual([]);
    expect(page.live.textContent).toBe('');
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T4 input edited then the old lookup fails: no stale error, button usable', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');

    page.key.value = 'sk-other';
    page.key.dispatch('input');
    page.calls[0]?.reject(new Error('network down'));
    await settle();

    expect(page.live.textContent).toBe('');
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T5 second lookup after an edit: the late first answer cannot touch it', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');
    expect(page.calls).toHaveLength(1);

    page.base.value = 'https://two.example/v1';
    page.base.dispatch('input');
    expect(page.fetchBtn.disabled).toBe(false);
    page.key.value = 'sk-two';
    page.key.dispatch('input');
    page.fetchBtn.dispatch('click');
    expect(page.calls).toHaveLength(2);
    expect(page.fetchBtn.disabled).toBe(true);

    page.calls[0]?.resolve({ state: 'ok', models: ['m-old'] });
    await settle();
    expect(optionValues(page)).toEqual([]);
    expect(page.live.textContent).toBe(FETCHING);
    expect(page.fetchBtn.disabled).toBe(true);

    page.calls[1]?.resolve({ state: 'ok', models: ['m-new-a', 'm-new-b'] });
    await settle();
    expect(optionValues(page)).toEqual(['m-new-a', 'm-new-b']);
    expect(page.live.textContent).toBe(lookupOk(2));
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T6 an older success arriving after a newer one cannot overwrite the list', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');
    page.base.value = 'https://two.example/v1';
    page.base.dispatch('input');
    page.key.value = 'sk-two';
    page.key.dispatch('input');
    page.fetchBtn.dispatch('click');

    page.calls[1]?.resolve({ state: 'ok', models: ['m-second'] });
    await settle();
    expect(optionValues(page)).toEqual(['m-second']);
    expect(page.fetchBtn.disabled).toBe(false);

    page.calls[0]?.resolve({ state: 'ok', models: ['m-first'] });
    await settle();
    expect(optionValues(page)).toEqual(['m-second']);
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T7 an older failure arriving after a newer success changes nothing', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');
    page.base.value = 'https://two.example/v1';
    page.base.dispatch('input');
    page.key.value = 'sk-two';
    page.key.dispatch('input');
    page.fetchBtn.dispatch('click');

    page.calls[1]?.resolve({ state: 'ok', models: ['m-second'] });
    await settle();
    expect(page.live.textContent).toBe(lookupOk(1));

    page.calls[0]?.reject(new Error('late failure'));
    await settle();
    expect(optionValues(page)).toEqual(['m-second']);
    expect(page.live.textContent).toBe(lookupOk(1));
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T8 empty address sends nothing and asks for the address first', () => {
    const page = openPage();
    page.base.value = '   ';
    page.base.dispatch('input');
    page.fetchBtn.dispatch('click');

    expect(page.calls).toHaveLength(0);
    expect(page.live.textContent).toBe(NEED_URL);
    expect(page.fetchBtn.disabled).toBe(false);
  });

  it('T9 a click while in flight still sends exactly one request', async () => {
    const page = openPage();
    page.fetchBtn.dispatch('click');
    expect(page.fetchBtn.disabled).toBe(true);

    page.fetchBtn.dispatch('click');
    page.fetchBtn.dispatch('click');
    expect(page.calls).toHaveLength(1);

    page.calls[0]?.resolve({ state: 'ok', models: ['m-a'] });
    await settle();
    expect(optionValues(page)).toEqual(['m-a']);
    expect(page.fetchBtn.disabled).toBe(false);
  });
});
