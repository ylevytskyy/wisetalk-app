import { StyleSheet } from 'react-native-unistyles';

const n = 4;

export const styles = StyleSheet.create((theme) => ({
  interpolated: { padding: `${12}px` },
  folded: { backgroundColor: '#' + 'fff' },
  foldedNumber: { gap: 4 * 2 },
  scaled: { marginTop: n * 2 },
  foldedFont: { fontSize: `${14}` },
  tokenScaled: { padding: theme.spacing.md * 2, gap: theme.spacing.xs + theme.spacing.sm },
  zeroFolded: { margin: 0 * 4, padding: `${0}` },
  dynamic: { padding: `${theme.spacing.md}px`, backgroundColor: `${theme.colors.accent}` },
}));
