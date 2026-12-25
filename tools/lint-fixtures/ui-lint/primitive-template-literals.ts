import { StyleSheet } from 'react-native-unistyles';

export const styles = StyleSheet.create((theme) => ({
  hex: { backgroundColor: `#ffffff` },
  named: { color: `red` },
  unit: { padding: `8px` },
  size: { fontSize: `14` },
  fn: { borderColor: `rgba(${0}, 0, 0, 0.5)` },
  cond: { gap: true ? `4px` : `0` },
  clean: { backgroundColor: theme.colors.surface, padding: `0`, color: `transparent`, width: `auto` },
}));
