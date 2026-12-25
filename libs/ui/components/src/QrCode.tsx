import { useMemo } from 'react';
import QRCode from 'qrcode';
import Svg, { Path, Rect } from 'react-native-svg';
import { Box } from '@wisetalk/ui-primitives';
import { themes } from '@wisetalk/ui-tokens';

export interface QrCodeProps {
  value: string;
  size?: number;
  accessibilityLabel?: string;
  testID?: string;
}

const QUIET_ZONE = 2;

/**
 * Tokenized pure-SVG QR code matrix renderer (works identically on Web, iOS, and Android) (M9 S4).
 * Uses high-contrast light-surface / dark-module tokens so cameras can scan in both light and dark themes.
 */
export function QrCode({
  value,
  size = 220,
  accessibilityLabel = 'QR code',
  testID = 'qr-code',
}: QrCodeProps) {
  const { moduleCount, pathD } = useMemo(() => {
    const safeValue = value.length > 0 ? value : ' ';
    const qr = QRCode.create(safeValue, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const parts: string[] = [];
    for (let y = 0; y < count; y += 1) {
      for (let x = 0; x < count; x += 1) {
        if (qr.modules.get(y, x)) {
          parts.push(`M${x + QUIET_ZONE},${y + QUIET_ZONE}h1v1h-1z`);
        }
      }
    }
    return { moduleCount: count + QUIET_ZONE * 2, pathD: parts.join('') };
  }, [value]);

  return (
    <Box testID={testID} tone="surface" radius="md" padding="md" accessibilityLabel={accessibilityLabel}>
      <Svg width={size} height={size} viewBox={`0 0 ${moduleCount} ${moduleCount}`}>
        <Rect x={0} y={0} width={moduleCount} height={moduleCount} fill={themes.light.colors.surface} />
        <Path d={pathD} fill={themes.light.colors.textPrimary} />
      </Svg>
    </Box>
  );
}
