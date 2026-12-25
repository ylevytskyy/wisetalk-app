import { Icon, Stack } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';
import { Check, MessageCircle, Phone } from 'lucide-react-native';

const meta = {
  title: 'Primitives/Icon',
  component: Icon,
  args: { icon: Check, size: 'xl', tone: 'textPrimary' },
} satisfies Meta<typeof Icon>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

export const TonesAndSizes: StoryObj<typeof meta> = {
  render: () => (
    <Stack direction="row" gap="lg" align="center">
      <Icon icon={Check} size="lg" tone="success" />
      <Icon icon={MessageCircle} size="xl" tone="accent" />
      <Icon icon={Phone} size="xxl" tone="danger" />
    </Stack>
  ),
};
