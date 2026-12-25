// Fails when a built Storybook lists no stories. `storybook build` only warns on an empty glob
// and exits 0, so the build target runs this against the generated index.json.
const fs = require('node:fs');

function countStories(index) {
  return Object.values(index.entries ?? {}).filter((entry) => entry.type === 'story').length;
}

function assertHasStories(index) {
  const count = countStories(index);
  if (count === 0) {
    throw new Error('Storybook index lists no stories: check the stories glob in .storybook/main.ts');
  }
  return count;
}

module.exports = { countStories, assertHasStories };

if (require.main === module) {
  const file = process.argv[2];
  try {
    const count = assertHasStories(JSON.parse(fs.readFileSync(file, 'utf8')));
    console.log(`${file}: ${count} story entries`);
  } catch (error) {
    console.error(`check-stories-index: ${error.message}`);
    process.exit(1);
  }
}
