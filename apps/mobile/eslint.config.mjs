import { createRequire } from 'node:module';
// Reusing the workspace flat config (boundary rule); a config file is not a project import.
// eslint-disable-next-line @nx/enforce-module-boundaries
import rootConfig from '../../eslint.config.mjs';

const require = createRequire(import.meta.url);
// eslint-config-expo is CommonJS flat config (React, React Hooks, import, Expo rules).
const expoConfig = require('eslint-config-expo/flat');

export default [
  ...rootConfig,
  ...expoConfig,
  // Workspace aliases come from tsconfig paths, which this resolver does not read; tsc checks them.
  { rules: { 'import/no-unresolved': ['error', { ignore: ['^@wisetalk/'] }] } },
  // Config plugins and jest config run in Node, not in the app bundle.
  { files: ['**/plugins/**', '**/scripts/**/*.js', '**/jest.config.js', '**/babel.config.js', '**/metro.config.js'], languageOptions: { sourceType: 'commonjs', globals: { require: 'readonly', module: 'writable', __dirname: 'readonly', process: 'readonly', console: 'readonly' } } },
  { files: ['**/scripts/**/*.mjs'], languageOptions: { sourceType: 'module', globals: { process: 'readonly', console: 'readonly', URL: 'readonly' } } },
  {
    files: ['**/__tests__/**', '**/*.test.{js,ts,tsx}'],
    languageOptions: {
      globals: { describe: 'readonly', it: 'readonly', expect: 'readonly', jest: 'readonly', beforeEach: 'readonly', afterEach: 'readonly' },
    },
  },
  { ignores: ['**/.expo', '**/dist', '**/ios', '**/android', '**/public/livekit-client.e2ee.worker.mjs'] },
];
