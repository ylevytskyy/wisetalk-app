import { globSync } from 'node:fs';
import path from 'node:path';

import { stories } from '../../.storybook/stories.ts';

describe('stories glob', () => {
  it('matches at least one story file on disk, so the build cannot be vacuous', () => {
    const configDir = path.join(__dirname, '../../.storybook');
    const files = stories.flatMap((pattern) => globSync(path.join(configDir, pattern)));

    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files.some((file) => file.endsWith('Placeholder.stories.tsx'))).toBe(true);
  });
});
