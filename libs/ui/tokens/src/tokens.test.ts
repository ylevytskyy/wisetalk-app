import { darkAliases, lightAliases, palette, resolveColor, semanticColorNames, themes, type PaletteKey } from './index';

// Leaf paths of a token tree. Arrays (cubic-bezier tuples) are leaves.
function leafPaths(node: unknown, prefix = ''): string[] {
  if (typeof node === 'object' && node !== null && !Array.isArray(node)) {
    return Object.entries(node).flatMap(([key, child]) => leafPaths(child, prefix ? `${prefix}.${key}` : key));
  }
  return [prefix];
}

describe('design tokens', () => {
  it('gives the light and dark themes identical key sets', () => {
    const light = leafPaths(themes.light).sort();
    const dark = leafPaths(themes.dark).sort();

    expect(light.length).toBeGreaterThan(0);
    expect(dark).toEqual(light);
    console.log(`TOKEN_COUNT light=${light.length} dark=${dark.length}`);
  });

  it.each(['light', 'dark'] as const)('names all six token categories in the %s theme', (name) => {
    expect(Object.keys(themes[name]).sort()).toEqual(
      ['colors', 'elevation', 'motion', 'radius', 'spacing', 'typography'],
    );
  });

  it('gives each theme a translucent black scrim, stronger in dark where a veil is harder to see', () => {
    // Alpha bytes 0x66 (40%) and 0x99 (60%).
    expect(themes.light.colors.scrim).toBe('#00000066');
    expect(themes.dark.colors.scrim).toBe('#00000099');
  });

  describe('semantic aliases', () => {
    const aliasSets = { light: lightAliases, dark: darkAliases } as const;

    it.each(['light', 'dark'] as const)('resolves every %s alias to a palette color that the theme exposes', (name) => {
      const aliases: Record<string, string> = aliasSets[name];
      expect(Object.keys(aliases).sort()).toEqual([...semanticColorNames].sort());
      expect(semanticColorNames.length).toBeGreaterThan(0);

      for (const semantic of semanticColorNames) {
        const [group, shade] = aliases[semantic].split('.');
        const hex = (palette as Record<string, Record<string, string>>)[group]?.[shade];
        expect({ semantic, hex }).toEqual({ semantic, hex: expect.stringMatching(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/) });
        expect(themes[name].colors[semantic]).toBe(hex);
      }
    });

    it('rejects an alias that points at a missing palette key', () => {
      expect(() => resolveColor('neutral.999' as PaletteKey)).toThrow('Unknown palette key: neutral.999');
    });
  });

  describe('contrast (WCAG 2.x relative luminance)', () => {
    // Independent implementation of the WCAG formula, checked against known ratios below.
    const channel = (v: number) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };

    it('measures black on white as 21 and identical colors as 1', () => {
      expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 5);
      expect(ratio('#336699', '#336699')).toBeCloseTo(1, 5);
    });

    const SURFACES = ['background', 'surface', 'surfaceRaised'];

    it.each(['light', 'dark'] as const)('keeps every text color on every surface at 4.5 or more in the %s theme', (name) => {
      const colors: Record<string, string> = themes[name].colors;
      const textNames = Object.keys(colors).filter((k) => k.startsWith('text') && !k.startsWith('textOn'));
      const pairs: [string, string][] = [
        ...textNames.flatMap((t) => SURFACES.map((s) => [t, s] as [string, string])),
        ['textOnAccent', 'accent'],
      ];

      expect(textNames.length).toBeGreaterThan(0);
      for (const [text, surface] of pairs) {
        expect({ pair: `${text} on ${surface}`, ratio: ratio(colors[text], colors[surface]) >= 4.5 }).toEqual({
          pair: `${text} on ${surface}`,
          ratio: true,
        });
      }
    });

    // Badge (libs/ui/primitives) fills with one of these and writes in textOnAccent at caption size.
    it.each(['light', 'dark'] as const)('keeps textOnAccent on every badge tone fill at 4.5 or more in the %s theme', (name) => {
      const colors: Record<string, string> = themes[name].colors;
      const fills = ['accent', 'danger', 'success'];

      for (const fill of fills) {
        const value = ratio(colors.textOnAccent, colors[fill]);
        expect({ pair: `textOnAccent on ${fill}`, ok: value >= 4.5 }).toEqual({ pair: `textOnAccent on ${fill}`, ok: true });
      }
    });
  });
});
