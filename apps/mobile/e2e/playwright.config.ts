import { defineConfig } from '@playwright/test';

// Chromium only: the web export is the one runtime M2 proves (plan AC-M2-2).
export default defineConfig({
  testDir: '.',
  testMatch: 'theme.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});
