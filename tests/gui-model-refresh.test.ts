/**
 * P0-2, third path: the model the operator typed or picked has to survive the round trips the page
 * makes on its own.
 *
 * Two of them happen without anyone asking:
 *  1. a precheck (or any other form submission) re-renders the whole page, and
 *  2. the model list arrives a second after the address and key were typed.
 *
 * The first one is server-side and is asserted here against the page a real server returns. The
 * second one only exists in the browser, so the script itself is asserted to keep the rules it
 * needs, and the browser run (`cc-probe/p0-2-model-refresh.mjs`) is the behavioural evidence.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminForm } from './support/gui-admin.js';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const HISTORY = mkdtempSync(join(tmpdir(), 'gui-model-refresh-'));

let gui: ChildProcess;
let base = '';

/** A four-field first-flow submission, the way the rendered page posts it. */
function firstFlowBody(extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    runId: 'refresh01',
    mode: 'mock',
    mockScenario: 'pass',
    consentField: '1',
    ...extra,
  }).toString();
}

async function post(path: string, body: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: await adminForm(base, Object.fromEntries(new URLSearchParams(body))),
    redirect: 'manual',
  });
}

beforeAll(async () => {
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
  rmSync(HISTORY, { recursive: true, force: true });
});

describe('the model choice survives a page round trip', { timeout: 60_000 }, () => {
  it('hands a manually typed model back to the re-rendered page', async () => {
    const response = await post('/', firstFlowBody({ model: 'gpt-5-codex', modelManual: 'a-model-the-list-never-heard-of' }));
    expect(response.status).toBe(200);
    const html = await response.text();
    const manual = /<input[^>]*id="modelManual"[^>]*>/.exec(html)?.[0] ?? '';
    expect(manual).toContain('name="modelManual"');
    // This is the regression: the box used to be rendered with an empty value, so the precheck the
    // operator asked for threw their own model away and the run fell back to the default.
    expect(manual).toContain('value="a-model-the-list-never-heard-of"');
  });

  it('keeps a chosen model that the fetched list does not contain on offer', async () => {
    const response = await post('/', firstFlowBody({ model: 'off-list-model', modelManual: '' }));
    const html = await response.text();
    expect(html).toContain('<option value="off-list-model" selected>');
  });

  it('prefills the same two boxes from the address bar, which is the same parse path', async () => {
    const response = await fetch(`${base}/?runId=refresh02&mode=mock&mockScenario=pass&model=off-list-model&modelManual=typed-here`);
    const html = await response.text();
    expect(html).toContain('name="modelManual" value="typed-here"');
    // v5 (0.3): the manual field is its own box and the browser script gives it priority over the
    // select when building the submitted model; the select itself still echoes the model parameter.
    expect(html).toContain('<option value="off-list-model" selected>');
    expect(html).toContain("if (manual && manual.value.trim() !== '') return manual.value.trim();");
  });

  it('keeps the browser-side rules that a later answer must not overwrite a choice', () => {
    const script = readFileSync(join(REPO, 'src', 'gui', 'd01', 'render.ts'), 'utf8');
    // The list is rebuilt only for values that are still on offer, and the operator's current
    // choice is kept even when the new list has never heard of it.
    expect(script).toContain('if (keep !== \'\' && list.indexOf(keep) === -1) list.unshift(keep);');
    // A late answer is dropped rather than applied when the form has moved on.
    expect(script).toContain('if (asked !== thisAsk) return;');
    // And a single offered model is only auto-picked while nobody has chosen anything.
    expect(script).toContain('else if (list.length === 1 && !chosen &&');
  });
});
