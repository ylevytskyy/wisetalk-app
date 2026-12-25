/** @type {import('jest').Config} */
module.exports = {
  // Config plugins are Node code over Expo config objects; no React Native runtime.
  testEnvironment: 'node',
  transform: {},
  testMatch: ['<rootDir>/__tests__/**/*.test.js'],
};
