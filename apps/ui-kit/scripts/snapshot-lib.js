// Pure helpers for the snapshot runner: image pin, story discovery, docker arguments, result summary.

/** Official Playwright image; the tag must equal the root @playwright/test pin (docs/versions.md). */
const PLAYWRIGHT_IMAGE = 'mcr.microsoft.com/playwright:v1.63.0-noble';

/** Story ids from a Storybook index.json, sorted so the test order is stable. */
function storyIds(index) {
  return Object.values(index.entries ?? {})
    .filter((entry) => entry.type === 'story')
    .map((entry) => entry.id)
    .sort();
}

/**
 * Arguments for `docker run`. The repo is mounted read-only, so a normal run cannot write a baseline even by
 * mistake; only an update run mounts the snapshots directory writable.
 */
function dockerArgs({ root, outDir, update, user }) {
  return [
    'run', '--rm', '--init', '--ipc=host',
    ...(user ? ['--user', user] : []),
    '-v', `${root}:/work:ro`,
    ...(update ? ['-v', `${root}/apps/ui-kit/snapshots:/work/apps/ui-kit/snapshots`] : []),
    '-v', `${outDir}:/out`,
    '-w', '/work',
    '-e', 'PLAYWRIGHT_JSON_OUTPUT_NAME=/out/report.json',
    PLAYWRIGHT_IMAGE,
    'node', '/work/node_modules/@playwright/test/cli.js', 'test',
    '-c', 'apps/ui-kit/scripts/playwright.config.js',
    `--update-snapshots=${update ? 'all' : 'none'}`,
  ];
}

/** Flattens a Playwright JSON report into its specs. */
function specsOf(suite) {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specsOf)];
}

/**
 * Reads a Playwright JSON report. A comparison is a spec titled `compare <story id> [<theme>]`; a run that
 * compared nothing is not ok, so an empty story list cannot pass.
 */
function summarize(report) {
  const specs = (report.suites ?? []).flatMap(specsOf);
  const failures = specs.filter((spec) => !spec.ok).map((spec) => spec.title);
  const compared = specs.filter((spec) => spec.title.startsWith('compare ')).length;
  return { compared, failures, ok: compared > 0 && failures.length === 0 };
}

module.exports = { PLAYWRIGHT_IMAGE, storyIds, dockerArgs, summarize };
