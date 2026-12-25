import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // Several specs start their own Postgres and Redpanda; one file at a time fits the Docker VM (Redpanda start-up flaked in parallel).
  test: { include: ['src/**/*.spec.ts'], testTimeout: 120_000, hookTimeout: 180_000, fileParallelism: false },
});
