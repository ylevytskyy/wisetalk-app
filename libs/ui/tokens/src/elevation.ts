export interface ElevationLevel {
  shadowColor: string;
  shadowOpacity: number;
  shadowRadius: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  /** Android elevation in dp. */
  elevation: number;
}

export type ElevationScale = Record<'none' | 'low' | 'medium' | 'high', ElevationLevel>;

const level = (opacity: number, radius: number, offsetY: number, elevation: number): ElevationLevel => ({
  shadowColor: '#000000',
  shadowOpacity: opacity,
  shadowRadius: radius,
  shadowOffsetX: 0,
  shadowOffsetY: offsetY,
  elevation,
});

export const lightElevation: ElevationScale = {
  none: level(0, 0, 0, 0),
  low: level(0.08, 2, 1, 1),
  medium: level(0.12, 8, 4, 4),
  high: level(0.18, 16, 8, 8),
};

// Shadows read weaker on dark surfaces, so the opacity is higher.
export const darkElevation: ElevationScale = {
  none: level(0, 0, 0, 0),
  low: level(0.3, 2, 1, 1),
  medium: level(0.4, 8, 4, 4),
  high: level(0.5, 16, 8, 8),
};
