import { palette, type PaletteKey } from './palette';

export const semanticColorNames = [
  'background',
  'surface',
  'surfaceRaised',
  'border',
  'textPrimary',
  'textSecondary',
  'textMuted',
  'textOnAccent',
  'accent',
  'accentPressed',
  'danger',
  'success',
  'scrim',
] as const;
export type SemanticColor = (typeof semanticColorNames)[number];

/** Semantic alias -> palette key, per theme. Both records must name every SemanticColor. */
export type ColorAliases = Record<SemanticColor, PaletteKey>;

export const lightAliases: ColorAliases = {
  background: 'neutral.50',
  surface: 'white.0',
  surfaceRaised: 'white.0',
  border: 'neutral.200',
  textPrimary: 'neutral.900',
  textSecondary: 'neutral.700',
  textMuted: 'neutral.600',
  textOnAccent: 'white.0',
  accent: 'blue.600',
  accentPressed: 'blue.700',
  danger: 'red.600',
  success: 'green.700',
  scrim: 'black.40',
};

export const darkAliases: ColorAliases = {
  background: 'neutral.950',
  surface: 'neutral.900',
  surfaceRaised: 'neutral.800',
  border: 'neutral.700',
  textPrimary: 'neutral.50',
  textSecondary: 'neutral.300',
  textMuted: 'neutral.400',
  textOnAccent: 'neutral.950',
  accent: 'blue.400',
  accentPressed: 'blue.500',
  danger: 'red.500',
  success: 'green.500',
  scrim: 'black.60',
};

export function resolveColor(key: PaletteKey): string {
  const [group, shade] = key.split('.') as [keyof typeof palette, string];
  const value = (palette[group] as Record<string, string> | undefined)?.[shade];
  if (value === undefined) {
    throw new Error(`Unknown palette key: ${key}`);
  }
  return value;
}

export function resolveAliases(aliases: ColorAliases): Record<SemanticColor, string> {
  return Object.fromEntries(Object.entries(aliases).map(([name, key]) => [name, resolveColor(key)])) as Record<
    SemanticColor,
    string
  >;
}
