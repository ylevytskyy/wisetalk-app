// Scales shared by both themes. Raw literals are allowed here and nowhere else in libs/ui.

export const spacing = {
  none: 0,
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

export const radius = {
  none: 0,
  sm: 4,
  md: 8,
  lg: 16,
  xl: 24,
  pill: 999,
} as const;

export interface TypographyVariant {
  fontSize: number;
  lineHeight: number;
  fontWeight: '400' | '500' | '600' | '700';
  letterSpacing: number;
}

// System font: no fontFamily, so each platform uses its default face.
export const typography = {
  title: { fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: 0 },
  heading: { fontSize: 20, lineHeight: 26, fontWeight: '600', letterSpacing: 0 },
  body: { fontSize: 16, lineHeight: 22, fontWeight: '400', letterSpacing: 0 },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: 0 },
  label: { fontSize: 14, lineHeight: 18, fontWeight: '500', letterSpacing: 0.1 },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '400', letterSpacing: 0.2 },
} as const satisfies Record<string, TypographyVariant>;

export const motion = {
  duration: { instant: 0, fast: 120, normal: 220, slow: 360 },
  // cubic-bezier control points [x1, y1, x2, y2]
  easing: {
    standard: [0.2, 0, 0, 1],
    accelerate: [0.3, 0, 1, 1],
    decelerate: [0, 0, 0, 1],
  },
} as const;
