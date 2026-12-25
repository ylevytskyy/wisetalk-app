// Bundles a Nest app for node: node_modules stay external, workspace libs are inlined
// through tsconfig paths. Usage: node tools/scripts/build-app.mjs <projectRoot> <entry>... [--copy <srcDir>]
import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const [projectRoot, ...rest] = process.argv.slice(2);
const copyAt = rest.indexOf('--copy');
const entries = copyAt === -1 ? rest : rest.slice(0, copyAt);
const copies = copyAt === -1 ? [] : rest.slice(copyAt + 1);
if (!projectRoot || entries.length === 0) {
  console.error('usage: build-app.mjs <projectRoot> <entry>... [--copy <srcDir>...]');
  process.exit(2);
}

const root = resolve(import.meta.dirname, '../..');
const outdir = join(root, 'dist', projectRoot);
rmSync(outdir, { recursive: true, force: true });

await build({
  absWorkingDir: root,
  entryPoints: entries.map((e) => join(projectRoot, e)),
  outdir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  outExtension: { '.js': '.mjs' }, // dist has no package.json with type=module
  target: 'node24',
  packages: 'external',
  sourcemap: true,
  tsconfig: join(projectRoot, 'tsconfig.app.json'),
  logLevel: 'info',
});

for (const dir of copies) cpSync(join(root, projectRoot, dir), join(outdir, basename(dir)), { recursive: true });
