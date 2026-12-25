import { Stack } from '@wisetalk/ui-primitives';
import { MessageBubble } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const LONG = 'Are we still on for lunch at 12:30? I checked the menu and the new place by the river has a long list of vegetarian options, so we can bring Sam along as well.';

const meta = {
  title: 'Chat/Message Bubble',
  component: MessageBubble,
  args: { direction: 'incoming', text: 'Are we still on for lunch at 12:30?', time: '09:41' },
} satisfies Meta<typeof MessageBubble>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

/** Incoming sits on the raised surface; outgoing is accent-filled and carries the delivery receipt. */
export const Directions: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="md" padding="lg">
      <MessageBubble direction="incoming" text="Are we still on for lunch at 12:30?" time="09:41" />
      <MessageBubble direction="outgoing" text="Yes, see you at the usual place." time="09:42" receipt="read" />
    </Stack>
  ),
};

export const Receipts: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="md" padding="lg">
      <MessageBubble direction="outgoing" text="Sent" time="09:42" receipt="sent" />
      <MessageBubble direction="outgoing" text="Delivered" time="09:42" receipt="delivered" />
      <MessageBubble direction="outgoing" text="Read" time="09:42" receipt="read" />
      <MessageBubble direction="outgoing" text="Failed" time="09:42" receipt="failed" />
    </Stack>
  ),
};

/** Long messages wrap inside the row in both directions instead of overflowing. */
export const LongMessages: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="md" padding="lg">
      <MessageBubble direction="incoming" text='Are we still on for lunch at 12:30? I checked the menu and the new place by the river has a long list of vegetarian options, so we can bring Sam along as well.' time="09:41" />
      <MessageBubble direction="outgoing" text='Are we still on for lunch at 12:30? I checked the menu and the new place by the river has a long list of vegetarian options, so we can bring Sam along as well.' time="09:42" receipt="delivered" />
    </Stack>
  ),
};
