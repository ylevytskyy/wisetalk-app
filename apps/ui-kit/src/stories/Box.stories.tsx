import { Box, Text } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Box',
  component: Box,
  args: { tone: 'surfaceRaised', padding: 'lg', radius: 'md' },
  render: (args) => (
    <Box {...args}>
      <Text>Box on the surfaceRaised token</Text>
    </Box>
  ),
} satisfies Meta<typeof Box>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
