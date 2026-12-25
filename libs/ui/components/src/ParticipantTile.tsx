import { Avatar, Box, Stack, Text } from '@wisetalk/ui-primitives';
import type { ReactNode } from 'react';

export interface ParticipantTileLabels {
  muted?: string;
  speaking?: string;
}

export interface ParticipantTileProps {
  name: string;
  muted?: boolean;
  speaking?: boolean;
  videoSlot?: ReactNode;
  labels?: ParticipantTileLabels;
  testID?: string;
}

export function ParticipantTile({
  name,
  muted = false,
  speaking = false,
  videoSlot,
  labels,
  testID,
}: ParticipantTileProps) {
  const mutedLabel = labels?.muted ?? 'Muted';
  const speakingLabel = labels?.speaking ?? 'Speaking';

  return (
    <Box testID={testID} tone="surfaceRaised" radius="lg" padding="lg">
      <Stack align="center" gap="sm">
        {videoSlot ?? <Avatar name={name} size="lg" decorative />}
        <Text variant="label">{name}</Text>
        {muted ? (
          <Text variant="caption" tone="textMuted">
            {mutedLabel}
          </Text>
        ) : speaking ? (
          <Text variant="caption" tone="success">
            {speakingLabel}
          </Text>
        ) : null}
      </Stack>
    </Box>
  );
}
