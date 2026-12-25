import { Box } from '@wisetalk/ui-primitives';
import type { SemanticColor } from '@wisetalk/ui-tokens';

const tone: SemanticColor = 'surfaceRaised';

export function Card() {
  return <Box tone={tone} />;
}
