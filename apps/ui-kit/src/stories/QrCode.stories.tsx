import { Stack } from '@wisetalk/ui-primitives';
import { QrCode } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Devices/QR Code',
  component: QrCode,
  args: {
    value: 'wisetalk://link?s=11111111-1111-4111-8111-111111111111&k=sample-secret&pk=sample-key',
    size: 200,
    accessibilityLabel: 'Device linking QR code',
  },
  decorators: [
    (Story) => (
      <Stack padding="lg" align="center">
        <Story />
      </Stack>
    ),
  ],
} satisfies Meta<typeof QrCode>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
