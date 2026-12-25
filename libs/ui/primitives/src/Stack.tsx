import type { SemanticColor } from '@wisetalk/ui-tokens';
import type { ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { growing, shrinking, type RadiusToken, type SpacingToken } from './Box';

export interface StackProps extends Omit<ViewProps, 'style' | 'children'> {
  direction?: 'row' | 'column';
  /** Space between children. */
  gap?: SpacingToken;
  padding?: SpacingToken;
  tone?: SemanticColor;
  radius?: RadiusToken;
  align?: 'flex-start' | 'center' | 'flex-end' | 'stretch';
  justify?: 'flex-start' | 'center' | 'flex-end' | 'space-between';
  /** Take the free space in a row and shrink to fit; no minimum width, so long text truncates or wraps. */
  grow?: boolean;
  /** Shrink to fit the row without taking free space. */
  shrink?: boolean;
  children?: ReactNode;
}

export function Stack({ direction = 'column', gap, padding, tone, radius, align, justify, grow, shrink, children, ...rest }: StackProps) {
  return (
    <View {...rest} style={styles.stack(direction, gap, padding, tone, radius, align, justify, grow, shrink)}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: (
    direction: 'row' | 'column',
    gap?: SpacingToken,
    padding?: SpacingToken,
    tone?: SemanticColor,
    radius?: RadiusToken,
    align?: StackProps['align'],
    justify?: StackProps['justify'],
    grow?: boolean,
    shrink?: boolean,
  ) => ({
    flexDirection: direction,
    gap: gap === undefined ? undefined : theme.spacing[gap],
    padding: padding === undefined ? undefined : theme.spacing[padding],
    backgroundColor: tone === undefined ? undefined : theme.colors[tone],
    borderRadius: radius === undefined ? undefined : theme.radius[radius],
    alignItems: align,
    justifyContent: justify,
    ...(grow ? growing : shrink ? shrinking : {}),
  }),
}));
