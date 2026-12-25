import type { StorybookConfig } from '@storybook/react-native-web-vite';

import { stories } from './stories.ts';

const config: StorybookConfig = {
  stories,
  framework: {
    name: '@storybook/react-native-web-vite',
    options: {
      // Workspace libs are TypeScript source; Unistyles ships untranspiled for web.
      modulesToTranspile: ['react-native-unistyles'],
      pluginReactOptions: {
        babel: {
          plugins: [
            ['react-native-unistyles/plugin', { root: 'src', autoProcessImports: ['react-native-unistyles'] }],
            // Reanimated on web needs its worklet closures to know which shared values to watch; without this
            // plugin useAnimatedStyle renders once and never updates. Must be the last plugin.
            'react-native-worklets/plugin',
          ],
        },
      },
    },
  },
};

export default config;
