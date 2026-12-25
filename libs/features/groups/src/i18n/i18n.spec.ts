import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { en } from './en';
import { detectGroupsLanguage } from './index';
import { uk } from './uk';

type Tree = { [key: string]: string | Tree };

const flatten = (tree: Tree, prefix = ''): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tree).flatMap(([k, v]) =>
      typeof v === 'string' ? [[`${prefix}${k}`, v]] : Object.entries(flatten(v, `${prefix}${k}.`)),
    ),
  );

const EN = flatten(en as unknown as Tree);
const UK = flatten(uk as unknown as Tree);
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe('groups i18n resources', () => {
  it('has the same keys in Ukrainian and English', () => {
    expect(Object.keys(UK).sort()).toEqual(Object.keys(EN).sort());
  });

  it('has no empty text', () => {
    for (const [key, text] of [...Object.entries(EN), ...Object.entries(UK)]) {
      expect([key, text.trim() === '']).toEqual([key, false]);
    }
  });

  it('uses the same placeholders in both languages', () => {
    for (const key of Object.keys(EN)) {
      expect([key, placeholders(UK[key])]).toEqual([key, placeholders(EN[key])]);
    }
  });

  it('does not leave English text in the Ukrainian catalog', () => {
    const copied = Object.keys(EN).filter((key) => UK[key] === EN[key]);
    expect(copied).toEqual([]);
  });

  it('uses Cyrillic script in every Ukrainian value', () => {
    const latin = Object.keys(UK).filter((key) => !/\p{Script=Cyrillic}/u.test(UK[key]));
    expect(latin).toEqual([]);
  });

  it('picks Ukrainian by default and English for en-* locales', () => {
    expect([
      detectGroupsLanguage('uk-UA'),
      detectGroupsLanguage('en-US'),
      detectGroupsLanguage('de-DE'),
      detectGroupsLanguage(''),
    ]).toEqual(['uk', 'en', 'uk', 'uk']);
  });
});

const USER_FACING = new Set([
  'accessibilityLabel',
  'accessibilityHint',
  'accessibilityValue',
  'placeholder',
  'title',
  'headerTitle',
  'label',
  'alt',
  'aria-label',
  'aria-description',
  'tabBarLabel',
]);
const HAS_LETTER = /\p{L}/u;

function isTranslationCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === 't';
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 't';
}

function literalsIn(node: ts.Node, out: ts.Node[] = []): ts.Node[] {
  if (ts.isCallExpression(node) && isTranslationCall(node)) return out;
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return out;
  if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && HAS_LETTER.test(node.text)) {
    out.push(node);
  } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    if (HAS_LETTER.test(node.text)) out.push(node);
  } else {
    ts.forEachChild(node, (child) => void literalsIn(child, out));
  }
  return out;
}

function findHardCodedStrings(source: string, file: string): Array<{ file: string; line: number; text: string }> {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Array<{ file: string; line: number; text: string }> = [];
  const add = (node: ts.Node, text: string) =>
    found.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text });

  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const text = node.text.trim();
      if (HAS_LETTER.test(text)) add(node, text);
    } else if (ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) && node.expression) {
      for (const literal of literalsIn(node.expression)) add(literal, (literal as ts.StringLiteral).text);
    } else if (ts.isJsxAttribute(node) && USER_FACING.has(node.name.getText(sf)) && node.initializer) {
      const init = node.initializer;
      const hits = ts.isStringLiteral(init)
        ? HAS_LETTER.test(init.text)
          ? [init]
          : []
        : ts.isJsxExpression(init) && init.expression
          ? literalsIn(init.expression)
          : [];
      for (const hit of hits) add(hit, (hit as ts.StringLiteral).text);
    } else if (ts.isPropertyAssignment(node) && USER_FACING.has(node.name.getText(sf))) {
      for (const literal of literalsIn(node.initializer)) add(literal, (literal as ts.StringLiteral).text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const root = resolve(__dirname, '..', '..', '..', '..', '..');
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test-support' || name === 'node_modules' ? [] : sourcesUnder(path);
    return /\.tsx$/.test(name) && !/\.(test|spec|stories)\.tsx$/.test(name) ? [path] : [];
  });
}

describe('groups screen sources', () => {
  const uiDir = join(root, 'libs/features/groups/src/ui');

  it('finds group screen files so the scan is not vacuous', () => {
    const files = statSync(uiDir, { throwIfNoEntry: false }) ? sourcesUnder(uiDir) : [];
    expect(files.length).toBeGreaterThanOrEqual(3);
    expect(files.some((f) => f.includes('CreateGroupScreen'))).toBe(true);
    expect(files.some((f) => f.includes('GroupInfoScreen'))).toBe(true);
    expect(files.some((f) => f.includes('JoinInviteScreen'))).toBe(true);
  });

  it('contains no hard-coded visible strings', () => {
    const files = statSync(uiDir, { throwIfNoEntry: false }) ? sourcesUnder(uiDir) : [];
    const findings = files
      .flatMap((file) => findHardCodedStrings(readFileSync(file, 'utf8'), relative(root, file)))
      .map((f) => `${f.file}:${f.line} ${JSON.stringify(f.text)}`);
    expect(findings).toEqual([]);
  });
});
