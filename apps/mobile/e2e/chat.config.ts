import { defineConfig } from '@playwright/test';

// 2-user E2EE chat gate against the full built service stack (edge, realtime, svc-identity, svc-keys, svc-contacts, svc-messaging)
// + Testcontainers Postgres, Valkey, Redpanda. Chromium only.
export default defineConfig({
  testDir: '.',
  testMatch: 'chat.spec.ts',
  globalSetup: './chat.global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  outputDir: '../../../.workspace/logs/chat-e2e/test-results',
  reporter: [['list'], ['json', { outputFile: '../../../.workspace/logs/chat-e2e/report.json' }]],
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});
