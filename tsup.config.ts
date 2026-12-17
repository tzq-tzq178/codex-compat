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
  external: [],
  banner: {
    js: '#!/usr/bin/env node',
  },
});
