import '../src/theme';

import type { Preview } from '@storybook/react-native';

import { withTheme } from '../src/storybook/withTheme';

const preview: Preview = {
  initialGlobals: { theme: 'light' },
  decorators: [withTheme],
};

export default preview;
