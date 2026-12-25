import { defineConfig } from '@playwright/test';

// 3-context M9 Multi-Device E2EE gate (Alice Primary, Alice Linked Web at 1280x800, Bob)
// against the full 10-service built stack + Testcontainers Postgres, Valkey, Redpanda, and SeaweedFS S3.
export default defineConfig({
  testDir: '.',
  testMatch: 'multi-device.spec.ts',
  globalSetup: './groups.global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  outputDir: '../../../.workspace/logs/multi-device-e2e/test-results',
  reporter: [['list'], ['json', { outputFile: '../../../.workspace/logs/multi-device-e2e/report.json' }]],
  use: {
    browserName: 'chromium',
    trace: 'retain-on-failure',
    actionTimeout: 20_000,
  },
});
