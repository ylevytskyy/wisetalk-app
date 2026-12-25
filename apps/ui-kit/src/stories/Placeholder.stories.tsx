import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

import { Swatch } from '../storybook/Swatch';

const meta = {
  title: 'Foundation/Placeholder',
  component: Swatch,
  args: { label: 'Primary token' },
} satisfies Meta<typeof Swatch>;

export default meta;

export const Primary: StoryObj<typeof meta> = {};
