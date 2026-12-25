const FORBIDDEN = ['react-native', 'react-native-unistyles'];

// The package itself or any subpath of it (react-native/Libraries/...), not look-alikes.
const isForbidden = (source) =>
  typeof source === 'string' && FORBIDDEN.some((name) => source === name || source.startsWith(`${name}/`));

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      directImport: 'Components compose primitives only: do not import "{{source}}" directly.',
    },
  },
  create(context) {
    const check = (node, source) => {
      if (isForbidden(source)) {
        context.report({ node, messageId: 'directImport', data: { source } });
      }
    };
    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) => node.source && check(node, node.source.value),
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) => check(node, node.source.value),
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require' && node.arguments[0]) {
          check(node, node.arguments[0].value);
        }
      },
    };
  },
};
