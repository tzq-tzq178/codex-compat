import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    hookTimeout: 20_000,
    reporters: ['default'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts'],
      // The CLI entry point is driven end-to-end by tests/pipeline.test.ts, but
      // the rest of it is argument wiring and process exit handling that the
      // in-process harness cannot measure; the codex smoke path needs a real CLI
      // on a real endpoint, so it is out of scope for the unit suite.
      exclude: ['src/cli.ts', 'src/codex-smoke/**'],
      // Measured on 2026-12-18: 87.56% statements, 76.3% branches, 90.32%
      // functions. The gate sits below that on purpose — it should catch an
      // honest drop, not dictate a refactor. Raise it as the suite grows.
      thresholds: {
        statements: 85,
        branches: 70,
        functions: 85,
        lines: 85,
      },
    },
  },
});
