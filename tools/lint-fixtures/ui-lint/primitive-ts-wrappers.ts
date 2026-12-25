import { StyleSheet } from 'react-native-unistyles';

export const styles = StyleSheet.create((theme) => ({
  asCast: { padding: 8 as number },
  nonNull: { fontSize: 14! },
  satisfies: { gap: 4 satisfies number },
  angle: { margin: <number>6 },
  colorCast: { backgroundColor: 'red' as string },
  nested: { paddingTop: (8 as number)! },
  clean: { padding: theme.spacing.md as number, marginTop: 0 as number },
}));
