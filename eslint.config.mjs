import nx from '@nx/eslint-plugin';
import tseslint from 'typescript-eslint';
import uiLint from './tools/ui-lint/src/index.mjs';

// Tag model: specs/foundation/spec.md (Repository layout). Tests: tools/lint-boundaries.
export default [
  // Fixtures stay out of every `lint` target; the boundary test lints them with `ignore: false`.
  { ignores: ['**/dist', '**/node_modules', '.nx', 'tools/lint-fixtures'] },
  { plugins: { '@nx': nx } },
  tseslint.configs.base,
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: false,
          allow: [],
          depConstraints: [
            { sourceTag: 'scope:client', onlyDependOnLibsWithTags: ['scope:client', 'scope:shared'] },
            { sourceTag: 'scope:server', onlyDependOnLibsWithTags: ['scope:server', 'scope:shared'] },
            { sourceTag: 'scope:shared', onlyDependOnLibsWithTags: ['scope:shared'] },
            { sourceTag: 'type:app', onlyDependOnLibsWithTags: ['type:feature', 'type:ui', 'type:data', 'type:util', 'type:contract'] },
            { sourceTag: 'type:feature', onlyDependOnLibsWithTags: ['type:feature', 'type:ui', 'type:data', 'type:util', 'type:contract'] },
            { sourceTag: 'type:ui', onlyDependOnLibsWithTags: ['type:ui', 'type:util'] },
            { sourceTag: 'type:data', onlyDependOnLibsWithTags: ['type:data', 'type:util', 'type:contract'] },
            { sourceTag: 'type:util', onlyDependOnLibsWithTags: ['type:util'] },
            { sourceTag: 'type:contract', onlyDependOnLibsWithTags: ['type:contract'] },
          ],
        },
      ],
    },
  },
  // Design-system rules (tools/ui-lint): tokens only in primitives and components; tokens lib may hold literals.
  {
    files: ['libs/ui/primitives/**/*.{ts,tsx,js,jsx}', 'libs/ui/components/**/*.{ts,tsx,js,jsx}'],
    plugins: { 'ui-lint': uiLint },
    rules: { 'ui-lint/no-raw-style-literals': 'error' },
  },
  {
    files: ['libs/ui/components/**/*.{ts,tsx,js,jsx}'],
    plugins: { 'ui-lint': uiLint },
    rules: { 'ui-lint/no-direct-rn-imports': 'error' },
  },
];
