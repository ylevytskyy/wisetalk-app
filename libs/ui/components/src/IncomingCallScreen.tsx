import { Avatar, Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';

export interface IncomingCallScreenLabels {
  incomingCall?: string;
  accept?: string;
  decline?: string;
}

export interface IncomingCallScreenProps {
  callerName: string;
  onAccept: () => void;
  onDecline: () => void;
  callTypeLabel?: string;
  labels?: IncomingCallScreenLabels;
  testID?: string;
}

export function IncomingCallScreen({
  callerName,
  onAccept,
  onDecline,
  callTypeLabel,
  labels,
  testID,
}: IncomingCallScreenProps) {
  const headerLabel = callTypeLabel ?? labels?.incomingCall ?? 'Incoming call';
  const declineLabel = labels?.decline ?? 'Decline';
  const acceptLabel = labels?.accept ?? 'Accept';

  return (
    <Box testID={testID} tone="background" padding="xxl">
      <Stack align="center" gap="xl">
        <Text variant="label" tone="textSecondary">
          {headerLabel}
        </Text>
        <Avatar name={callerName} size="lg" decorative />
        <Text variant="title">{callerName}</Text>
        <Stack direction="row" gap="lg" justify="center">
          <Pressable testID="incoming-call-decline" tone="danger" accessibilityLabel={declineLabel} onPress={onDecline}>
            <Text variant="bodyStrong" tone="textOnAccent">
              {declineLabel}
            </Text>
          </Pressable>
          <Pressable testID="incoming-call-accept" accessibilityLabel={acceptLabel} onPress={onAccept}>
            <Text variant="bodyStrong" tone="textOnAccent">
              {acceptLabel}
            </Text>
          </Pressable>
        </Stack>
      </Stack>
    </Box>
  );
}
