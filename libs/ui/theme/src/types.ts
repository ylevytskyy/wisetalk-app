import type { themes } from '@wisetalk/ui-tokens';

type AppThemes = typeof themes;

declare module 'react-native-unistyles' {
  // Types `theme` in every StyleSheet.create((theme) => ...) callback.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface UnistylesThemes extends AppThemes {}
}

export type { AppThemes };
