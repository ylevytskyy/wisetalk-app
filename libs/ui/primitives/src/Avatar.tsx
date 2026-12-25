import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from './Text';

export type AvatarSize = 'sm' | 'md' | 'lg';

export interface AvatarProps {
  name: string;
  size?: AvatarSize;
  /** Hide from accessibility when the name is already read next to it, so it is not announced twice. */
  decorative?: boolean;
  testID?: string;
}

const initials = (name: string): string =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join('');

export function Avatar({ name, size = 'md', decorative = false, testID }: AvatarProps) {
  return (
    <View
      testID={testID}
      style={styles.avatar(size)}
      {...(decorative
        ? { accessible: false, 'aria-hidden': true, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const }
        : { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: name })}
    >
      <Text variant={size === 'lg' ? 'heading' : 'caption'} tone="textOnAccent">
        {initials(name)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const dimension = { sm: theme.spacing.xl, md: theme.spacing.xxl, lg: theme.spacing.xxxl };
  return {
    avatar: (size: AvatarSize) => ({
      width: dimension[size],
      height: dimension[size],
      borderRadius: theme.radius.pill,
      backgroundColor: theme.colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    }),
  };
});
