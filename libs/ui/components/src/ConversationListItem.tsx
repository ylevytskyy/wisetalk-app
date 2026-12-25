import { Avatar, Badge, Pressable, Stack, Text } from '@wisetalk/ui-primitives';

export interface ConversationListItemProps {
  name: string;
  preview: string;
  /** Display time of the last message, already formatted. */
  time: string;
  unreadCount?: number;
  /** Makes the row a button that opens the conversation. */
  onPress?: () => void;
  testID?: string;
}

const MAX_UNREAD = 99;

/** One row in the conversation list. A plain Pressable when `onPress` is given, otherwise static. */
export function ConversationListItem({ name, preview, time, unreadCount = 0, onPress, testID }: ConversationListItemProps) {
  const unread = unreadCount > 0;
  const summary = [name, unread ? `${unreadCount} unread` : undefined, preview, time].filter(Boolean).join(', ');
  const part = (suffix: string) => (testID === undefined ? undefined : `${testID}-${suffix}`);
  const row = (
    <Stack testID={part('row')} direction="row" align="center" gap="md" padding="md">
        <Avatar name={name} decorative />
        <Stack testID={part('content')} grow gap="xxs">
          <Stack direction="row" align="center" gap="sm">
            <Stack testID={part('title')} grow>
              <Text variant="bodyStrong" numberOfLines={1}>
                {name}
              </Text>
            </Stack>
            <Text variant="caption" tone="textMuted">
              {time}
            </Text>
          </Stack>
          <Stack direction="row" align="center" gap="sm">
            <Stack testID={part('preview')} grow>
              <Text numberOfLines={1} tone="textSecondary">
                {preview}
              </Text>
            </Stack>
            {unread ? (
              <Badge testID={part('unread')} label={unreadCount > MAX_UNREAD ? `${MAX_UNREAD}+` : String(unreadCount)} />
            ) : null}
          </Stack>
        </Stack>
    </Stack>
  );
  if (onPress === undefined) {
    return (
      <Stack testID={testID} tone="surface" accessible accessibilityLabel={summary}>
        {row}
      </Stack>
    );
  }
  return (
    <Stack testID={testID} tone="surface">
      <Pressable tone="plain" stretch testID={part('press')} accessibilityLabel={summary} onPress={onPress}>
        {row}
      </Pressable>
    </Stack>
  );
}
