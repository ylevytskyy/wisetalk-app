import type { StorybookConfig } from '@storybook/react-native';

import { stories } from '../.storybook/stories.ts';

// Same story globs as the web host: both configs sit one level below the app root.
const main: StorybookConfig = { stories };

export default main;
