import { Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import type { ReactNode } from 'react';
import { ParticipantTile, type ParticipantTileLabels } from './ParticipantTile';

export const MAX_VISIBLE_VIDEO_TILES = 8;

export interface ParticipantGridItem {
  id: string;
  name: string;
  muted?: boolean;
  speaking?: boolean;
  hasVideo?: boolean;
  videoSlot?: ReactNode;
}

export interface ParticipantGridProps {
  participants: ParticipantGridItem[];
  maxTiles?: number;
  labels?: ParticipantTileLabels;
  rosterLabel?: string;
  onOpenRoster?: () => void;
  testID?: string;
}

/**
 * Selects up to `maxTiles` (default 8, foundation spec) participants prioritizing active
 * speakers first, then participants with active video, then original order.
 */
export function selectVisibleParticipants(
  participants: readonly ParticipantGridItem[],
  maxTiles = MAX_VISIBLE_VIDEO_TILES,
): ParticipantGridItem[] {
  const cap = Math.max(1, maxTiles);
  if (participants.length <= cap) return [...participants];
  return participants
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const speakDiff = Number(Boolean(b.item.speaking)) - Number(Boolean(a.item.speaking));
      if (speakDiff !== 0) return speakDiff;
      const videoDiff = Number(Boolean(b.item.hasVideo || b.item.videoSlot !== undefined)) -
        Number(Boolean(a.item.hasVideo || a.item.videoSlot !== undefined));
      if (videoDiff !== 0) return videoDiff;
      return a.idx - b.idx;
    })
    .slice(0, cap)
    .map((entry) => entry.item);
}

/**
 * Multi-participant Group Call tile grid capped at 8 visible tiles (foundation spec)
 * with an optional participant count / roster pill for calls up to 32 participants.
 */
export function ParticipantGrid({
  participants,
  maxTiles = MAX_VISIBLE_VIDEO_TILES,
  labels,
  rosterLabel,
  onOpenRoster,
  testID = 'participant-grid',
}: ParticipantGridProps) {
  const visible = selectVisibleParticipants(participants, maxTiles);
  const overflowCount = Math.max(0, participants.length - visible.length);

  // Pair visible tiles into rows of 2 for a clean responsive grid across mobile & web.
  const rows: ParticipantGridItem[][] = [];
  for (let i = 0; i < visible.length; i += 2) {
    rows.push(visible.slice(i, i + 2));
  }

  return (
    <Stack testID={testID} gap="md" align="center">
      {rows.map((row, rowIdx) => (
        <Stack key={`row-${rowIdx}`} direction="row" gap="md" justify="center">
          {row.map((p) => (
            <ParticipantTile
              key={p.id}
              testID={`call-participant-tile-${p.id}`}
              name={p.name}
              muted={p.muted}
              speaking={p.speaking}
              videoSlot={p.videoSlot}
              labels={labels}
            />
          ))}
        </Stack>
      ))}
      {rosterLabel || overflowCount > 0 ? (
        onOpenRoster ? (
          <Pressable
            testID={`${testID}-roster-pill`}
            tone="plain"
            accessibilityLabel={rosterLabel ?? `+${overflowCount}`}
            onPress={onOpenRoster}
          >
            <Box tone="surfaceRaised" radius="pill" padding="sm">
              <Text variant="caption" tone="textSecondary">
                {rosterLabel ?? `+${overflowCount}`}
              </Text>
            </Box>
          </Pressable>
        ) : (
          <Box testID={`${testID}-roster-pill`} tone="surfaceRaised" radius="pill" padding="sm">
            <Text variant="caption" tone="textSecondary">
              {rosterLabel ?? `+${overflowCount}`}
            </Text>
          </Box>
        )
      ) : null}
    </Stack>
  );
}
