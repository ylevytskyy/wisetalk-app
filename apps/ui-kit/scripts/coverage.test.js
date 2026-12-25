const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Builds a throwaway workspace root: manifest, barrels, story files and baselines as given. */
function fixture({ manifest, primitives = [], components = [], stories = [], baselines = [] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-kit-coverage-'));
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  write('apps/ui-kit/coverage.manifest.json', JSON.stringify({ components: manifest }));
  write('libs/ui/primitives/src/index.ts', primitives.map((n) => `export { ${n} } from './${n}';\n`).join(''));
  write('libs/ui/components/src/index.ts', components.map((n) => `export { ${n} } from './${n}';\n`).join(''));
  for (const file of stories) write(file, '');
  for (const file of baselines) write(`apps/ui-kit/snapshots/${file}`, '');
  return root;
}

const { checkCoverage } = require('./coverage');

const run = (root, ...args) =>
  spawnSync(process.execPath, [path.join(__dirname, 'coverage.js'), '--root', root, ...args], { encoding: 'utf8' });

describe('coverage CLI', () => {
  it('exits non-zero and names an exported component that has no story', () => {
    const root = fixture({ manifest: { Box: 'primitives-layout' }, primitives: ['Box'] });
    const result = run(root);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Box/);
    expect(result.stderr).toMatch(/no story/i);
  });

  it('exits 0 and lists what it checked when story and both baselines exist', () => {
    const root = fixture({
      manifest: { Box: 'primitives-layout' },
      primitives: ['Box'],
      stories: ['libs/ui/primitives/src/Box.stories.tsx'],
      baselines: ['primitives-box--default-light.png', 'primitives-box--default-dark.png'],
    });
    const result = run(root);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Box \(primitives-layout\): story ok, light ok, dark ok/);
    expect(result.stdout).toMatch(/checked 1 component/);
  });

  it('names the component when a light baseline is missing', () => {
    const root = fixture({
      manifest: { Box: 'primitives-layout' },
      primitives: ['Box'],
      stories: ['apps/ui-kit/src/stories/Box.stories.tsx'],
      baselines: ['primitives-box--default-dark.png'],
    });
    const result = run(root);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Box: no light baseline/);
  });

  it('with --scope, exits non-zero for a scoped component that is not exported', () => {
    const root = fixture({ manifest: { Box: 'primitives-layout', Stack: 'primitives-layout' }, primitives: [] });
    const result = run(root, '--scope', 'primitives-layout');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Stack: not exported/);
  });

  it('reads components from `export *` barrels and ignores types and lower-case helpers', () => {
    const root = fixture({ manifest: { Box: 'primitives-layout' } });
    const src = path.join(root, 'libs/ui/primitives/src');
    fs.writeFileSync(path.join(src, 'index.ts'), "export * from './Box';\nexport type { BoxProps } from './Box';\nexport { useThing, type Other } from './x';\n");
    fs.writeFileSync(path.join(src, 'Box.tsx'), 'export interface BoxProps {}\nexport function Box() {}\nexport const helper = 1;\n');
    const result = run(root);
    expect(result.stdout).toMatch(/Box \(primitives-layout\): story MISSING/);
    expect(result.stdout).toMatch(/checked 1 component/);
    expect(result.stdout).not.toMatch(/helper|BoxProps|useThing/);
  });

  it('keeps the real manifest at 28 components in five known groups', () => {
    const manifest = require('../coverage.manifest.json').components;
    expect(Object.keys(manifest).sort()).toEqual(
      [
        'Box', 'Stack', 'Text', 'Icon', 'Pressable', 'Input', 'Avatar', 'Badge', 'Divider', 'Sheet',
        'MessageBubble', 'MessageListRow', 'Composer', 'ConversationListItem', 'CallControls',
        'ParticipantTile', 'IncomingCallScreen', 'GroupCallBanner', 'ParticipantGrid',
        'ReceiptTicks', 'TypingIndicator', 'SystemEventRow', 'MediaAttachment',
        'PhoneInput', 'CodeInput', 'PinInput',
        'QrCode', 'DeviceListItem',
      ].sort(),
    );
    expect(new Set(Object.values(manifest))).toEqual(
      new Set(['primitives-layout', 'primitives-interactive', 'chat', 'calls', 'devices']),
    );
    expect(Object.keys(manifest).filter((n) => manifest[n] === 'primitives-layout').sort()).toEqual(
      ['Avatar', 'Badge', 'Box', 'Divider', 'Icon', 'Stack', 'Text'],
    );
  });
});

describe('checkCoverage', () => {
  const manifest = { Box: 'primitives-layout', Stack: 'primitives-layout' };

  it('reports a missing light baseline by component and theme', () => {
    const { failures } = checkCoverage({
      manifest,
      exports: ['Box'],
      stories: ['Box'],
      baselines: ['primitives-box--default-dark.png'],
    });
    expect(failures).toEqual(['Box: no light baseline']);
  });

  it('reports a missing dark baseline by component and theme', () => {
    const { failures } = checkCoverage({
      manifest,
      exports: ['Box'],
      stories: ['Box'],
      baselines: ['primitives-box--default-light.png'],
    });
    expect(failures).toEqual(['Box: no dark baseline']);
  });

  it('lists each checked component with its group, and passes when story and both baselines exist', () => {
    const result = checkCoverage({
      manifest,
      exports: ['Box'],
      stories: ['Box'],
      baselines: ['primitives-box--default-light.png', 'primitives-box--default-dark.png'],
    });
    expect(result.failures).toEqual([]);
    expect(result.checked).toEqual([
      { component: 'Box', group: 'primitives-layout', story: true, light: true, dark: true },
    ]);
  });

  it('fails an exported component that is missing from the manifest', () => {
    const { failures } = checkCoverage({ manifest, exports: ['Mystery'], stories: ['Mystery'], baselines: [] });
    expect(failures).toContain('Mystery: not in coverage.manifest.json');
  });

  it('with a scope, checks only that group and ignores components of other groups', () => {
    const scoped = { Box: 'primitives-layout', Composer: 'chat' };
    const { checked, failures } = checkCoverage({
      manifest: scoped,
      exports: ['Box', 'Composer'],
      stories: ['Box'],
      baselines: ['primitives-box--default-light.png', 'primitives-box--default-dark.png'],
      scope: 'primitives-layout',
    });
    expect(checked.map((c) => c.component)).toEqual(['Box']);
    expect(failures).toEqual([]);
  });

  it('with a scope, fails a manifest component of that group that is not exported', () => {
    const { failures } = checkCoverage({ manifest, exports: ['Box'], stories: ['Box'], baselines: ['primitives-box--a-light.png', 'primitives-box--a-dark.png'], scope: 'primitives-layout' });
    expect(failures).toEqual(['Stack: not exported']);
  });

  it('throws for a scope that no manifest component uses', () => {
    expect(() => checkCoverage({ manifest, exports: [], stories: [], baselines: [], scope: 'nope' })).toThrow(/unknown scope "nope"/);
  });

  it('skips exported names the manifest exempts and reports them as skipped', () => {
    const { checked, skipped, failures } = checkCoverage({
      manifest,
      exempt: ['LegacyWidget'],
      exports: ['LegacyWidget'],
      stories: [],
      baselines: [],
    });
    expect(failures).toEqual([]);
    expect(checked).toEqual([]);
    expect(skipped).toEqual(['LegacyWidget']);
  });
});
