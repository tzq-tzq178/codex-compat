/**
 * The phone-screen wrap rule is one CSS declaration away from silently disappearing.
 *
 * R12 (third visual-gate round): a monospace token — an absolute path, a 64-character SHA-256 — is
 * a single unbreakable word, and with no wrap rule it widens the whole document on a 390px screen
 * (measured on 651d512: `scrollWidth=481` against `innerWidth=390` with the advanced fold open).
 * The real-browser reading lives in `scripts/gui-acceptance-probe.mjs`, which needs an installed
 * browser; these pins are what CI can always enforce — that the stylesheet keeps wrapping long
 * tokens, and that the probe keeps the check which measures an injected token.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const components = readFileSync(new URL('../src/gui/shared/components.css', import.meta.url), 'utf8');
const probe = readFileSync(new URL('../scripts/gui-acceptance-probe.mjs', import.meta.url), 'utf8');

/** Flat rule scan: the file nests nothing except `@media`, whose inner rules this still reaches. */
function rules(css: string): { selector: string; body: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: (match[1] ?? '').replace(/\s+/g, ' ').trim(),
    body: match[2] ?? '',
  }));
}

describe('gui stylesheets: long monospace tokens wrap instead of widening the page', () => {
  it('wraps <code> inside pages and panels', () => {
    const wrapping = rules(components).filter(
      (rule) => /\bcode\b/.test(rule.selector) && /overflow-wrap:\s*anywhere/.test(rule.body),
    );
    expect(wrapping.length, 'no overflow-wrap rule covers <code>').toBeGreaterThan(0);
    expect(
      wrapping.map((rule) => rule.selector).join(' | '),
      'the wrap must cover the server-rendered pages (.page) and panels (.panel)',
    ).toMatch(/\.page/);
  });

  it('keeps the real-browser check that measures an injected 64-character token', () => {
    expect(probe).toMatch(/const LONG_TOKEN = '[0-9a-f]{64}';/);
    expect(probe).toMatch(/function longTokenChecks/);
    expect(probe).toMatch(/measured\.docScrollWidth <= measured\.innerWidth/);
  });
});
