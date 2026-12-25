import { Stack } from '@wisetalk/ui-primitives';
import { ParticipantGrid } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Calls/Participant Grid',
  component: ParticipantGrid,
  args: {
    participants: [
      { id: 'p1', name: 'Alice', speaking: true, hasVideo: true },
      { id: 'p2', name: 'Bob', muted: true, hasVideo: true },
      { id: 'p3', name: 'Charlie', hasVideo: true },
      { id: 'p4', name: 'Dave', hasVideo: false },
    ],
    rosterLabel: '4 participants',
  },
  decorators: [
    (Story) => (
      <Stack padding="lg">
        <Story />
      </Stack>
    ),
  ],
} satisfies Meta<typeof ParticipantGrid>;

export default meta;

export const FourParticipants: StoryObj<typeof meta> = {};

export const TwelveCappedAtEight: StoryObj<typeof meta> = {
  args: {
    participants: Array.from({ length: 12 }, (_, i) => ({
      id: `p-${i + 1}`,
      name: `Member ${i + 1}`,
      speaking: i === 9 || i === 10,
      hasVideo: i < 10,
      muted: i % 3 === 0,
    })),
    rosterLabel: '12 participants (+4)',
  },
};
