import { Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';

export interface GroupCallBannerProps {
  title: string;
  subtitle?: string;
  joinLabel: string;
  onJoin: () => void;
  disabled?: boolean;
  testID?: string;
}

/**
 * In-chat ongoing Group Call banner inviting non-participating members to join (M8 S4).
 */
export function GroupCallBanner({
  title,
  subtitle,
  joinLabel,
  onJoin,
  disabled = false,
  testID = 'group-call-banner',
}: GroupCallBannerProps) {
  return (
    <Box testID={testID} tone="surfaceRaised" radius="md" padding="md">
      <Stack direction="row" align="center" justify="space-between" gap="md">
        <Stack gap="xxs" grow>
          <Text variant="label" tone="success">
            {title}
          </Text>
          {subtitle ? (
            <Text variant="caption" tone="textSecondary">
              {subtitle}
            </Text>
          ) : null}
        </Stack>
        <Pressable
          testID={`${testID}-join`}
          accessibilityLabel={joinLabel}
          disabled={disabled}
          onPress={onJoin}
        >
          <Text variant="label" tone="textOnAccent">
            {joinLabel}
          </Text>
        </Pressable>
      </Stack>
    </Box>
  );
}
