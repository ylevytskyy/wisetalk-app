import { Text, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

/** Placeholder component: a block filled with the primary (accent) token, so a token change shows in snapshots. */
export function Swatch({ label }: { label: string }) {
  return (
    <View testID="swatch" style={styles.swatch}>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  swatch: {
    padding: theme.spacing.lg,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.accent,
  },
  label: { ...theme.typography.label, color: theme.colors.textOnAccent },
}));
