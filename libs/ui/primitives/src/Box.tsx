import type { SemanticColor, Theme } from '@wisetalk/ui-tokens';
import type { ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

export type SpacingToken = keyof Theme['spacing'];
export type RadiusToken = keyof Theme['radius'];

export interface BoxProps extends Omit<ViewProps, 'style' | 'children'> {
  /** Background color token. Transparent when omitted. */
  tone?: SemanticColor;
  padding?: SpacingToken;
  radius?: RadiusToken;
  /** Take the free space in a row and shrink to fit; no minimum width, so long text truncates or wraps. */
  grow?: boolean;
  /** Shrink to fit the row without taking free space. */
  shrink?: boolean;
  children?: ReactNode;
}

export function Box({ tone, padding, radius, grow, shrink, children, ...rest }: BoxProps) {
  return (
    <View {...rest} style={styles.box(tone, padding, radius, grow, shrink)}>
      {children}
    </View>
  );
}

export const growing = { flexGrow: 1, flexShrink: 1, minWidth: 0 } as const;
export const shrinking = { flexShrink: 1, minWidth: 0 } as const;

const styles = StyleSheet.create((theme) => ({
  box: (tone?: SemanticColor, padding?: SpacingToken, radius?: RadiusToken, grow?: boolean, shrink?: boolean) => ({
    backgroundColor: tone === undefined ? undefined : theme.colors[tone],
    padding: padding === undefined ? undefined : theme.spacing[padding],
    borderRadius: radius === undefined ? undefined : theme.radius[radius],
    ...(grow ? growing : shrink ? shrinking : {}),
  }),
}));
