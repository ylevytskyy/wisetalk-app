const fs = require('node:fs');
const path = require('node:path');

const { PLAYWRIGHT_IMAGE, storyIds, dockerArgs, summarize } = require('./snapshot-lib');

describe('PLAYWRIGHT_IMAGE', () => {
  it('is tagged with the @playwright/test version pinned in the root package.json', () => {
    const pinned = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8')).devDependencies['@playwright/test'];
    expect(PLAYWRIGHT_IMAGE).toMatch(new RegExp(`^mcr\\.microsoft\\.com/playwright:v${pinned.replace(/\./g, '\\.')}-`));
  });
});

describe('storyIds', () => {
  it('returns the sorted ids of story entries and skips docs entries', () => {
    const index = { v: 5, entries: { 'b--x': { type: 'story', id: 'b--x' }, 'a--docs': { type: 'docs', id: 'a--docs' }, 'a--y': { type: 'story', id: 'a--y' } } };
    expect(storyIds(index)).toEqual(['a--y', 'b--x']);
  });
});

describe('dockerArgs', () => {
  const base = { root: '/repo', outDir: '/tmp/out' };
  const mounts = (args) => args.filter((arg, i) => args[i - 1] === '-v');

  it('in a normal run mounts the repo read-only, mounts no baseline directory writable, and forbids updates', () => {
    const args = dockerArgs({ ...base, update: false });
    expect(mounts(args)).toEqual(['/repo:/work:ro', '/tmp/out:/out']);
    expect(args).toContain('--update-snapshots=none');
    expect(args).toContain(PLAYWRIGHT_IMAGE);
  });

  it('in an update run mounts only the snapshots directory writable and asks Playwright to update', () => {
    const args = dockerArgs({ ...base, update: true });
    expect(mounts(args)).toEqual(['/repo:/work:ro', '/repo/apps/ui-kit/snapshots:/work/apps/ui-kit/snapshots', '/tmp/out:/out']);
    expect(args).toContain('--update-snapshots=all');
  });
});

describe('summarize', () => {
  const spec = (title, ok) => ({ title, ok, tests: [{ status: ok ? 'expected' : 'unexpected' }] });
  const report = (...specs) => ({ suites: [{ title: 'snapshot.pw.js', specs: [], suites: [{ title: 'stories', specs }] }] });

  it('counts compared images and passes when every comparison and every light/dark check passed', () => {
    const result = summarize(
      report(spec('compare a--x [light]', true), spec('compare a--x [dark]', true), spec('light and dark differ a--x', true)),
    );
    expect(result).toMatchObject({ compared: 2, failures: [], ok: true });
  });

  it('names the story and theme of a failed comparison', () => {
    const result = summarize(report(spec('compare a--x [light]', true), spec('compare a--x [dark]', false)));
    expect(result.ok).toBe(false);
    expect(result.compared).toBe(2);
    expect(result.failures).toEqual(['compare a--x [dark]']);
  });

  it('names the story whose light and dark images are identical', () => {
    const result = summarize(report(spec('compare a--x [light]', true), spec('light and dark differ a--x', false)));
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(['light and dark differ a--x']);
  });

  it('fails when no image was compared, even with no failures', () => {
    const result = summarize(report());
    expect(result.compared).toBe(0);
    expect(result.ok).toBe(false);
  });
});
