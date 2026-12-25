import { Stack, Text } from '@wisetalk/ui-primitives';
import type { SemanticColor } from '@wisetalk/ui-tokens';

export type ReceiptState = 'sent' | 'delivered' | 'read' | 'failed';

export interface ReceiptTicksProps {
  state: ReceiptState;
  testID?: string;
}

interface Receipt {
  glyphs: readonly string[];
  tone: SemanticColor;
  label: string;
}

/** State to glyphs: one tick sent, two delivered, two in the accent token read, one danger mark failed. */
const receipts: Record<ReceiptState, Receipt> = {
  sent: { glyphs: ['✓'], tone: 'textMuted', label: 'Sent' },
  delivered: { glyphs: ['✓', '✓'], tone: 'textMuted', label: 'Delivered' },
  read: { glyphs: ['✓', '✓'], tone: 'accent', label: 'Read' },
  failed: { glyphs: ['!'], tone: 'danger', label: 'Failed to send' },
};

export function ReceiptTicks({ state, testID }: ReceiptTicksProps) {
  const { glyphs, tone, label } = receipts[state];
  return (
    <Stack testID={testID} direction="row" accessible accessibilityRole="image" accessibilityLabel={label}>
      {glyphs.map((glyph, index) => (
        <Text key={index} variant="caption" tone={tone}>
          {glyph}
        </Text>
      ))}
    </Stack>
  );
}
