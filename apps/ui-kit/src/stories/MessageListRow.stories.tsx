import { Stack } from '@wisetalk/ui-primitives';
import { MessageListRow } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const LONG = 'Are we still on for lunch at 12:30? I checked the menu and the new place by the river has a long list of vegetarian options, so we can bring Sam along as well.';

const meta = {
  title: 'Chat/Message List Row',
  component: MessageListRow,
  args: { direction: 'incoming', senderName: 'Maya Chen', text: 'Are we still on for lunch at 12:30?', time: '09:41' },
} satisfies Meta<typeof MessageListRow>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

/** A short exchange: incoming rows carry the sender avatar, outgoing rows sit at the end. */
export const Conversation: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="xs" padding="md">
      <MessageListRow direction="incoming" senderName="Maya Chen" text="Are we still on for lunch at 12:30?" time="09:41" />
      <MessageListRow direction="outgoing" senderName="Me" text="Yes, see you at the usual place." time="09:42" receipt="read" />
      <MessageListRow direction="incoming" senderName="Maya Chen" text="Great, I booked a table." time="09:43" />
      <MessageListRow direction="outgoing" senderName="Me" text="On my way." time="09:55" receipt="delivered" />
    </Stack>
  ),
};

/** Long messages wrap next to the avatar and at the end of the row. */
export const LongMessages: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="xs" padding="md">
      <MessageListRow direction="incoming" senderName="Maya Chen" text='Are we still on for lunch at 12:30? I checked the menu and the new place by the river has a long list of vegetarian options, so we can bring Sam along as well.' time="09:41" />
      <MessageListRow direction="outgoing" senderName="Me" text='Are we still on for lunch at 12:30? I checked the menu and the new place by the river has a long list of vegetarian options, so we can bring Sam along as well.' time="09:42" receipt="read" />
    </Stack>
  ),
};
