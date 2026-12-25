// Hex and functional color notations, in any string literal.
const COLOR_STRING =
  /^\s*(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\(|color\(\s*(?:from\b|srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz)))/i;
const COLOR_KEY = /^color$|Color$/;
const SPACING_KEY =
  /^(?:padding|margin)(?:Top|Bottom|Left|Right|Start|End|Horizontal|Vertical|(?:Inline|Block)(?:Start|End)?)?$|^(?:gap|rowGap|columnGap)$/;
const RADIUS_KEY = /^border(?:(?:Top|Bottom)(?:Left|Right|Start|End)|(?:Start|End)(?:Start|End))?Radius$/;
const NUMBER_WITH_UNIT = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:px|%|rem|em|vw|vh)?\s*$/;

function keyName(property) {
  if (property.computed) return undefined;
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'Literal') return String(property.key.value);
  return undefined;
}

const NOT_CONSTANT = Symbol('not constant');

// Value of an expression made only of literals (through TS wrappers, signs, templates and arithmetic), else NOT_CONSTANT.
function constant(node) {
  switch (node.type) {
    case 'Literal':
      return node.value;
    case 'TSAsExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
    case 'TSTypeAssertion':
      return constant(node.expression);
    case 'UnaryExpression': {
      const v = constant(node.argument);
      if (v === NOT_CONSTANT || typeof v !== 'number') return NOT_CONSTANT;
      return node.operator === '-' ? -v : node.operator === '+' ? v : NOT_CONSTANT;
    }
    case 'TemplateLiteral': {
      let out = node.quasis[0].value.cooked ?? '';
      for (let i = 0; i < node.expressions.length; i += 1) {
        const v = constant(node.expressions[i]);
        if (v === NOT_CONSTANT) return NOT_CONSTANT;
        out += String(v) + (node.quasis[i + 1].value.cooked ?? '');
      }
      return out;
    }
    case 'BinaryExpression': {
      const a = constant(node.left);
      const b = constant(node.right);
      if (a === NOT_CONSTANT || b === NOT_CONSTANT) return NOT_CONSTANT;
      if (node.operator === '+') return typeof a === 'number' && typeof b === 'number' ? a + b : String(a) + String(b);
      if (typeof a !== 'number' || typeof b !== 'number') return NOT_CONSTANT;
      const ops = { '-': a - b, '*': a * b, '/': a / b, '%': a % b };
      return node.operator in ops ? ops[node.operator] : NOT_CONSTANT;
    }
    default:
      return NOT_CONSTANT;
  }
}

// True when the expression reads from the theme (`theme.spacing.md * 2`): token-derived, so allowed.
function usesTheme(node) {
  if (node.type === 'Identifier') return node.name === 'theme';
  return Object.entries(node).some(
    ([key, child]) =>
      key !== 'parent' &&
      child &&
      typeof child === 'object' &&
      (Array.isArray(child) ? child.some((c) => c && typeof c.type === 'string' && usesTheme(c)) : typeof child.type === 'string' && usesTheme(child)),
  );
}

const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);

// Literal nodes a style value can resolve to: the value itself, through TS wrappers, a unary sign
// and the branches of ?:, ||, && and ??. Anything else (member access, calls) is not a literal.
function* literalsOf(node) {
  // Constant expressions (`${12}px`, '#' + 'fff', 4 * 2) are judged by their folded value.
  if (node.type !== 'Literal' && node.type !== 'ConditionalExpression' && node.type !== 'LogicalExpression') {
    const value = constant(node);
    if (value !== NOT_CONSTANT && (typeof value === 'string' || typeof value === 'number')) {
      yield { ...node, type: 'Literal', value, raw: typeof value === 'string' ? JSON.stringify(value) : String(value) };
      return;
    }
  }
  switch (node.type) {
    case 'Literal':
      yield node;
      break;
    // TypeScript wrappers do not change the value: `8 as number`, `8!`, `8 satisfies T`, `<number>8`.
    case 'TSAsExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
    case 'TSTypeAssertion':
      yield* literalsOf(node.expression);
      break;
    case 'UnaryExpression':
      if (node.operator === '-' || node.operator === '+') yield* literalsOf(node.argument);
      break;
    case 'ConditionalExpression':
      yield* literalsOf(node.consequent);
      yield* literalsOf(node.alternate);
      break;
    case 'LogicalExpression':
      yield* literalsOf(node.left);
      yield* literalsOf(node.right);
      break;
    // Scaling a raw number (`n * 2`) is still a raw number; arithmetic over theme tokens is not.
    case 'BinaryExpression':
      if (ARITHMETIC.has(node.operator) && !usesTheme(node)) {
        for (const side of [node.left, node.right]) {
          for (const lit of literalsOf(side)) if (typeof lit.value === 'number') yield lit;
        }
      }
      break;
    default:
  }
}

