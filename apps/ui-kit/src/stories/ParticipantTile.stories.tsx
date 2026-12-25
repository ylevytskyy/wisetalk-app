import { ParticipantTile } from '@wisetalk/ui-components';
import { Stack } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Calls/Participant Tile',
  component: ParticipantTile,
  args: { name: 'Ada Lovelace' },
} satisfies Meta<typeof ParticipantTile>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

/** Quiet, speaking and muted side by side. */
export const Statuses: StoryObj<typeof meta> = {
  render: () => (
    <Stack direction="row" gap="md">
      <ParticipantTile name="Ada Lovelace" />
      <ParticipantTile name="Grace Hopper" speaking />
      <ParticipantTile name="Alan Turing" muted />
    </Stack>
  ),
};
