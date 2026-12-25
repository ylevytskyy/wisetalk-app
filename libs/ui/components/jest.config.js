/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
  // Unistyles mocks plus the real light/dark token themes (libs/ui/theme).
  // Reanimated and Gesture Handler setup shared with ui-primitives: its barrel exports Sheet.
  setupFiles: ['<rootDir>/../theme/src/jest.setup.ts', '<rootDir>/../primitives/jest.setup.ts'],
  // Worklets' own resolver, so Reanimated loads its JS runtime under jest.
  resolver: require.resolve('react-native-worklets/jest/resolver'),
  // Source-consumed workspace libs: mirrors the tsconfig.base.json paths.
  moduleNameMapper: {
    '^@wisetalk/ui-tokens$': '<rootDir>/../tokens/src/index.ts',
    '^@wisetalk/ui-theme$': '<rootDir>/../theme/src/index.ts',
    '^@wisetalk/ui-primitives$': '<rootDir>/../primitives/src/index.ts',
  },
};
