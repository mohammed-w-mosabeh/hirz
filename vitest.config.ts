import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/server', 'apps/web', 'apps/cli', 'apps/extension'],
    coverage: {
      provider: 'v8',
      include: ['**/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.ts', '**/*.test.tsx', '**/migrations/**'],
      // Pre-launch targets (ADR 0054): CI fails below these.
      thresholds: {
        lines: 75,
        'packages/crypto/src/**': { branches: 70 },
        'packages/analysis/src/**': { branches: 70 },
        'packages/importers/src/**': { branches: 70 },
        'apps/web/src/features/passwords/import.worker.ts': { branches: 70 },
      },
    },
  },
});
