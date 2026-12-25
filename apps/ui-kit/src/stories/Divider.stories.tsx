import { Divider, Stack, Text } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Divider',
  component: Divider,
  render: (args) => (
    <Stack gap="md">
      <Text>Above</Text>
      <Divider {...args} />
      <Text>Below</Text>
    </Stack>
  ),
} satisfies Meta<typeof Divider>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
