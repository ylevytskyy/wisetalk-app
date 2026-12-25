import './src/theme';

import { registerRootComponent } from 'expo';

import StorybookUIRoot from './.rnstorybook';

// Storybook RN entry. The bundle is built (`ui-kit:export`); the on-device run is deferred (ADR 0007).
registerRootComponent(StorybookUIRoot);
