import { Sheet } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

const styles = StyleSheet.create((theme) => ({
  stage: { height: theme.spacing.xxxl * 6, overflow: 'hidden', borderRadius: theme.radius.md, backgroundColor: theme.colors.background },
  body: { ...theme.typography.body, color: theme.colors.textPrimary, paddingVertical: theme.spacing.lg },
}));

const meta = {
  title: 'Primitives/Sheet',
  component: Sheet,
  // Sheet fills its parent, so the story gives it a fixed-height stage that fits the snapshot viewport.
  decorators: [
    (Story: () => ReactElement) => (
      <View style={styles.stage}>
        <Story />
      </View>
    ),
  ],
  args: {
    visible: true,
    onClose: () => {},
    accessibilityLabel: 'Options',
    children: <Text style={styles.body}>Sheet content</Text>,
  },
} satisfies Meta<typeof Sheet>;

export default meta;

export const Open: StoryObj<typeof meta> = {};
