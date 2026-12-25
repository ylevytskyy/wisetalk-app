import * as ts from 'typescript';

export interface HardCodedString {
  file: string;
  line: number;
  text: string;
}

/** Attributes and object keys whose string value a person reads or hears. */
const USER_FACING = new Set(['accessibilityLabel', 'accessibilityHint', 'accessibilityValue', 'placeholder', 'title', 'headerTitle', 'label', 'alt', 'aria-label', 'aria-description', 'tabBarLabel']);

const HAS_LETTER = /\p{L}/u;

/** Looks like a call of the translation function: `t(...)` or `i18n.t(...)`. Its string arguments are keys, not text. */
function isTranslationCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === 't';
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 't';
}

/** Letter-bearing string literals in an expression, not looking inside translation calls. */
function literalsIn(node: ts.Node, out: ts.Node[] = []): ts.Node[] {
  if (ts.isCallExpression(node) && isTranslationCall(node)) return out;
  // Nested JSX is checked by the main walk with its own rules (an attribute like gap="sm" is not text).
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return out;
  if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && HAS_LETTER.test(node.text)) out.push(node);
  else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    if (HAS_LETTER.test(node.text)) out.push(node);
  } else ts.forEachChild(node, (child) => void literalsIn(child, out));
  return out;
}

/**
 * Text in a .tsx/.ts source that would reach the screen without going through the translation function: JSX text, literals in
 * expression children and in user-facing attributes, and literal `title`-like keys in objects. Identifiers, test ids, route
 * names and punctuation-only text are fine.
 */
export function findHardCodedStrings(source: string, file: string): HardCodedString[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: HardCodedString[] = [];
  const add = (node: ts.Node, text: string) => found.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text });

  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const text = node.text.trim();
      if (HAS_LETTER.test(text)) add(node, text);
    } else if (ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) && node.expression) {
      for (const literal of literalsIn(node.expression)) add(literal, (literal as ts.StringLiteral).text);
    } else if (ts.isJsxAttribute(node) && USER_FACING.has(node.name.getText(sf)) && node.initializer) {
      const init = node.initializer;
      const hits = ts.isStringLiteral(init) ? (HAS_LETTER.test(init.text) ? [init] : []) : ts.isJsxExpression(init) && init.expression ? literalsIn(init.expression) : [];
      for (const hit of hits) add(hit, (hit as ts.StringLiteral).text);
    } else if (ts.isPropertyAssignment(node) && USER_FACING.has(node.name.getText(sf))) {
      for (const literal of literalsIn(node.initializer)) add(literal, (literal as ts.StringLiteral).text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}
