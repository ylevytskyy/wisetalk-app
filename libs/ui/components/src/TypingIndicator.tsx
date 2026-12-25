import { Box, Stack } from '@wisetalk/ui-primitives';

export interface TypingIndicatorProps {
  /** Who is typing, for the spoken label. */
  name?: string;
  testID?: string;
}

const dots = [0, 1, 2];

export function TypingIndicator({ name, testID }: TypingIndicatorProps) {
  return (
    <Stack
      testID={testID}
      direction="row"
      gap="xs"
      align="center"
      tone="surfaceRaised"
      radius="lg"
      padding="md"
      accessible
      accessibilityRole="text"
      accessibilityLiveRegion="polite"
      accessibilityLabel={name === undefined ? 'Typing' : `${name} is typing`}
    >
      {dots.map((dot) => (
        <Box key={dot} testID={testID === undefined ? undefined : `${testID}-dot`} tone="textMuted" radius="pill" padding="xs" />
      ))}
    </Stack>
  );
}
