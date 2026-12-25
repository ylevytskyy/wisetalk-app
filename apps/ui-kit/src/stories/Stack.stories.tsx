import { Box, Stack, Text } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Stack',
  component: Stack,
  args: { gap: 'sm', direction: 'column' },
  render: (args) => (
    <Stack {...args}>
      {['One', 'Two', 'Three'].map((label) => (
        <Box key={label} tone="surfaceRaised" padding="md" radius="sm">
          <Text>{label}</Text>
        </Box>
      ))}
    </Stack>
  ),
} satisfies Meta<typeof Stack>;

export default meta;

export const Column: StoryObj<typeof meta> = {};

export const Row: StoryObj<typeof meta> = { args: { direction: 'row' } };
