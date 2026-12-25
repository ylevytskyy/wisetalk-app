import type { SemanticColor, Theme } from '@wisetalk/ui-tokens';
import type { ReactNode } from 'react';
import { Text as RNText, type TextProps as RNTextProps } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

export type TextVariant = keyof Theme['typography'];

export interface TextProps extends Omit<RNTextProps, 'style' | 'children'> {
  variant?: TextVariant;
  /** Semantic text color. */
  tone?: SemanticColor;
  children?: ReactNode;
}

export function Text({ variant = 'body', tone = 'textPrimary', children, ...rest }: TextProps) {
  return (
    <RNText {...rest} style={styles.text(variant, tone)}>
      {children}
    </RNText>
  );
}

const styles = StyleSheet.create((theme) => ({
  text: (variant: TextVariant, tone: SemanticColor) => {
    const type = theme.typography[variant];
    return {
      color: theme.colors[tone],
      fontSize: type.fontSize,
      lineHeight: type.lineHeight,
      fontWeight: type.fontWeight,
      letterSpacing: type.letterSpacing,
    };
  },
}));
