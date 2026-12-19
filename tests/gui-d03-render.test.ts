/**
 * The page is the deliverable a reviewer actually opens, so the four questions, the two
 * badges the audit cares about (source and ceiling) and the unverified list have to survive
 * the renderer — not just the view model. These cases render each committed sample to HTML
 * and assert what a reader sees, including what must stay absent:
 * "兼容性检测通过" is never a headline, a real report never wears the simulated badge, and an
 * exception state never borrows a verdict.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildD03View } from '../src/gui/d03-view.js';
import { renderD03Page } from '../src/gui/d03/render.js';

const sample = (name: string): string =>
  readFileSync(new URL(`../gui/d03/samples/${name}`, import.meta.url), 'utf8');

const render = (name: string): string => renderD03Page(buildD03View(sample(name)));

describe('D03 renders the report a reader has to judge', () => {
  it('marks a mock run as simulated and keeps the four questions in order', () => {
    const html = render('example-pass.report.json');

    expect(html).toContain('模拟来源');
    expect(html).not.toContain('真实来源');
    expect(html).toContain('判定：');
    expect(html).toContain('RESPONSES-COMPATIBLE');
    for (const ordinal of ['①', '②', '③', '④']) expect(html).toContain(ordinal);
    expect(html).toContain('未测试清单');
    expect(html).toContain('四类计数');
  });

  it('marks a real-gateway run as real and never as simulated', () => {
    const html = render('real-callbox.report.json');

    expect(html).toContain('真实来源');
    expect(html).not.toContain('模拟来源');
    expect(html).toContain('未测试清单');
    expect(html).toContain('真实 Codex CLI');
  });

  it('states that the ceilings are a rank comparison, never a percentage or a score', () => {
    const html = render('example-pass.report.json');

    expect(html).toContain('不做数值相减');
    // The phrase may appear inside a report's own evidence text; it must never be the headline.
    expect(html).not.toMatch(/<h1[^>]*>[\s\S]*?兼容性检测通过[\s\S]*?<\/h1>/);
  });

  it('renders each exception state with a readable claim and no borrowed verdict', () => {
    for (const name of ['malformed-empty.json', 'malformed-junk.json', 'malformed-wrong-shape.json']) {
      const html = render(name);
      expect(html).toContain('未提供');
      expect(html).toContain('class="banner error"');
      // The ladder legend still lists every rung; the claim itself must stay unanswered.
      expect(html).toMatch(/判定：未提供/);
      expect(html).not.toMatch(/判定：(NOT-READY|RESPONSES-COMPATIBLE|CODEX-SMOKE-TESTED|CODEX-READY)/);
      expect(html.length).toBeGreaterThan(200);
    }
  });

  it('is deterministic: the same report renders byte for byte the same', () => {
    expect(render('real-apiyi.report.json')).toBe(render('real-apiyi.report.json'));
  });
});
