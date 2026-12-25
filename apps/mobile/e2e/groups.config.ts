import { defineConfig } from '@playwright/test';

// 4-user E2EE Groups gate against the full 10-service built stack
// (edge, realtime, svc-identity, svc-keys, svc-contacts, svc-messaging, svc-media, svc-calls,
// svc-notifications, svc-groups) + Testcontainers Postgres, Valkey, Redpanda, and SeaweedFS S3.
export default defineConfig({
  testDir: '.',
  testMatch: 'groups.spec.ts',
  globalSetup: './groups.global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  outputDir: '../../../.workspace/logs/groups-e2e/test-results',
  reporter: [['list'], ['json', { outputFile: '../../../.workspace/logs/groups-e2e/report.json' }]],
  use: {
    browserName: 'chromium',
    trace: 'retain-on-failure',
  },
});
