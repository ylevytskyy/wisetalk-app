import { Avatar, Stack } from '@wisetalk/ui-primitives';

import { MessageBubble, type MessageBubbleProps } from './MessageBubble';

export interface MessageListRowProps extends Omit<MessageBubbleProps, 'testID'> {
  /** Name behind the avatar of an incoming message. */
  senderName: string;
  testID?: string;
}

/** One message in a conversation list: avatar and bubble for incoming, bubble at the end for outgoing. */
export function MessageListRow({ senderName, testID, ...bubble }: MessageListRowProps) {
  const outgoing = bubble.direction === 'outgoing';
  return (
    <Stack
      testID={testID}
      direction="row"
      gap="sm"
      padding="xs"
      align="flex-end"
      justify={outgoing ? 'flex-end' : 'flex-start'}
    >
      {outgoing ? null : <Avatar name={senderName} size="sm" />}
      <MessageBubble {...bubble} testID={testID === undefined ? undefined : `${testID}-message`} />
    </Stack>
  );
}
