import { PinInput } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Pin Input',
  component: PinInput,
  args: { accessibilityLabel: 'PIN', value: '', onChangeText: () => {} },
} satisfies Meta<typeof PinInput>;

export default meta;

export const Empty: StoryObj<typeof meta> = {};

export const Filled: StoryObj<typeof meta> = { args: { value: '482913' } };
