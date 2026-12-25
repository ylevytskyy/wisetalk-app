import { darkAliases, lightAliases, resolveAliases, type SemanticColor } from './colors';
import { darkElevation, lightElevation, type ElevationScale } from './elevation';
import { motion, radius, spacing, typography } from './scales';

export interface Theme {
  colors: Record<SemanticColor, string>;
  spacing: typeof spacing;
  typography: typeof typography;
  radius: typeof radius;
  elevation: ElevationScale;
  motion: typeof motion;
}

const light: Theme = {
  colors: resolveAliases(lightAliases),
  spacing,
  typography,
  radius,
  elevation: lightElevation,
  motion,
};

const dark: Theme = {
  colors: resolveAliases(darkAliases),
  spacing,
  typography,
  radius,
  elevation: darkElevation,
  motion,
};

export const themes = { light, dark } as const;

export type ThemeName = keyof typeof themes;
export { palette } from './palette';
export type { PaletteKey } from './palette';
export { semanticColorNames, resolveColor, lightAliases, darkAliases } from './colors';
export type { SemanticColor, ColorAliases } from './colors';
