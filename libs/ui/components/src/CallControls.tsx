import { Pressable, Stack, Text } from '@wisetalk/ui-primitives';

export interface CallControlsLabels {
  mute?: string;
  camera?: string;
  speaker?: string;
  flipCamera?: string;
  end?: string;
}

export interface CallControlsProps {
  muted: boolean;
  onToggleMute: () => void;
  cameraOff: boolean;
  onToggleCamera: () => void;
  onEnd: () => void;
  speakerOn?: boolean;
  onToggleSpeaker?: () => void;
  onFlipCamera?: () => void;
  labels?: CallControlsLabels;
}

/**
 * Row of call buttons. Toggles are controlled: the caller owns the flag and the button exposes it as selected.
 * Label and text stay fixed; the state is accessibilityState.selected plus the selected look.
 */
export function CallControls({
  muted,
  onToggleMute,
  cameraOff,
  onToggleCamera,
  onEnd,
  speakerOn = false,
  onToggleSpeaker,
  onFlipCamera,
  labels,
}: CallControlsProps) {
  const muteLabel = labels?.mute ?? 'Mute';
  const cameraLabel = labels?.camera ?? 'Camera';
  const speakerLabel = labels?.speaker ?? 'Speaker';
  const flipCameraLabel = labels?.flipCamera ?? 'Flip';
  const endLabel = labels?.end ?? 'End call';

  return (
    <Stack direction="row" gap="md" justify="center">
      <Pressable testID="call-mute" accessibilityLabel={muteLabel} selected={muted} onPress={onToggleMute}>
        <Text variant="bodyStrong" tone="textOnAccent">
          {muteLabel}
        </Text>
      </Pressable>
      <Pressable testID="call-camera" accessibilityLabel={cameraLabel} selected={cameraOff} onPress={onToggleCamera}>
        <Text variant="bodyStrong" tone="textOnAccent">
          {cameraLabel}
        </Text>
      </Pressable>
      {onToggleSpeaker !== undefined ? (
        <Pressable
          testID="call-speaker"
          accessibilityLabel={speakerLabel}
          selected={speakerOn}
          onPress={onToggleSpeaker}
        >
          <Text variant="bodyStrong" tone="textOnAccent">
            {speakerLabel}
          </Text>
        </Pressable>
      ) : null}
      {onFlipCamera !== undefined ? (
        <Pressable testID="call-flip-camera" accessibilityLabel={flipCameraLabel} onPress={onFlipCamera}>
          <Text variant="bodyStrong" tone="textOnAccent">
            {flipCameraLabel}
          </Text>
        </Pressable>
      ) : null}
      <Pressable testID="call-end" tone="danger" accessibilityLabel={endLabel} onPress={onEnd}>
        <Text variant="bodyStrong" tone="textOnAccent">
          {endLabel}
        </Text>
      </Pressable>
    </Stack>
  );
}
