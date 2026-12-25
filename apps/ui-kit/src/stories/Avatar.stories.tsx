import { Avatar, Stack } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Avatar',
  component: Avatar,
  args: { name: 'Ada Lovelace', size: 'md' },
} satisfies Meta<typeof Avatar>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

export const Sizes: StoryObj<typeof meta> = {
  render: () => (
    <Stack direction="row" gap="md" align="center">
      <Avatar name="Ada Lovelace" size="sm" />
      <Avatar name="Grace Hopper" size="md" />
      <Avatar name="Alan Turing" size="lg" />
    </Stack>
  ),
};
