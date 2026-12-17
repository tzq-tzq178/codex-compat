import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    cli: 'src/cli.ts',
    index: 'src/index.ts',
  },
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  dts: { entry: { index: 'src/index.ts' } },
  sourcemap: true,
  clean: true,
  splitting: false,
  shims: false,
  // fixtures/*.json are loaded at runtime from disk; they are NOT bundled.
  // The CLI shebang lives in src/cli.ts and esbuild carries it into dist/cli.js.
  // A `banner` here would emit it a second time, and node accepts a shebang only
  // on line 1 — the duplicate made dist/cli.js a syntax error.
  external: [],
});
