import { themes, type ThemeName } from '@wisetalk/ui-tokens';
import { StyleSheet, UnistylesRuntime } from 'react-native-unistyles';

import './types';

export type { ThemeName };

/** Call once, before the first StyleSheet.create, from the app entry. */
export function registerThemes(): void {
  StyleSheet.configure({
    themes,
    settings: { initialTheme: 'light' },
  });
}

export function setTheme(name: ThemeName): void {
  UnistylesRuntime.setTheme(name);
}
