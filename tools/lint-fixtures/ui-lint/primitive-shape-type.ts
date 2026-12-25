import { StyleSheet } from 'react-native-unistyles';

const r = 8;

export const styles = StyleSheet.create((theme) => ({
  radius: { borderRadius: 8 },
  corner: { borderTopLeftRadius: 4 },
  logicalCorner: { borderEndStartRadius: 4 },
  pill: { borderRadius: 9999 },
  lineHeight: { lineHeight: 20 },
  letterSpacing: { letterSpacing: 0.5 },
  unit: { lineHeight: '20px', borderRadius: `${8}px` },
  folded: { borderBottomRightRadius: 4 * 2, lineHeight: 10 + 10 },
  scaled: { borderRadius: r * 2 },
  conditional: { letterSpacing: r ? 0.5 : 1 },
  wrapped: { borderRadius: 8 as number, lineHeight: 20!, letterSpacing: <number>0.5 },
  negative: { letterSpacing: -0.5 },
}));
