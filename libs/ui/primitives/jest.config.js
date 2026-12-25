/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
  // Unistyles mocks plus the real light/dark token themes (libs/ui/theme).
  setupFiles: ['<rootDir>/../theme/src/jest.setup.ts', '<rootDir>/jest.setup.ts'],
  // Worklets' own resolver picks its JS (non-.native) runtime so Reanimated animates on the JS thread under jest.
  resolver: require.resolve('react-native-worklets/jest/resolver'),
  // Source-consumed workspace libs: mirrors the tsconfig.base.json paths.
  moduleNameMapper: {
    // jest-expo resolves the package's ESM build through the "react-native" condition and does not transform it; use the CJS build.
    '^lucide-react-native$': '<rootDir>/node_modules/lucide-react-native/dist/cjs/lucide-react-native.js',
    '^@wisetalk/ui-tokens$': '<rootDir>/../tokens/src/index.ts',
    '^@wisetalk/ui-theme$': '<rootDir>/../theme/src/index.ts',
    '^@wisetalk/ui-primitives$': '<rootDir>/../primitives/src/index.ts',
  },
};