// `0` means "none", not a step on the scale; `auto` and friends are not numbers.
const isRawNumber = (lit) =>
  (typeof lit.value === 'number' && lit.value !== 0) ||
  (typeof lit.value === 'string' && NUMBER_WITH_UNIT.test(lit.value) && parseFloat(lit.value) !== 0);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      rawColor: 'Raw color literal {{value}}: use a color token (theme.colors.*).',
      rawFontSize: 'Raw font-size literal: use a typography token (theme.typography.*).',
      rawRadius: 'Raw radius literal for "{{key}}": use a radius token (theme.radius.*).',
      rawLineHeight: 'Raw line-height literal: use a typography token (theme.typography.*).',
      rawLetterSpacing: 'Raw letter-spacing literal: use a typography token (theme.typography.*).',
      rawSpacing: 'Raw spacing literal for "{{key}}": use a spacing token (theme.spacing.*).',
    },
  },
  create(context) {
    return {
      // Hex and rgb()/hsl()/... strings are raw colors wherever they appear.
      Literal(node) {
        if (typeof node.value === 'string' && COLOR_STRING.test(node.value)) {
          context.report({ node, messageId: 'rawColor', data: { value: node.raw } });
        }
      },
      // Color notation in a template literal, even with substitutions: `rgba(${r}, 0, 0, 1)`.
      TemplateLiteral(node) {
        const folded = constant(node);
        const head = typeof folded === 'string' ? folded : (node.quasis[0].value.cooked ?? '');
        if (COLOR_STRING.test(head)) {
          context.report({ node, messageId: 'rawColor', data: { value: context.sourceCode.getText(node) } });
        }
      },
      // A color assembled from constants: '#' + 'fff'.
      BinaryExpression(node) {
        if (node.parent.type === 'BinaryExpression') return;
        const folded = constant(node);
        if (typeof folded === 'string' && COLOR_STRING.test(folded)) {
          context.report({ node, messageId: 'rawColor', data: { value: context.sourceCode.getText(node) } });
        }
      },
      Property(node) {
        const key = keyName(node);
        if (key === undefined) return;
        if (COLOR_KEY.test(key)) {
          // Named colors under a color key; hex/functional strings are reported by Literal above.
          for (const lit of literalsOf(node.value)) {
            const named = typeof lit.value === 'string' && !COLOR_STRING.test(lit.value);
            if (named && lit.value !== 'transparent') {
              context.report({ node: lit, messageId: 'rawColor', data: { value: lit.raw } });
            }
          }
        } else if (key === 'fontSize') {
          for (const lit of literalsOf(node.value)) {
            if (isRawNumber(lit)) context.report({ node: lit, messageId: 'rawFontSize' });
          }
        } else if (key === 'lineHeight' || key === 'letterSpacing') {
          const messageId = key === 'lineHeight' ? 'rawLineHeight' : 'rawLetterSpacing';
          for (const lit of literalsOf(node.value)) {
            if (isRawNumber(lit)) context.report({ node: lit, messageId });
          }
        } else if (RADIUS_KEY.test(key)) {
          for (const lit of literalsOf(node.value)) {
            if (isRawNumber(lit)) context.report({ node: lit, messageId: 'rawRadius', data: { key } });
          }
        } else if (SPACING_KEY.test(key)) {
          for (const lit of literalsOf(node.value)) {
            if (isRawNumber(lit)) context.report({ node: lit, messageId: 'rawSpacing', data: { key } });
          }
        }
      },
    };
  },
};
