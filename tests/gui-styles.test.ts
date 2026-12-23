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
const tokens = readFileSync(new URL('../src/gui/shared/tokens.css', import.meta.url), 'utf8');
const probe = readFileSync(new URL('../scripts/gui-acceptance-probe.mjs', import.meta.url), 'utf8');
/** Every sheet in the GUI, so a colour rule cannot hide in one this test never opened. */
const sheets = ['components', 'd04', 'forms', 'r01', 'r02r03', 'r04', 'r06', 'tokens'].map((name) => ({
  name,
  css: readFileSync(new URL(`../src/gui/shared/${name}.css`, import.meta.url), 'utf8'),
}));

/** `--color-x: #rrggbb;` → `[r, g, b]`; every value this test needs is a six-digit hex. */
function hexTokens(css: string): Record<string, [number, number, number] | undefined> {
  const out: Record<string, [number, number, number] | undefined> = {};
  /* The whole token name is captured, dashes included: the pairs below name tokens exactly as
     tokens.css spells them, so `color-x` (no dashes) would read as "missing". */
  for (const match of css.matchAll(/(--[a-z0-9-]+):\s*#([0-9a-f]{6})\s*;/g)) {
    const value = match[2] ?? '';
    out[match[1] ?? ''] = [0, 2, 4].map((at) => Number.parseInt(value.slice(at, at + 2), 16)) as [number, number, number];
  }
  return out;
}

function luminance(rgb: [number, number, number]): number {
  const channel = (value: number): number => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function ratio(one: [number, number, number], other: [number, number, number]): number {
  const a = luminance(one);
  const b = luminance(other);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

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

/**
 * R16 (fourth visual-gate round): the README and the CHANGELOG claimed "link and accent contrast
 * at least 4.5:1", and on 651d512 the claim was false — `--color-accent` served as a text colour in
 * two places (4.02:1 on white, 3.59:1 on its own soft fill), `--color-text-faint` measured 3.62:1
 * wherever it was used as text, `--color-pass` measured 4.05:1 on its own fill, and `--color-text-
 * muted` 4.46:1 on the failure card's tint. Those numbers are the reason this file now computes
 * ratios from the stylesheet itself: the next "prettier" grey fails here instead of shipping.
 */
describe('gui stylesheets: the contrast floors hold for the colours the pages actually use', () => {
  const palette = hexTokens(tokens);

  /** Every foreground/background pair a rule in the sheets puts together. */
  const pairs: [string, string][] = [
    ['--color-accent-strong', '--color-surface'], // links and the active ladder rung's word
    ['--color-accent-strong', '--color-accent-soft'],
    ['--color-text', '--color-surface'],
    ['--color-text-muted', '--color-surface'],
    ['--color-text-muted', '--color-surface-alt'],
    ['--color-text-muted', '--color-fail-soft'], // the failure card's secondary lines
    ['--color-text-muted', '--color-skip-soft'], // the disabled button's label
    ['--color-pass', '--color-pass-soft'],
    ['--color-warn', '--color-warn-soft'],
    ['--color-fail', '--color-fail-soft'],
    ['--color-skip', '--color-skip-soft'],
    ['--color-not-tested', '--color-not-tested-soft'],
    /* The nesting the browser probe measured: on an unusable report the "not measured" fold sits
       inside the failure card's tint, so those two word colours have to clear the floor there too. */
    ['--color-not-tested', '--color-fail-soft'],
    ['--color-skip', '--color-fail-soft'],
  ];

  it('measures every text pair at 4.5:1 or better', () => {
    const measured: string[] = [];
    for (const [foreground, background] of pairs) {
      const fg = palette[foreground];
      const bg = palette[background];
      expect(fg, `${foreground} is missing from tokens.css`).toBeDefined();
      expect(bg, `${background} is missing from tokens.css`).toBeDefined();
      if (fg === undefined || bg === undefined) continue;
      const value = ratio(fg, bg);
      measured.push(`${foreground} on ${background} = ${value.toFixed(2)}:1`);
      expect(value, `${foreground} on ${background} measures ${value.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
    expect(measured).toHaveLength(pairs.length);
  });

  it('keeps accent, accent-soft and faint out of text colour declarations', () => {
    /* `--color-accent` is for fills, borders and the focus ring; `--color-text-faint` is for
       non-text decoration. Neither may be a `color:` value again — that is the R16 regression. */
    const offenders: string[] = [];
    for (const sheet of sheets) {
      for (const rule of rules(sheet.css)) {
        if (/(?:^|;)\s*color:\s*var\(--color-(accent|accent-soft|text-faint)\)/.test(rule.body)) {
          offenders.push(`${sheet.name}.css: ${rule.selector} { ${rule.body.trim()} }`);
        }
      }
    }
    expect(offenders, offenders.join(' | ')).toHaveLength(0);
  });

  it('keeps a definition for every token the contrast pairs name', () => {
    const names = [...pairs.flat()].filter((name) => palette[name] === undefined);
    expect(names, `undefined tokens: ${names.join(', ')}`).toHaveLength(0);
  });
});

describe('gui stylesheets: a hidden banner stays hidden', () => {
  const v5 = readFileSync(new URL('../src/gui/shared/v5.css', import.meta.url), 'utf8');

  // components.css sets `.banner { display: flex }`, which beats the UA `[hidden]` rule, so the
  // expired notice showed on a fresh result page until v5.css overrode it.
  it('overrides the legacy .banner display:flex for [hidden] banners', () => {
    const hides = rules(v5).filter((rule) => rule.selector.includes('.banner[hidden]') && /display:\s*none/.test(rule.body));
    expect(hides).toHaveLength(1);
  });

  it('keeps the real-browser probe that measures the unexpired notice', () => {
    expect(probe).toContain('an unexpired result hides the expired notice');
  });
});
