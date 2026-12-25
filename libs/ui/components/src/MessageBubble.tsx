import { Stack, Text } from '@wisetalk/ui-primitives';
import type { SemanticColor } from '@wisetalk/ui-tokens';
import type { ReactNode } from 'react';

import { ReceiptTicks, type ReceiptState } from './ReceiptTicks';

export type MessageDirection = 'incoming' | 'outgoing';

export interface MessageBubbleProps {
  direction: MessageDirection;
  text: string;
  /** Display time, already formatted. */
  time?: string;
  /** Delivery state; shown for outgoing messages only. */
  receipt?: ReceiptState;
  /** Optional media attachment rendered above the message text inside the bubble. */
  attachmentSlot?: ReactNode;
  testID?: string;
}

const fill: Record<MessageDirection, SemanticColor> = { incoming: 'surfaceRaised', outgoing: 'accent' };
const ink: Record<MessageDirection, SemanticColor> = { incoming: 'textPrimary', outgoing: 'textOnAccent' };

export function MessageBubble({ direction, text, time, receipt, attachmentSlot, testID }: MessageBubbleProps) {
  const outgoing = direction === 'outgoing';
  const showReceipt = outgoing && receipt !== undefined;
  const showText = attachmentSlot === undefined || text.length > 0;
  return (
    <Stack
      testID={testID === undefined ? undefined : `${testID}-column`}
      shrink
      gap="xxs"
      align={outgoing ? 'flex-end' : 'flex-start'}
    >
      <Stack
        testID={testID}
        tone={fill[direction]}
        radius="lg"
        padding="md"
        gap={attachmentSlot !== undefined && showText ? 'xs' : undefined}
      >
        {attachmentSlot}
        {showText ? <Text tone={ink[direction]}>{text}</Text> : null}
      </Stack>
      {time !== undefined || showReceipt ? (
        <Stack direction="row" gap="xs" align="center">
          {time !== undefined ? (
            <Text variant="caption" tone="textMuted">
              {time}
            </Text>
          ) : null}
          {showReceipt ? <ReceiptTicks state={receipt} /> : null}
        </Stack>
      ) : null}
    </Stack>
  );
}
