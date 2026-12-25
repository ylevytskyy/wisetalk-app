import { Badge, Stack } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Badge',
  component: Badge,
  args: { label: 'New', tone: 'accent' },
} satisfies Meta<typeof Badge>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

export const Tones: StoryObj<typeof meta> = {
  render: () => (
    <Stack direction="row" gap="sm">
      <Badge label="New" tone="accent" />
      <Badge label="3" tone="danger" />
      <Badge label="Online" tone="success" />
    </Stack>
  ),
};
