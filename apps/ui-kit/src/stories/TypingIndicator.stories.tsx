import { Stack } from '@wisetalk/ui-primitives';
import { TypingIndicator } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Chat/Typing Indicator',
  component: TypingIndicator,
  args: { name: 'Maya Chen' },
  decorators: [
    (Story) => (
      <Stack padding="lg" align="flex-start">
        <Story />
      </Stack>
    ),
  ],
} satisfies Meta<typeof TypingIndicator>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
