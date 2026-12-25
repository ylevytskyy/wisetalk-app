import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { include: ['src/**/*.spec.ts'], testTimeout: 120_000, hookTimeout: 180_000 },
});
