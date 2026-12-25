import { Stack, Text } from '@wisetalk/ui-primitives';
import { ReceiptTicks } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Chat/Receipt Ticks',
  component: ReceiptTicks,
  args: { state: 'read' },
} satisfies Meta<typeof ReceiptTicks>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

/** Every delivery state: sent, delivered and read differ by tick count and color; failed is a danger mark. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="md" padding="lg">
      {(['sent', 'delivered', 'read', 'failed'] as const).map((state) => (
        <Stack key={state} direction="row" gap="md" align="center">
          <ReceiptTicks state={state} />
          <Text variant="label">{state}</Text>
        </Stack>
      ))}
    </Stack>
  ),
};
