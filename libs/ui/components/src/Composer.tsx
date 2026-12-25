import { Input, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import type { ReactNode } from 'react';

export interface ComposerProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  placeholder?: string;
  disabled?: boolean;
  /** Spoken label of the text field. */
  inputLabel?: string;
  /** Text and spoken label of the send button. */
  sendLabel?: string;
  /** Optional leading action slot (e.g. attach/voice buttons) rendered before the text field. */
  leadingSlot?: ReactNode;
  testID?: string;
}

/** Message field plus Send. Send stays off while the text is blank. */
export function Composer({
  value,
  onChangeText,
  onSend,
  placeholder,
  disabled = false,
  inputLabel = 'Message',
  sendLabel = 'Send',
  leadingSlot,
  testID,
}: ComposerProps) {
  const canSend = !disabled && value.trim().length > 0;
  return (
    <Stack testID={testID} direction="row" align="center" gap="sm" padding="md" tone="surface">
      {leadingSlot}
      <Input
        value={value}
        onChangeText={onChangeText}
        accessibilityLabel={inputLabel}
        grow
        placeholder={placeholder}
        disabled={disabled}
      />
      <Pressable accessibilityLabel={sendLabel} disabled={!canSend} onPress={onSend}>
        <Text variant="bodyStrong" tone="textOnAccent">
          {sendLabel}
        </Text>
      </Pressable>
    </Stack>
  );
}
