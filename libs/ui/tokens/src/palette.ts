// Raw color scale. Neutral and replaceable: a brand change is an edit here and in colors.ts only.
export const palette = {
  white: { 0: '#ffffff' },
  // 40 and 60 are black at that percent alpha (8-digit hex), for scrims.
  black: { 0: '#000000', 40: '#00000066', 60: '#00000099' },
  neutral: {
    50: '#fafafa',
    100: '#f4f4f5',
    200: '#e4e4e7',
    300: '#d4d4d8',
    400: '#a1a1aa',
    500: '#71717a',
    600: '#52525b',
    700: '#3f3f46',
    800: '#27272a',
    900: '#18181b',
    950: '#09090b',
  },
  blue: { 400: '#60a5fa', 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8' },
  red: { 500: '#ef4444', 600: '#dc2626' },
  green: { 500: '#22c55e', 600: '#16a34a', 700: '#15803d' },
} as const;

type Palette = typeof palette;

/** `group.shade`, for example `neutral.900`. Only keys that exist in the palette type-check. */
export type PaletteKey = {
  [G in keyof Palette]: `${G}.${keyof Palette[G] & (string | number)}`;
}[keyof Palette];
