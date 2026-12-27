/** @type {import('jest').Config} */
module.exports = {
  projects: [
    {
      displayName: 'app',
      preset: 'jest-expo',
      testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
      // Unistyles mocks plus the real light/dark token themes (libs/ui/theme).
      // Plus Reanimated and Gesture Handler setup shared with ui-primitives: its barrel (imported by features-auth) exports Sheet.
      setupFiles: ['<rootDir>/../../libs/ui/theme/src/jest.setup.ts', '<rootDir>/../../libs/ui/primitives/jest.setup.ts'],
      setupFilesAfterEnv: ['<rootDir>/jest.telecom-native.js'],
      resolver: '<rootDir>/jest.resolver.js',
      // Source-consumed workspace libs: mirrors the tsconfig paths.
      moduleNameMapper: {
        // jest-expo resolves the package's ESM build through the "react-native" condition and does not transform it; use the CJS build.
        '^lucide-react-native$': '<rootDir>/../../libs/ui/primitives/node_modules/lucide-react-native/dist/cjs/lucide-react-native.js',
        '^@wisetalk/ui-tokens$': '<rootDir>/../../libs/ui/tokens/src/index.ts',
        '^@wisetalk/ui-theme$': '<rootDir>/../../libs/ui/theme/src/index.ts',
        '^@wisetalk/ui-primitives$': '<rootDir>/../../libs/ui/primitives/src/index.ts',
        '^@wisetalk/ui-components$': '<rootDir>/../../libs/ui/components/src/index.ts',
        '^@wisetalk/client-api$': '<rootDir>/../../libs/client/api/src/index.ts',
        '^@wisetalk/client-calls$': '<rootDir>/../../libs/client/calls/src/index.ts',
        '^@wisetalk/client-realtime$': '<rootDir>/../../libs/client/realtime/src/index.ts',
        '^@wisetalk/client-store$': '<rootDir>/../../libs/client/store/src/index.ts',
        '^@wisetalk/client-crypto$': '<rootDir>/../../libs/client/crypto/src/index.ts',
        // The native module needs a native binary; jest gets a stub.
        '^@wisetalk/crypto-native$': '<rootDir>/../../libs/client/crypto/jest.native-stub.js',
        '^@wisetalk/features-auth$': '<rootDir>/../../libs/features/auth/src/index.ts',
        '^@wisetalk/features-calls$': '<rootDir>/../../libs/features/calls/src/index.ts',
        '^@wisetalk/features-chat$': '<rootDir>/../../libs/features/chat/src/index.ts',
        '^@wisetalk/features-devices$': '<rootDir>/../../libs/features/devices/src/index.ts',
        '^@wisetalk/features-groups$': '<rootDir>/../../libs/features/groups/src/index.ts',
      },
    },
    {
      // Config plugins are Node code over Expo config objects; no React Native runtime.
      displayName: 'plugins',
      testEnvironment: 'node',
      transform: {},
      testMatch: ['<rootDir>/plugins/**/*.test.js', '<rootDir>/scripts/**/*.test.js'],
    },
  ],
};
