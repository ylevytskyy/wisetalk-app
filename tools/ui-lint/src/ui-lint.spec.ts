import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';

const root = resolve(__dirname, '../../..');
const fixtures = join(root, 'tools/lint-fixtures/ui-lint');

// Lint fixture source as if it lived at `virtualPath`, with the real root config.
// The path decides which config blocks apply, so a rule scoped to a glob that
// matches nothing cannot pass these tests.
async function lintAs(virtualPath: string, fixture: string) {
  const eslint = new ESLint({ cwd: root });
  const source = readFileSync(join(fixtures, fixture), 'utf8');
  const [result] = await eslint.lintText(source, { filePath: join(root, virtualPath) });
  return result.messages;
}

const RAW = 'ui-lint/no-raw-style-literals';

// Errors from one rule for a fixture linted as `virtualPath`.
async function rawErrors(virtualPath: string, fixture: string) {
  const messages = await lintAs(virtualPath, fixture);
  return messages.filter((m) => m.ruleId === RAW);
}

const IMPORTS = 'ui-lint/no-direct-rn-imports';

async function importErrors(virtualPath: string, fixture: string) {
  const messages = await lintAs(virtualPath, fixture);
  return messages.filter((m) => m.ruleId === IMPORTS);
}

describe('raw style literals', () => {
  beforeAll(() => {
    // @nx/enforce-module-boundaries reads the Nx project graph from the workspace cache.
    execFileSync('pnpm', ['nx', 'show', 'projects'], { cwd: root, stdio: 'pipe' });
  }, 120_000);

  it('rejects a hex color in a primitive', async () => {
    const messages = await lintAs('libs/ui/primitives/src/hex.ts', 'primitive-hex-color.ts');
    const raw = messages.filter((m) => m.ruleId === 'ui-lint/no-raw-style-literals');
    expect(raw.length).toBeGreaterThan(0);
    expect(raw[0].message).toContain("Raw color literal '#fff'");
    expect(raw.every((m) => m.severity === 2)).toBe(true);
  });

  it('rejects a numeric padding in a primitive', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/padding.ts', 'primitive-numeric-padding.ts');
    expect(raw.length).toBeGreaterThan(0);
    expect(raw[0].message).toContain('Raw spacing literal for "padding"');
    expect(raw.every((m) => m.severity === 2)).toBe(true);
  });

  it('rejects a font-size literal in a primitive', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/font.ts', 'primitive-font-size.ts');
    expect(raw.length).toBeGreaterThan(0);
    expect(raw[0].message).toContain('Raw font-size literal');
    expect(raw.every((m) => m.severity === 2)).toBe(true);
  });
});

describe('raw style literals, other forms', () => {
  it('rejects named and functional colors, negative and unit spacing, and conditional spacing', async () => {
    const raw = await rawErrors('libs/ui/components/src/other.ts', 'primitive-other-literals.ts');
    expect(raw.map((m) => m.line)).toEqual([4, 5, 6, 7, 8]);
  });
});

describe('raw style literals behind wrappers and in other syntax', () => {
  it('sees through TS as, !, satisfies and angle-bracket wrappers', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/wrapped.ts', 'primitive-ts-wrappers.ts');
    expect(raw.map((m) => m.line)).toEqual([4, 5, 6, 7, 8, 9]);
  });
});

describe('radius, line height and letter spacing', () => {
  it('rejects raw literals for every radius corner, lineHeight and letterSpacing, through folding, wrappers and branches', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/shape.ts', 'primitive-shape-type.ts');
    expect(raw.map((m) => m.line)).toEqual([6, 7, 8, 9, 10, 11, 12, 12, 13, 13, 14, 15, 15, 16, 16, 16, 17]);
  });

  it('names the token category in the message', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/shape.ts', 'primitive-shape-type.ts');
    expect(raw[0].message).toContain('Raw radius literal for "borderRadius": use a radius token (theme.radius.*)');
    expect(raw[4].message).toContain('Raw line-height literal: use a typography token (theme.typography.*)');
    expect(raw[5].message).toContain('Raw letter-spacing literal: use a typography token (theme.typography.*)');
  });

  it('passes tokens and 0, and does not flag width, height or borderWidth', async () => {
    const raw = await rawErrors('libs/ui/components/src/shape.ts', 'primitive-shape-type-clean.ts');
    expect(raw).toEqual([]);
  });
});

