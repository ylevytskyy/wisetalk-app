import { PhoneInput } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Phone Input',
  component: PhoneInput,
  args: { accessibilityLabel: 'Phone number', value: '', onChangeText: () => {}, placeholder: '+380 50 123 45 67' },
} satisfies Meta<typeof PhoneInput>;

export default meta;

export const Empty: StoryObj<typeof meta> = {};

export const Filled: StoryObj<typeof meta> = { args: { value: '+380501234567' } };
