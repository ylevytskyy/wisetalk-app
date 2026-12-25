import { setTheme, type ThemeName } from '@wisetalk/ui-theme';
import { type ReactElement, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

// The theme picked with the on-device toggle; it outlives a story so the next story opens in the same theme.
let chosen: ThemeName | undefined;

/** Test seam: forgets the toggled theme. */
export function resetThemeChoice(): void {
  chosen = undefined;
}

/**
 * Decorator: applies the `theme` global through @wisetalk/ui-theme and paints the theme background.
 * On native it adds a light/dark toggle (the web Storybook has the toolbar global instead).
 */
export function withTheme(Story: () => ReactElement, context: { globals: Record<string, unknown> }): ReactElement {
  const fromGlobal: ThemeName = context.globals.theme === 'dark' ? 'dark' : 'light';
  return <ThemeCanvas initial={chosen ?? fromGlobal} story={Story} />;
}

function ThemeCanvas({ initial, story: Story }: { initial: ThemeName; story: () => ReactElement }): ReactElement {
  const [name, setName] = useState<ThemeName>(initial);
  setTheme(name);
  const toggle = () => {
    chosen = name === 'dark' ? 'light' : 'dark';
    setName(chosen);
  };
  return (
    <View testID="story-canvas" style={styles.canvas}>
      {Platform.OS === 'web' ? null : (
        <Pressable testID="theme-toggle" accessibilityRole="button" accessibilityLabel="Switch theme" onPress={toggle} style={styles.toggle}>
          <Text style={styles.toggleLabel}>{name === 'dark' ? 'Dark' : 'Light'}</Text>
        </Pressable>
      )}
      <Story />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  canvas: { flex: 1, padding: theme.spacing.lg, backgroundColor: theme.colors.background },
  toggle: {
    alignSelf: 'flex-end',
    marginBottom: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.accent,
  },
  toggleLabel: { ...theme.typography.label, color: theme.colors.textOnAccent },
}));
