/**
 * §3: what the result page hands over, and what it refuses to.
 *
 * The renderer is a pure function of the view model plus the snippet its caller built, so these
 * cases pin the three-way decision (demo / not usable / usable) without a live run. The last
 * case is the one that matters most: a page that was handed a snippet for a run that did not
 * reach 「能用」 must still not show it.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildD03ViewFromReport } from '../src/gui/d03-view.js';
import { renderD03Page } from '../src/gui/d03/render.js';
import { buildCodexConfig, type CodexConfigSnippet } from '../src/codex-config/index.js';

function reportOf(sample: 'pass' | 'fail-no-tools'): Record<string, unknown> {
  const path = fileURLToPath(new URL(`../examples/verdicts/${sample}/report.json`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** The bundled samples are mock runs; a real run is the same report with a live source. */
function liveReport(sample: 'pass' | 'fail-no-tools'): Record<string, unknown> {
  const report = reportOf(sample);
  const verdict = report.verdict as Record<string, unknown>;
  return { ...report, mode: 'real', verdict: { ...verdict, source: 'live' } };
}

const SNIPPET: CodexConfigSnippet = buildCodexConfig({
  baseUrl: 'https://gateway.example.com/v1',
  model: 'gpt-5-codex',
  keyEnv: 'MY_GATEWAY_KEY',
  verdictLevel: 'RESPONSES-COMPATIBLE',
}) as CodexConfigSnippet;

describe('§3 the result page and the Codex configuration', () => {
  it('shows the snippet, its placement, and the assumption for a run that reached 「能用」', () => {
    const view = buildD03ViewFromReport(liveReport('pass'));
    expect(view.conclusion.kind).toBe('usable');
    const page = renderD03Page(view, { codexConfig: SNIPPET });

    expect(page).toContain('Codex 配置');
    expect(page).toContain('[model_providers.codex-compat]');
    // The snippet is escaped on the way into the page, so the quotes arrive as entities.
    expect(page).toContain('base_url = &quot;https://gateway.example.com/v1&quot;');
    expect(page).toContain('env_key = &quot;MY_GATEWAY_KEY&quot;');
    expect(page).toContain('复制配置');
    expect(page).toContain('%USERPROFILE%\\.codex\\config.toml');
    expect(page).toContain('假设：');
  });

  it('explains the missing snippet instead of inventing one when the address cannot be used', () => {
    const view = buildD03ViewFromReport(liveReport('pass'));
    const page = renderD03Page(view, { codexConfig: null });
    expect(page).toContain('地址无法解析成 base_url');
    expect(page).not.toContain('[model_providers.');
  });

  it('refuses the snippet for a run that did not reach 「能用」 even when one is passed in', () => {
    const view = buildD03ViewFromReport(liveReport('fail-no-tools'));
    expect(view.conclusion.kind).not.toBe('usable');
    const page = renderD03Page(view, { codexConfig: SNIPPET });

    expect(page).toContain('没有配置可以交给 Codex');
    expect(page).toContain('换站推荐：本版不提供');
    expect(page).not.toContain('[model_providers.');
  });

  it('hands nothing over for an offline demo, whatever the caller passes', () => {
    const view = buildD03ViewFromReport(reportOf('pass'));
    expect(view.mock).toBe(true);
    const page = renderD03Page(view, { codexConfig: SNIPPET });

    expect(page).toContain('这次是离线演示（DEMO）');
    expect(page).not.toContain('[model_providers.');
  });
});
