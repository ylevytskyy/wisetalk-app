// Runs inside the pinned Playwright container (see snapshot.js). Baselines live in apps/ui-kit/snapshots.
const path = require('node:path');

module.exports = {
  testDir: __dirname,
  testMatch: 'snapshot.pw.js',
  outputDir: '/tmp/ui-kit-snapshot-results',
  snapshotPathTemplate: path.resolve(__dirname, '../snapshots/{arg}{ext}'),
  retries: 0,
  workers: 2,
  reporter: [['list'], ['json']],
  expect: {
    // Exact match: the default per-pixel color threshold (0.2) would let a small color change through.
    toHaveScreenshot: { threshold: 0, maxDiffPixels: 0, animations: 'disabled', caret: 'hide' },
  },
  use: {
    viewport: { width: 480, height: 320 },
    deviceScaleFactor: 1,
    launchOptions: { args: ['--no-sandbox', '--font-render-hinting=none'] },
  },
};
