import { defineConfig } from 'vitest/config';

// Needs the local stack (`pnpm stack:up`) and the built apps; run through `nx run svc-echo:e2e-trace`.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { include: ['src/**/*.stack.e2e.ts'], testTimeout: 120_000, hookTimeout: 120_000 },
});
