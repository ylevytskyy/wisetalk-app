// `snapshot` target: screenshots every story of the built Storybook in the pinned Playwright container and
// compares with apps/ui-kit/snapshots. `--update` (target `snapshot:update`) is the only way baselines get written.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { dockerArgs, summarize } = require('./snapshot-lib');

function main(argv) {
  const update = argv.includes('--update');
  const root = path.resolve(__dirname, '../../..');
  fs.mkdirSync(path.join(root, 'apps/ui-kit/snapshots'), { recursive: true });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-kit-snapshot-'));
  const user = process.platform === 'linux' && process.getuid ? `${process.getuid()}:${process.getgid()}` : undefined;

  const run = spawnSync('docker', dockerArgs({ root, outDir, update, user }), { stdio: 'inherit' });
  const reportFile = path.join(outDir, 'report.json');
  if (!fs.existsSync(reportFile)) {
    console.error(`snapshot: no Playwright report (docker exit ${run.status}); the container did not run the tests`);
    process.exit(1);
  }
  const { compared, failures, ok } = summarize(JSON.parse(fs.readFileSync(reportFile, 'utf8')));
  console.log(`snapshot: compared ${compared} image(s)${update ? ' (update run, baselines written)' : ''}`);
  for (const failure of failures) console.error(`snapshot: FAILED ${failure}`);
  if (compared === 0) console.error('snapshot: no image was compared');
  process.exit(ok && run.status === 0 ? 0 : 1);
}

main(process.argv.slice(2));
