import { Stack } from '@wisetalk/ui-primitives';
import { GroupCallBanner } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Calls/Group Call Banner',
  component: GroupCallBanner,
  args: {
    title: 'Ongoing group call',
    subtitle: '4 participants',
    joinLabel: 'Join',
    onJoin: () => undefined,
  },
  decorators: [
    (Story) => (
      <Stack padding="lg">
        <Story />
      </Stack>
    ),
  ],
} satisfies Meta<typeof GroupCallBanner>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

export const Disabled: StoryObj<typeof meta> = {
  args: { disabled: true },
};
