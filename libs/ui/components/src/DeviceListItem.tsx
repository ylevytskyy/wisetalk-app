import { Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';

export interface DeviceListItemProps {
  name: string;
  roleLabel: string;
  subtitle?: string;
  currentLabel?: string;
  unlinkLabel?: string;
  onUnlink?: () => void;
  unlinking?: boolean;
  testID?: string;
}

/**
 * Row displaying a Primary or Linked Device in LinkedDevicesScreen (M9 S4).
 */
export function DeviceListItem({
  name,
  roleLabel,
  subtitle,
  currentLabel,
  unlinkLabel,
  onUnlink,
  unlinking = false,
  testID = 'device-list-item',
}: DeviceListItemProps) {
  return (
    <Box testID={testID} tone="surfaceRaised" radius="md" padding="md">
      <Stack direction="row" align="center" justify="space-between" gap="md">
        <Stack gap="xxs" grow>
          <Stack direction="row" align="center" gap="xs">
            <Text variant="label" tone="textPrimary">
              {name}
            </Text>
            <Text variant="caption" tone="textMuted">
              {roleLabel}
            </Text>
            {currentLabel ? (
              <Text variant="caption" tone="accent">
                {currentLabel}
              </Text>
            ) : null}
          </Stack>
          {subtitle ? (
            <Text variant="caption" tone="textMuted">
              {subtitle}
            </Text>
          ) : null}
        </Stack>
        {onUnlink && unlinkLabel ? (
          <Pressable
            testID={`${testID}-unlink`}
            accessibilityLabel={unlinkLabel}
            disabled={unlinking}
            onPress={onUnlink}
          >
            <Text variant="label" tone="danger">
              {unlinkLabel}
            </Text>
          </Pressable>
        ) : null}
      </Stack>
    </Box>
  );
}
