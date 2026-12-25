import { defineConfig } from '@playwright/test';

// 2-user + unauthorized 3rd-user real-LiveKit E2EE calls gate against the full 9-service built stack
// (edge, realtime, svc-identity, svc-keys, svc-contacts, svc-messaging, svc-media, svc-calls,
// svc-notifications with PUSH_PROVIDER=capture) + Testcontainers Postgres, Valkey, Redpanda,
// SeaweedFS S3, and LiveKit (livekit/livekit-server:v1.13.7). Chromium only.
export default defineConfig({
  testDir: '.',
  testMatch: 'calls.spec.ts',
  globalSetup: './calls.global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  outputDir: '../../../.workspace/logs/calls-e2e/test-results',
  reporter: [['list'], ['json', { outputFile: '../../../.workspace/logs/calls-e2e/report.json' }]],
  use: {
    browserName: 'chromium',
    trace: 'retain-on-failure',
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
});
