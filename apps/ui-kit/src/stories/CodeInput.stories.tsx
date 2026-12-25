import { CodeInput } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Code Input',
  component: CodeInput,
  args: { accessibilityLabel: 'Verification code', value: '', onChangeText: () => {}, placeholder: '6 digits' },
} satisfies Meta<typeof CodeInput>;

export default meta;

export const Empty: StoryObj<typeof meta> = {};

export const Filled: StoryObj<typeof meta> = { args: { value: '123456' } };
