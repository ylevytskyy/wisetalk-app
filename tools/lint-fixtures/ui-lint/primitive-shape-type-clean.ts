import { StyleSheet } from 'react-native-unistyles';

export const styles = StyleSheet.create((theme) => ({
  radius: { borderRadius: theme.radius.md },
  corner: { borderTopLeftRadius: theme.radius.lg, borderTopRightRadius: theme.radius.lg },
  pill: { borderRadius: theme.radius.pill },
  scaled: { borderRadius: theme.radius.md * 2, lineHeight: theme.typography.body.lineHeight + 2 },
  type: { ...theme.typography.label, letterSpacing: theme.typography.caption.letterSpacing },
  lineHeight: { lineHeight: theme.typography.body.lineHeight, letterSpacing: theme.typography.label.letterSpacing },
  zero: { borderRadius: 0, borderTopLeftRadius: 0, lineHeight: 0, letterSpacing: 0, borderWidth: 1, width: 40, height: 40 },
}));
