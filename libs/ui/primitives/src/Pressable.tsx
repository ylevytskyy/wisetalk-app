import type { ReactNode } from 'react';
import { Pressable as RNPressable } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

export type PressableTone = 'accent' | 'danger' | 'plain';

export interface PressableProps {
  /** accent (default) and danger are filled; plain has no fill and shows a subtle surface when pressed or selected. */
  tone?: PressableTone;
  onPress?: () => void;
  disabled?: boolean;
  /** Toggled-on state, for example an active mute button. Exposed as accessibilityState.selected. */
  selected?: boolean;
  /** Work in progress. Exposed as accessibilityState.busy; presses are ignored but the look stays idle. */
  busy?: boolean;
  /** Fill the parent's width with content aligned to the start and no minimum width, so children can truncate. */
  stretch?: boolean;
  accessibilityLabel?: string;
  children?: ReactNode;
  testID?: string;
}

/**
 * Touchable base. Filled tones show accent or danger at rest and accentPressed while pressed (danger has no pressed token);
 * a selected toggle takes the textPrimary surface and the pill radius, and textSecondary while also pressed.
 * Disabled uses the border color on filled tones and no fill on plain.
 */
export function Pressable({
  tone = 'accent',
  onPress,
  disabled = false,
  selected = false,
  busy = false,
  stretch = false,
  accessibilityLabel,
  children,
  testID,
}: PressableProps) {
  return (
    <RNPressable
      testID={testID}
      onPress={busy ? undefined : onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected, busy }}
      style={({ pressed }) => styles.container(tone, disabled, pressed, selected, stretch)}
    >
      {children}
    </RNPressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: (tone: PressableTone, disabled: boolean, pressed: boolean, selected: boolean, stretch: boolean) => {
    const filled = tone !== 'plain';
    const fill = {
      accent: { rest: theme.colors.accent, pressed: theme.colors.accentPressed },
      danger: { rest: theme.colors.danger, pressed: theme.colors.danger },
      plain: { rest: 'transparent', pressed: theme.colors.border },
    }[tone];
    const selectedFill =
      tone === 'plain'
        ? { rest: theme.colors.surfaceRaised, pressed: theme.colors.border }
        : { rest: theme.colors.textPrimary, pressed: theme.colors.textSecondary };
    const surface = disabled
      ? filled
        ? theme.colors.border
        : 'transparent'
      : selected
        ? pressed
          ? selectedFill.pressed
          : selectedFill.rest
        : pressed
          ? fill.pressed
          : fill.rest;
    return {
      backgroundColor: surface,
      minHeight: theme.spacing.xxxl,
      minWidth: stretch ? 0 : theme.spacing.xxxl,
      paddingHorizontal: filled ? theme.spacing.lg : theme.spacing.none,
      paddingVertical: filled ? theme.spacing.sm : theme.spacing.none,
      // Selected is also a shape cue (pill), so the state does not rely on color alone.
      borderRadius: selected ? theme.radius.pill : theme.radius.md,
      alignItems: stretch ? 'stretch' : 'center',
      justifyContent: stretch ? 'flex-start' : 'center',
      alignSelf: stretch ? 'stretch' : undefined,
    };
  },
}));
