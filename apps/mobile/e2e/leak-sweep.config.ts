import { defineConfig } from '@playwright/test';

// The signup run behind tools/scripts/leak-sweep.sh: one test that starts the stack (signup-stack.ts), signs up with sentinel
// values and writes what the sweep searches into LEAK_SWEEP_OUT. Not a gate by itself: the verdict is the script's.
export default defineConfig({
  testDir: '.',
  testMatch: 'leak-sweep.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  outputDir: '../../../.workspace/logs/leak-sweep/test-results',
  reporter: [['list']],
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});
