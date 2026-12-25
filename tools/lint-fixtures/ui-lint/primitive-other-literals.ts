import { StyleSheet } from 'react-native-unistyles';

export const styles = StyleSheet.create(() => ({
  named: { color: 'red' },
  functional: { borderColor: 'rgba(0, 0, 0, 0.5)' },
  negative: { marginTop: -8 },
  unit: { paddingHorizontal: '8px' },
  conditional: { gap: true ? 4 : 0 },
}));
