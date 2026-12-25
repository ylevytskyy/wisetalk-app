import { Stack } from '@wisetalk/ui-primitives';
import { SystemEventRow } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Chat/System Event Row',
  component: SystemEventRow,
  args: { text: 'Alice created the group', time: '14:22' },
  decorators: [
    (Story) => (
      <Stack padding="lg">
        <Story />
      </Stack>
    ),
  ],
} satisfies Meta<typeof SystemEventRow>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

export const WithoutTime: StoryObj<typeof meta> = {
  args: { text: 'Bob joined via invite link', time: undefined },
};
