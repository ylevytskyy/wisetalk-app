import { setTheme } from '@wisetalk/ui-theme';
import { StatusBar } from 'expo-status-bar';
import { Pressable, Text, View } from 'react-native';
import { StyleSheet, UnistylesRuntime } from 'react-native-unistyles';

export default function Index() {
  return (
    <View testID="themed-root" style={styles.container}>
      <Text testID="themed-title" style={styles.title}>
        WiseTalk
      </Text>
      <Pressable
        testID="theme-toggle"
        accessibilityRole="button"
        accessibilityLabel="Switch theme"
        style={styles.toggle}
        onPress={() => setTheme(UnistylesRuntime.themeName === 'dark' ? 'light' : 'dark')}
      >
        <Text style={styles.toggleLabel}>Switch theme</Text>
      </Pressable>
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.lg,
    backgroundColor: theme.colors.background,
  },
  title: { ...theme.typography.title, color: theme.colors.textPrimary },
  toggle: {
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.accent,
  },
  toggleLabel: { ...theme.typography.label, color: theme.colors.textOnAccent },
}));