describe('logical spacing props', () => {
  it('rejects Start/End/Horizontal/Inline/Block spacing literals and lets 0 through', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/logical.ts', 'primitive-logical-spacing.ts');
    expect(raw.map((m) => m.line)).toEqual([4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('template literals', () => {
  it('rejects colors, units and sizes written as template literals', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/template.ts', 'primitive-template-literals.ts');
    expect(raw.map((m) => m.line)).toEqual([4, 5, 6, 7, 8, 9]);
  });
});

describe('JavaScript files', () => {
  it.each(['libs/ui/primitives/src/plain.js', 'libs/ui/components/src/plain.jsx'])(
    'rejects raw literals in %s',
    async (virtualPath) => {
      const raw = await rawErrors(virtualPath, 'primitive-js-literals.js');
      expect(raw.length).toBe(3);
      expect(raw.every((m) => m.severity === 2)).toBe(true);
    },
  );
});

describe('JavaScript files, import rule', () => {
  it('rejects importing react-native in a component .js file', async () => {
    const found = await importErrors('libs/ui/components/src/card.js', 'component-imports-unistyles.ts');
    expect(found.length).toBeGreaterThan(0);
  });
});

describe('computed literals', () => {
  it('rejects interpolated and constant-folded literals and scaling of a raw number, not token arithmetic or 0', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/computed.ts', 'primitive-computed-literals.ts');
    expect(raw.map((m) => m.line)).toEqual([6, 7, 8, 9, 10]);
  });

  it('flags color() as a color function but not prose that starts with "color("', async () => {
    const raw = await rawErrors('libs/ui/primitives/src/color-word.ts', 'primitive-color-word.ts');
    expect(raw.map((m) => m.line)).toEqual([7]);
  });
});

describe('direct react-native imports', () => {
  it('rejects importing react-native in a component', async () => {
    const found = await importErrors('libs/ui/components/src/card.tsx', 'component-imports-react-native.tsx');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((m) => m.severity === 2)).toBe(true);
  });

  it('rejects importing react-native-unistyles in a component', async () => {
    const found = await importErrors('libs/ui/components/src/box.ts', 'component-imports-unistyles.ts');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((m) => m.severity === 2)).toBe(true);
  });

  it('rejects re-exports, dynamic imports and require calls of the same packages', async () => {
    const found = await importErrors('libs/ui/components/src/bypass.ts', 'component-bypass-imports.ts');
    expect(found.map((m) => m.line)).toEqual([1, 2, 4, 5]);
  });
});

describe('token references and out-of-scope paths', () => {
  it('passes a primitive that uses tokens, 0, auto, transparent and may import react-native', async () => {
    const messages = await lintAs('libs/ui/primitives/src/badge.tsx', 'clean-primitive.tsx');
    expect(messages.filter((m) => m.ruleId?.startsWith('ui-lint/'))).toEqual([]);
  });

  it('passes a component that composes primitives and tokens', async () => {
    const messages = await lintAs('libs/ui/components/src/card.tsx', 'clean-component.tsx');
    expect(messages.filter((m) => m.ruleId?.startsWith('ui-lint/'))).toEqual([]);
  });

  it('lets libs/ui/tokens hold literals and import react-native-unistyles', async () => {
    const messages = await lintAs('libs/ui/tokens/src/scales.ts', 'tokens-literals.ts');
    expect(messages.filter((m) => m.ruleId?.startsWith('ui-lint/'))).toEqual([]);
  });

  it('does not apply the import rule to primitives', async () => {
    const found = await importErrors('libs/ui/primitives/src/card.tsx', 'component-imports-react-native.tsx');
    expect(found).toEqual([]);
  });
});

describe('rule registration', () => {
  const severityAt = async (virtualPath: string, rule: string) => {
    const config = await new ESLint({ cwd: root }).calculateConfigForFile(join(root, virtualPath));
    const entry = config?.rules?.[rule];
    return Array.isArray(entry) ? entry[0] : entry;
  };

  it.each([
    ['libs/ui/primitives/src/x.ts', RAW],
    ['libs/ui/components/src/x.tsx', RAW],
    ['libs/ui/components/src/x.ts', IMPORTS],
  ])('registers %s with %s at error, not warn', async (path, rule) => {
    expect(await severityAt(path, rule)).toBe(2);
  });

  it('lints the real primitive and component files, and finds them clean', async () => {
    const eslint = new ESLint({ cwd: root });
    for (const dir of ['libs/ui/primitives', 'libs/ui/components']) {
      const results = await eslint.lintFiles([join(root, dir)]);
      expect(results.length).toBeGreaterThan(0);
      expect(results.flatMap((r) => r.messages.filter((m) => m.ruleId?.startsWith('ui-lint/')))).toEqual([]);
    }
  });
});

describe('lint file count formatter', () => {
  it('prints how many files were linted, with the messages it found', async () => {
    const { default: format } = await import('./count-formatter.mjs');
    const clean = { filePath: '/w/a.ts', messages: [] };
    const bad = {
      filePath: '/w/b.ts',
      messages: [{ line: 3, column: 5, severity: 2, message: 'Raw color literal', ruleId: RAW }],
    };

    const output = format([clean, bad]);

    expect(output).toContain('ui-lint: 2 files linted');
    expect(output).toContain('/w/b.ts');
    expect(output).toContain('3:5  error  Raw color literal  ui-lint/no-raw-style-literals');
  });

  it('says "1 file" for a single file', async () => {
    const { default: format } = await import('./count-formatter.mjs');
    expect(format([{ filePath: '/w/a.ts', messages: [] }])).toContain('ui-lint: 1 file linted');
  });
});
