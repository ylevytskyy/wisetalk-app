import { useState } from 'react';
import { StyleSheet as RNStyleSheet, TextInput, type TextInputProps } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { growing } from './Box';

/** Native text field props that are passed through unchanged. */
type FieldProps = Pick<
  TextInputProps,
  'keyboardType' | 'inputMode' | 'maxLength' | 'secureTextEntry' | 'autoComplete' | 'textContentType' | 'autoFocus' | 'returnKeyType' | 'onSubmitEditing'
>;

export interface InputProps extends FieldProps {
  value: string;
  onChangeText: (text: string) => void;
  /** Required: a text field without a name is unusable with a screen reader. */
  accessibilityLabel: string;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  disabled?: boolean;
  /** Take the free space in a row and shrink to fit. */
  grow?: boolean;
  testID?: string;
}

/** Single-line text field: border color marks focus, `disabled` makes it read-only and announces it. */
export function Input({
  value,
  onChangeText,
  accessibilityLabel,
  onFocus,
  onBlur,
  placeholder,
  disabled = false,
  grow = false,
  testID,
  ...fieldProps
}: InputProps) {
  const [focused, setFocused] = useState(false);
  const { theme } = useUnistyles();
  return (
    <TextInput
      {...fieldProps}
      testID={testID}
      value={value}
      onChangeText={onChangeText}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => {
        setFocused(false);
        onBlur?.();
      }}
      placeholder={placeholder}
      placeholderTextColor={theme.colors.textMuted}
      editable={!disabled}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      style={styles.field(focused, disabled, grow)}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  field: (focused: boolean, disabled: boolean, grow: boolean) => ({
    backgroundColor: theme.colors.surface,
    color: disabled ? theme.colors.textMuted : theme.colors.textPrimary,
    borderColor: focused ? theme.colors.accent : theme.colors.border,
    borderWidth: RNStyleSheet.hairlineWidth,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    minHeight: theme.spacing.xxxl,
    fontSize: theme.typography.body.fontSize,
    lineHeight: theme.typography.body.lineHeight,
    ...(grow ? growing : {}),
  }),
}));
