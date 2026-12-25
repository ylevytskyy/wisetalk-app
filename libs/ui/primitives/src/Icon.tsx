import type { SemanticColor } from '@wisetalk/ui-tokens';
import type { LucideIcon } from 'lucide-react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { SpacingToken } from './Box';

export type IconSize = Extract<SpacingToken, 'lg' | 'xl' | 'xxl'>;

export interface IconProps {
  /** A lucide glyph, for example `Check` from lucide-react-native. */
  icon: LucideIcon;
  size?: IconSize;
  tone?: SemanticColor;
  /** Spoken label. Without one the icon is decorative and hidden from accessibility. */
  accessibilityLabel?: string;
  testID?: string;
}

export function Icon({ icon: Glyph, size = 'xl', tone = 'textPrimary', accessibilityLabel, testID }: IconProps) {
  // SVG props take plain values, not style objects, so the tokens are read through the hook.
  const { theme } = useUnistyles();
  const dimension = theme.spacing[size];
  const labelled = accessibilityLabel !== undefined;
  return (
    <Glyph
      testID={testID}
      color={theme.colors[tone]}
      width={dimension}
      height={dimension}
      aria-hidden={!labelled}
      {...(labelled ? { accessible: true, accessibilityRole: 'image', accessibilityLabel } : {})}
    />
  );
}
