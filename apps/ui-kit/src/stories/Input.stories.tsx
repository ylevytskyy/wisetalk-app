import { Input } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Input',
  component: Input,
  args: { accessibilityLabel: 'Message', value: '', onChangeText: () => {}, placeholder: 'Write a message' },
} satisfies Meta<typeof Input>;

export default meta;

export const Empty: StoryObj<typeof meta> = {};

export const Filled: StoryObj<typeof meta> = { args: { value: 'Hello, world' } };

export const Disabled: StoryObj<typeof meta> = { args: { value: 'Read only', disabled: true } };
