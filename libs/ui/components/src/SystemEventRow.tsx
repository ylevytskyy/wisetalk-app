import { Stack, Text } from '@wisetalk/ui-primitives';

export interface SystemEventRowProps {
  /** Localized description of the group lifecycle event. */
  text: string;
  /** Optional formatted timestamp shown beside the event text. */
  time?: string;
  testID?: string;
}

/** Centered pill row for timeline system events (member added/removed, title updated, etc.). */
export function SystemEventRow({ text, time, testID }: SystemEventRowProps) {
  const summary = time === undefined ? text : `${text}, ${time}`;
  const pillTestId = testID === undefined ? undefined : `${testID}-pill`;
  return (
    <Stack testID={testID} align="center" padding="xs" accessible accessibilityRole="text" accessibilityLabel={summary}>
      <Stack testID={pillTestId} direction="row" align="center" gap="xs" tone="surfaceRaised" radius="pill" padding="sm">
        <Text variant="caption" tone="textSecondary">
          {text}
        </Text>
        {time !== undefined ? (
          <Text variant="caption" tone="textMuted">
            {time}
          </Text>
        ) : null}
      </Stack>
    </Stack>
  );
}
