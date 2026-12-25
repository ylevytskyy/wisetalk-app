import '../src/theme';

import type { Preview } from '@storybook/react-native-web-vite';

import { withTheme } from '../src/storybook/withTheme';

const preview: Preview = {
  // Toolbar switch: light/dark, applied by the withTheme decorator through @wisetalk/ui-theme.
  globalTypes: {
    theme: {
      description: 'Design system theme',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'light' },
  decorators: [withTheme],
};

export default preview;
