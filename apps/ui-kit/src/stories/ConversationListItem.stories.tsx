import { Stack } from '@wisetalk/ui-primitives';
import { ConversationListItem } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Chat/Conversation List Item',
  component: ConversationListItem,
  args: { name: 'Maya Chen', preview: 'Great, I booked a table for 12:30', time: '09:43', unreadCount: 2 },
} satisfies Meta<typeof ConversationListItem>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

/** Read, unread and capped unread rows as they stack in the list. */
export const List: StoryObj<typeof meta> = {
  render: () => (
    <Stack>
      <ConversationListItem name="Maya Chen" preview="Great, I booked a table for 12:30" time="09:43" unreadCount={2} />
      <ConversationListItem name="Design team" preview="Alan: the tokens are merged" time="Yesterday" />
      <ConversationListItem name="Grace Hopper" preview="Ship it" time="Mon" unreadCount={120} />
    </Stack>
  ),
};

/** Long name and preview truncate to one line; time and badge stay at the right edge. */
export const LongContent: StoryObj<typeof meta> = {
  render: () => (
    <Stack>
      <ConversationListItem
        name="Weekend hiking club: planning, carpools and gear swaps"
        preview="Grace: I can take three people in my car if someone brings the tent and the stove for the trip"
        time="09:43"
        unreadCount={12}
      />
      <ConversationListItem name="Maya Chen" preview="Short" time="Yesterday" />
    </Stack>
  ),
};

/** Tappable rows: plain Pressable over the surface token; long content truncates with time and badge at the edge. */
export const Pressable: StoryObj<typeof meta> = {
  render: () => (
    <Stack>
      <ConversationListItem name="Maya Chen" preview="Great, I booked a table for 12:30" time="09:43" unreadCount={2} onPress={() => {}} />
      <ConversationListItem
        name="Weekend hiking club: planning, carpools and gear swaps"
        preview="Grace: I can take three people in my car if someone brings the tent and the stove for the trip"
        time="09:43"
        unreadCount={12}
        onPress={() => {}}
      />
      <ConversationListItem name="Design team" preview="Alan: the tokens are merged" time="Yesterday" onPress={() => {}} />
    </Stack>
  ),
};
