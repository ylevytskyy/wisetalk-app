import { Pressable } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';
import { Text, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

const meta = {
  title: 'Primitives/Pressable',
  component: Pressable,
  args: { accessibilityLabel: 'Send', children: <Label text="Send" /> },
} satisfies Meta<typeof Pressable>;

export default meta;

function Label({ text }: { text: string }) {
  return <Text style={styles.label}>{text}</Text>;
}

export const Default: StoryObj<typeof meta> = {};

/** The disabled look: the border color replaces the accent surface, and presses are ignored. */
export const Disabled: StoryObj<typeof meta> = { args: { disabled: true } };

/** The toggled-on look: the textPrimary surface, with accessibilityState.selected set. */
export const Selected: StoryObj<typeof meta> = { args: { selected: true } };

/** The three tones side by side: accent (default), danger and plain (no fill, subtle surface when pressed). */
export const Tones: StoryObj<typeof meta> = {
  render: () => (
    <View style={styles.row}>
      <Pressable accessibilityLabel="Accept">
        <Label text="Accept" />
      </Pressable>
      <Pressable tone="danger" accessibilityLabel="Decline">
        <Label text="Decline" />
      </Pressable>
      <Pressable tone="plain" accessibilityLabel="Back">
        <PlainLabel text="Back" />
      </Pressable>
    </View>
  ),
};

/** Selected toggles are pill-shaped as well as recolored, so the state is not color alone. */
export const SelectedTones: StoryObj<typeof meta> = {
  render: () => (
    <View style={styles.row}>
      <Pressable selected accessibilityLabel="Mute">
        <Label text="Mute" />
      </Pressable>
      <Pressable tone="plain" selected accessibilityLabel="Speaker">
        <PlainLabel text="Speaker" />
      </Pressable>
    </View>
  ),
};

function PlainLabel({ text }: { text: string }) {
  return <Text style={styles.plainLabel}>{text}</Text>;
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: 'row', gap: theme.spacing.md, alignItems: 'center' },
  plainLabel: { ...theme.typography.bodyStrong, color: theme.colors.textPrimary },
  label: { ...theme.typography.bodyStrong, color: theme.colors.textOnAccent },
}));
