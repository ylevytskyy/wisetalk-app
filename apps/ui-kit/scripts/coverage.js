// Coverage gate for the design system: every exported component needs a story and a light and a dark baseline.
const fs = require('node:fs');
const path = require('node:path');

const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** Baselines are named `<group>-<component>--<story>-<theme>.png`, the Storybook id plus the theme. */
function baselineMatches(file, component, theme) {
  return new RegExp(`^[a-z0-9]+-${kebab(component)}--.+-${theme}\\.png$`).test(file);
}

/**
 * Pure check over the repo state.
 * @param {{ manifest: Record<string,string>, exempt?: string[], exports: string[], stories: string[], baselines: string[] }} input
 */
function checkCoverage({ manifest, exports, stories, baselines, scope, exempt = [] }) {
  if (scope && !Object.values(manifest).includes(scope)) throw new Error(`unknown scope "${scope}"`);
  const failures = [];
  const checked = [];
  const skipped = exports.filter((name) => exempt.includes(name));
  for (const component of exports.filter((name) => !exempt.includes(name) && (!scope || manifest[name] === scope))) {
    const story = stories.includes(component);
    const has = (theme) => baselines.some((file) => baselineMatches(file, component, theme));
    const entry = { component, group: manifest[component], story, light: story && has('light'), dark: story && has('dark') };
    checked.push(entry);
    if (!manifest[component]) failures.push(`${component}: not in coverage.manifest.json`);
    if (!story) failures.push(`${component}: no story`);
    else {
      if (!entry.light) failures.push(`${component}: no light baseline`);
      if (!entry.dark) failures.push(`${component}: no dark baseline`);
    }
  }
  if (scope) {
    for (const [component, group] of Object.entries(manifest)) {
      if (group === scope && !exports.includes(component)) failures.push(`${component}: not exported`);
    }
  }
  return { checked, skipped, failures };
}

module.exports = { checkCoverage };

/** Component names exported by a barrel: named exports and, one level deep, `export *` targets. Capitalised names only. */
function readExports(file) {
  if (!fs.existsSync(file)) return [];
  const source = fs.readFileSync(file, 'utf8');
  const names = [...source.matchAll(/export\s*\{([^}]*)\}/g)]
    .flatMap((m) => m[1].split(','))
    .map((item) => item.trim())
    .filter((item) => item && !item.startsWith('type '))
    .map((item) => item.split(/\s+as\s+/).pop());
  for (const [, target] of source.matchAll(/export\s*\*\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const base = path.resolve(path.dirname(file), target);
    const targetFile = ['.tsx', '.ts', '/index.tsx', '/index.ts'].map((ext) => base + ext).find((f) => fs.existsSync(f));
    if (!targetFile) continue;
    for (const [, name] of fs.readFileSync(targetFile, 'utf8').matchAll(/export\s+(?:function|const|class)\s+(\w+)/g)) names.push(name);
  }
  return [...new Set(names)].filter((name) => /^[A-Z]/.test(name));
}

function main(argv) {
  const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const root = option('--root') ? path.resolve(option('--root')) : path.resolve(__dirname, '../../..');
  const scope = option('--scope');
  const { components: manifest, exempt = [] } = JSON.parse(fs.readFileSync(path.join(root, 'apps/ui-kit/coverage.manifest.json'), 'utf8'));
  const exports = ['primitives', 'components'].flatMap((lib) => readExports(path.join(root, `libs/ui/${lib}/src/index.ts`)));
  const stories = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (/\.stories\.tsx?$/.test(entry.name)) stories.push(entry.name.split('.')[0]);
    }
  };
  walk(path.join(root, 'apps/ui-kit/src'));
  walk(path.join(root, 'libs/ui'));
  const snapshotDir = path.join(root, 'apps/ui-kit/snapshots');
  const baselines = fs.existsSync(snapshotDir) ? fs.readdirSync(snapshotDir) : [];
  let result;
  try {
    result = checkCoverage({ manifest, exempt, exports, stories, baselines, scope });
  } catch (error) {
    console.error(`coverage: ${error.message}`);
    process.exit(2);
  }
  const mark = (ok) => (ok ? 'ok' : 'MISSING');
  for (const c of result.checked) {
    console.log(`${c.component} (${c.group ?? 'unmapped'}): story ${mark(c.story)}, light ${mark(c.light)}, dark ${mark(c.dark)}`);
  }
  if (result.skipped.length) console.log(`skipped (exempt in manifest): ${result.skipped.join(', ')}`);
  console.log(`checked ${result.checked.length} component(s)${scope ? ` in scope ${scope}` : ''}`);
  for (const failure of result.failures) console.error(`coverage: ${failure}`);
  process.exit(result.failures.length ? 1 : 0);
}

if (require.main === module) main(process.argv.slice(2));
