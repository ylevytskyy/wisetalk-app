import { defineConfig } from '@playwright/test';

// Signup against the real stack (edge, svc-identity, Postgres, Valkey) and the web export. Chromium only, as theme-e2e.
export default defineConfig({
  testDir: '.',
  testMatch: 'signup.spec.ts',
  globalSetup: './signup.global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  outputDir: '../../../.workspace/logs/signup-e2e/test-results',
  reporter: [['list'], ['json', { outputFile: '../../../.workspace/logs/signup-e2e/report.json' }]],
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});
