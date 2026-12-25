import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { include: ['src/**/*.spec.ts'], testTimeout: 30_000, hookTimeout: 60_000 },
});
