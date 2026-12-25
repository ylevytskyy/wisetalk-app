/** @type {import('jest').Config} */
module.exports = {
  projects: [
    {
      displayName: 'app',
      preset: 'jest-expo',
      testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
      // Unistyles mocks plus the real light/dark token themes (libs/ui/theme).
      // Plus the shared Reanimated/Gesture Handler setup: stories and tests may import the primitives barrel.
      setupFiles: ['<rootDir>/../../libs/ui/theme/src/jest.setup.ts', '<rootDir>/../../libs/ui/primitives/jest.setup.ts'],
      resolver: require.resolve('react-native-worklets/jest/resolver'),
      // Source-consumed workspace libs: mirrors the tsconfig paths.
      moduleNameMapper: {
        '^@wisetalk/ui-tokens$': '<rootDir>/../../libs/ui/tokens/src/index.ts',
        '^@wisetalk/ui-theme$': '<rootDir>/../../libs/ui/theme/src/index.ts',
        '^@wisetalk/ui-primitives$': '<rootDir>/../../libs/ui/primitives/src/index.ts',
        '^@wisetalk/ui-components$': '<rootDir>/../../libs/ui/components/src/index.ts',
      },
    },
    {
      // Build scripts and Storybook config checks are Node code; no React Native runtime.
      displayName: 'scripts',
      testEnvironment: 'node',
      transform: {},
      testMatch: ['<rootDir>/scripts/**/*.test.js'],
    },
  ],
};
