// Web fallback of the dev-only crypto self-test route: Expo Router needs a sibling without a
// platform extension. The self-test itself is `crypto-selftest.native.tsx` (iOS and Android).
export default function CryptoSelfTest() {
  return null;
}
