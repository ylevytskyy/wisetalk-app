/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
  setupFiles: ['<rootDir>/../../ui/theme/src/jest.setup.ts', '<rootDir>/../../ui/primitives/jest.setup.ts'],
  resolver: require.resolve('react-native-worklets/jest/resolver'),
  moduleNameMapper: {
    '^lucide-react-native$': '<rootDir>/node_modules/lucide-react-native/dist/cjs/lucide-react-native.js',
    '^@wisetalk/ui-tokens$': '<rootDir>/../../ui/tokens/src/index.ts',
    '^@wisetalk/ui-theme$': '<rootDir>/../../ui/theme/src/index.ts',
    '^@wisetalk/ui-primitives$': '<rootDir>/../../ui/primitives/src/index.ts',
    '^@wisetalk/ui-components$': '<rootDir>/../../ui/components/src/index.ts',
    '^@wisetalk/client-api$': '<rootDir>/../../client/api/src/index.ts',
    '^@wisetalk/client-realtime$': '<rootDir>/../../client/realtime/src/index.ts',
    '^@wisetalk/client-store$': '<rootDir>/../../client/store/src/index.ts',
    '^@wisetalk/client-calls$': '<rootDir>/../../client/calls/src/index.ts',
  },
};
