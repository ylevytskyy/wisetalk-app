import { Stack, Text } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Primitives/Text',
  component: Text,
  args: { variant: 'body', tone: 'textPrimary', children: 'The quick brown fox' },
} satisfies Meta<typeof Text>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

export const Variants: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="sm">
      <Text variant="title">Title</Text>
      <Text variant="heading">Heading</Text>
      <Text variant="body">Body</Text>
      <Text variant="bodyStrong">Body strong</Text>
      <Text variant="label" tone="textSecondary">
        Label
      </Text>
      <Text variant="caption" tone="textMuted">
        Caption
      </Text>
    </Stack>
  ),
};
