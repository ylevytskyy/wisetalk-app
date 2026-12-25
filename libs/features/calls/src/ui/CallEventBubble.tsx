import type { StoredCallEvent } from '@wisetalk/client-store';
import { Box, Stack, Text } from '@wisetalk/ui-primitives';

import { useCallsT } from '../i18n';

export interface CallEventBubbleProps {
  callEvent: StoredCallEvent;
  time?: string;
  testID?: string;
}

function formatDuration(durationMs: number | undefined): string {
  const totalSeconds = Math.max(0, Math.round((durationMs ?? 0) / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Localized timeline row for an E2EE `call_event` entry (completed + duration, missed,
 * declined, cancelled, or busy).
 */
export function CallEventBubble({ callEvent, time, testID }: CallEventBubbleProps) {
  const { t } = useCallsT();
  const isVideo = callEvent.callType === 'video';

  const label = (() => {
    switch (callEvent.outcome) {
      case 'completed':
        return t(isVideo ? 'events.completedVideo' : 'events.completedAudio', {
          duration: formatDuration(callEvent.durationMs),
        });
      case 'missed':
        return t(isVideo ? 'events.missedVideo' : 'events.missedAudio');
      case 'declined':
        return t(isVideo ? 'events.declinedVideo' : 'events.declinedAudio');
      case 'cancelled':
        return t(isVideo ? 'events.cancelledVideo' : 'events.cancelledAudio');
      case 'busy':
        return t(isVideo ? 'events.busyVideo' : 'events.busyAudio');
    }
  })();

  const tone = callEvent.outcome === 'missed' || callEvent.outcome === 'declined' ? 'danger' : 'textSecondary';

  return (
    <Box testID={testID ?? `call-event-${callEvent.callId}`} tone="surface" radius="md" padding="sm">
      <Stack direction="row" align="center" justify="space-between" gap="sm">
        <Text variant="caption" tone={tone}>
          {label}
        </Text>
        {time !== undefined ? (
          <Text variant="caption" tone="textMuted">
            {time}
          </Text>
        ) : null}
      </Stack>
    </Box>
  );
}
