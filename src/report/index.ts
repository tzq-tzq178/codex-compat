/**
 * Report rendering entry point.
 *
 * Kept deliberately thin: the CLI collects an envelope and asks for one string
 * per requested format, then decides where each one goes. Renderers never touch
 * the filesystem, which is why every one of them is trivially unit-testable.
 */

import type { OutputFormat, ReportEnvelope } from '../types.js';
import { renderHtml } from './html.js';
import { renderJson } from './json.js';
import { renderMarkdown } from './markdown.js';
import { renderTerminal, type TerminalOptions } from './terminal.js';

export { renderHtml, renderJson, renderMarkdown, renderTerminal };
export { redactEnvelope } from './shared.js';
export { BaselineError, baselineHeadline, compareToBaseline, readBaseline } from './baseline.js';
export type { BaselineReport } from './baseline.js';
export type { TerminalOptions };

export function renderReport(
  envelope: ReportEnvelope,
  format: OutputFormat,
  terminalOptions: TerminalOptions = {},
): string {
  switch (format) {
    case 'json':
      return renderJson(envelope);
    case 'md':
      return renderMarkdown(envelope);
    case 'html':
      return renderHtml(envelope);
    case 'terminal':
      return renderTerminal(envelope, terminalOptions);
    default: {
      // Exhaustiveness guard: adding a format to OutputFormat without adding a
      // renderer should fail loudly at build time.
      const unreachable: never = format;
      throw new Error(`no renderer for format ${String(unreachable)}`);
    }
  }
}

const EXTENSIONS: Record<OutputFormat, string> = {
  terminal: '.txt',
  md: '.md',
  html: '.html',
  json: '.json',
};

export function reportFileName(outBase: string, format: OutputFormat): string {
  const base = outBase.replace(/[\\/]/g, '_');
  return `${base}${EXTENSIONS[format]}`;
}
