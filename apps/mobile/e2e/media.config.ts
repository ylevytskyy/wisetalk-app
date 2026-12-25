import { defineConfig } from '@playwright/test';

// 2-user + unauthorized 3rd-user E2EE media gate against the full 7-service built stack
// (edge, realtime, svc-identity, svc-keys, svc-contacts, svc-messaging, svc-media)
// + Testcontainers Postgres, Valkey, Redpanda, and SeaweedFS S3. Chromium only.
export default defineConfig({
  testDir: '.',
  testMatch: 'media.spec.ts',
  globalSetup: './media.global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  outputDir: '../../../.workspace/logs/media-e2e/test-results',
  reporter: [['list'], ['json', { outputFile: '../../../.workspace/logs/media-e2e/report.json' }]],
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});
