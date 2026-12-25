/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
  setupFiles: ['<rootDir>/src/jest.setup.ts'],
  // Source-consumed workspace libs: mirrors the tsconfig.base.json paths.
  moduleNameMapper: { '^@wisetalk/ui-tokens$': '<rootDir>/../tokens/src/index.ts' },
};
