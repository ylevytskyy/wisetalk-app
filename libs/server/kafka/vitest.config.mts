import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // Each spec file starts its own Postgres and Redpanda; run them one at a time to fit the Docker VM.
  test: { include: ['src/**/*.spec.ts'], testTimeout: 120_000, hookTimeout: 180_000, fileParallelism: false },
});
