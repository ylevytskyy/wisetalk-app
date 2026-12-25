import { Stack } from '@wisetalk/ui-primitives';
import { DeviceListItem } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Devices/Device List Item',
  component: DeviceListItem,
  args: {
    name: 'Chrome on macOS',
    roleLabel: 'Linked',
    subtitle: 'Linked Dec 1, 2026',
    unlinkLabel: 'Unlink',
    onUnlink: () => undefined,
  },
  decorators: [
    (Story) => (
      <Stack padding="lg">
        <Story />
      </Stack>
    ),
  ],
} satisfies Meta<typeof DeviceListItem>;

export default meta;

export const Linked: StoryObj<typeof meta> = {};

export const PrimaryCurrent: StoryObj<typeof meta> = {
  args: {
    name: 'iPhone 16 Pro',
    roleLabel: 'Primary',
    currentLabel: 'This device',
    unlinkLabel: undefined,
    onUnlink: undefined,
  },
};
