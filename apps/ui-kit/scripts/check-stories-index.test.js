const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { countStories, assertHasStories } = require('./check-stories-index');

describe('countStories', () => {
  it('counts only story entries, not docs entries', () => {
    const index = {
      v: 5,
      entries: {
        'a--primary': { type: 'story', id: 'a--primary' },
        'a--docs': { type: 'docs', id: 'a--docs' },
      },
    };
    expect(countStories(index)).toBe(1);
  });
});

describe('assertHasStories', () => {
  it('throws "no stories" for an index with no entries', () => {
    expect(() => assertHasStories({ v: 5, entries: {} })).toThrow(/no stories/i);
  });

  it('returns the story count when at least one story is listed', () => {
    expect(assertHasStories({ v: 5, entries: { 'a--b': { type: 'story' } } })).toBe(1);
  });
});

describe('check-stories-index CLI', () => {
  const run = (file) =>
    spawnSync(process.execPath, [path.join(__dirname, 'check-stories-index.js'), file], { encoding: 'utf8' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-kit-index-'));

  it('exits non-zero and names "no stories" for an empty index.json', () => {
    const file = path.join(tmp, 'empty.json');
    fs.writeFileSync(file, JSON.stringify({ v: 5, entries: {} }));
    const result = run(file);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/no stories/i);
  });

  it('exits non-zero when index.json is missing', () => {
    expect(run(path.join(tmp, 'absent.json')).status).not.toBe(0);
  });

  it('exits 0 and reports the count for an index with one story', () => {
    const file = path.join(tmp, 'one.json');
    fs.writeFileSync(file, JSON.stringify({ v: 5, entries: { 'a--b': { type: 'story' } } }));
    const result = run(file);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/1 stories|1 story/);
  });
});
