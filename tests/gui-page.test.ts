/**
 * The built page is committed, so it can drift from the sources that produced it. This file
 * pins the three properties the build promises: every embedded sample still matches its
 * recorded sha256, the page carries a rendered body without JavaScript and without reaching
 * for the network, and neither the page nor the manifest leaks an absolute path from the
 * machine that built it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

interface ManifestEntry {
  key: string;
  label: string;
  file: string;
  origin: string;
  sha256: string;
  bytes: number;
}

const manifest = JSON.parse(read('gui/d03/manifest.json')) as { samples: ManifestEntry[] };
const page = read('gui/d03/index.html');
const bundle = read('gui/d03/d03.js');

describe('the built D03 page agrees with the sources that produced it', () => {
  it('records seven samples whose archived bytes still match their sha256', () => {
    expect(manifest.samples).toHaveLength(7);

    for (const entry of manifest.samples) {
      const bytes = readFileSync(new URL(`../${entry.file}`, import.meta.url));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256);
      expect(bytes.byteLength).toBe(entry.bytes);
      expect(page).toContain(`"${entry.key}":{"label"`);
    }
  });

  it('bakes a rendered body into the page instead of leaving it to JavaScript', () => {
    for (const phrase of ['判定：', '未测试清单', '不做数值相减', '①', '样本来源（构建时记录）']) {
      expect(page).toContain(phrase);
    }
    expect(page).toContain('id="d03-body"');
    expect(bundle).toContain('d03-body');
  });

  it('opens from file:// and touches nothing over the network', () => {
    expect(page).not.toMatch(/\bsrc\s*=/);
    expect(page).not.toMatch(/\bhref\s*=/);
    expect(page).not.toContain('fetch(');
    expect(page).not.toContain('XMLHttpRequest');
  });

  it('never publishes an absolute path from the building machine', () => {
    for (const text of [page, JSON.stringify(manifest), bundle]) {
      expect(text).not.toMatch(/C:\+\\+Users|\\\\Users\\\\|\/Users\//);
      expect(text).not.toMatch(/\/(home|root)\//);
    }
    for (const entry of manifest.samples) expect(entry.origin).not.toMatch(/^[A-Za-z]:/);
  });
});
