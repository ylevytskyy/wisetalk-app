/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
  // Unistyles mocks plus the real light/dark token themes (libs/ui/theme); Reanimated and Gesture Handler setup shared with
  // ui-primitives, whose barrel exports Sheet.
  setupFiles: ['<rootDir>/../../ui/theme/src/jest.setup.ts', '<rootDir>/../../ui/primitives/jest.setup.ts'],
  // Worklets' own resolver, so Reanimated loads its JS runtime under jest.
  resolver: require.resolve('react-native-worklets/jest/resolver'),
  // Source-consumed workspace libs: mirrors the tsconfig.base.json paths.
  moduleNameMapper: {
    '^lucide-react-native$': '<rootDir>/node_modules/lucide-react-native/dist/cjs/lucide-react-native.js',
    '^@wisetalk/ui-tokens$': '<rootDir>/../../ui/tokens/src/index.ts',
    '^@wisetalk/ui-theme$': '<rootDir>/../../ui/theme/src/index.ts',
    '^@wisetalk/ui-primitives$': '<rootDir>/../../ui/primitives/src/index.ts',
    '^@wisetalk/ui-components$': '<rootDir>/../../ui/components/src/index.ts',
    '^@wisetalk/client-api$': '<rootDir>/../../client/api/src/index.ts',
    '^@wisetalk/client-calls$': '<rootDir>/../../client/calls/src/index.ts',
    '^@wisetalk/client-realtime$': '<rootDir>/../../client/realtime/src/index.ts',
    '^@wisetalk/client-store$': '<rootDir>/../../client/store/src/index.ts',
    '^@wisetalk/client-crypto$': '<rootDir>/../../client/crypto/src/index.ts',
    '^@wisetalk/features-calls$': '<rootDir>/../../features/calls/src/index.ts',
    // The native module needs a native binary; jest gets a stub.
    '^@wisetalk/crypto-native$': '<rootDir>/../../client/crypto/jest.native-stub.js',
  },
};
