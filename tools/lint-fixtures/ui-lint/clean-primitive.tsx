import type { SemanticColor } from '@wisetalk/ui-tokens';
import { Text, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

export function Badge({ tone }: { tone: SemanticColor }) {
  return (
    <View style={styles.badge(tone)}>
      <Text style={styles.label}>Badge</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  badge: (tone: SemanticColor) => ({
    backgroundColor: theme.colors[tone],
    padding: theme.spacing.sm,
    marginTop: 0,
    gap: theme.spacing.xs,
    borderRadius: theme.radius.pill,
    borderColor: 'transparent',
    width: 'auto',
    flex: 1,
    opacity: 0.5,
  }),
  label: { ...theme.typography.label, fontSize: theme.typography.caption.fontSize },
}));
