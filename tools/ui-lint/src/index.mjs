import noDirectRnImports from './no-direct-rn-imports.mjs';
import noRawStyleLiterals from './no-raw-style-literals.mjs';

/** Local ESLint plugin: design-system rules for libs/ui. Tests: ui-lint.spec.ts. */
export default {
  meta: { name: 'ui-lint' },
  rules: {
    'no-direct-rn-imports': noDirectRnImports,
    'no-raw-style-literals': noRawStyleLiterals,
  },
};
