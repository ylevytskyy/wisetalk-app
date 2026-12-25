import { StyleSheet as RNStyleSheet, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

export interface DividerProps {
  orientation?: 'horizontal' | 'vertical';
  testID?: string;
}

export function Divider({ orientation = 'horizontal', testID }: DividerProps) {
  return <View testID={testID} accessibilityRole="none" style={styles.divider(orientation)} />;
}

const styles = StyleSheet.create((theme) => ({
  divider: (orientation: 'horizontal' | 'vertical') => ({
    backgroundColor: theme.colors.border,
    alignSelf: 'stretch',
    height: orientation === 'horizontal' ? RNStyleSheet.hairlineWidth : undefined,
    width: orientation === 'vertical' ? RNStyleSheet.hairlineWidth : undefined,
  }),
}));
