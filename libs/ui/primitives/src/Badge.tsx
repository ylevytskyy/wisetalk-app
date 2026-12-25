import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from './Text';

export type BadgeTone = 'accent' | 'danger' | 'success';

export interface BadgeProps {
  label: string;
  tone?: BadgeTone;
  testID?: string;
}

export function Badge({ label, tone = 'accent', testID }: BadgeProps) {
  return (
    <View testID={testID} style={styles.badge(tone)}>
      <Text variant="caption" tone="textOnAccent">
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  badge: (tone: BadgeTone) => ({
    alignSelf: 'flex-start',
    backgroundColor: theme.colors[tone],
    borderRadius: theme.radius.pill,
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.xxs,
  }),
}));
