import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';

const root = resolve(__dirname, '../../..');
const fixtures = join(root, 'tools/lint-fixtures');

// Lint a fixture file with the real root config. `ignore: false` bypasses the
// root config's fixture ignore, which keeps fixtures out of every `lint` target.
async function lintFixture(relativeFile: string) {
  const eslint = new ESLint({ cwd: root, ignore: false });
  const [result] = await eslint.lintFiles([join(fixtures, relativeFile)]);
  return result.messages;
}

describe('module boundaries', () => {
  beforeAll(() => {
    // The rule reads the Nx project graph from the workspace cache.
    execFileSync('pnpm', ['nx', 'show', 'projects'], { cwd: root, stdio: 'pipe' });
  }, 120_000);

  it('rejects a scope:client lib importing a scope:server lib', async () => {
    const messages = await lintFixture('client-imports-server/client-lib/src/index.ts');
    const boundary = messages.filter((m) => m.ruleId === '@nx/enforce-module-boundaries');
    expect(boundary.length).toBeGreaterThan(0);
    expect(boundary.every((m) => m.severity === 2)).toBe(true);
    expect(boundary[0].message).toMatch(/"scope:client" can only depend on libs tagged with/);
  }, 120_000);

  it('rejects a type:app project importing another type:app project', async () => {
    const messages = await lintFixture('app-imports-app/app-a/src/index.ts');
    const boundary = messages.filter((m) => m.ruleId === '@nx/enforce-module-boundaries');
    expect(boundary.length).toBeGreaterThan(0);
    expect(boundary.every((m) => m.severity === 2)).toBe(true);
    expect(boundary[0].message).toMatch(/Imports of apps are forbidden/);
  }, 120_000);

  it('gives every real project a type: and a scope: tag', () => {
    const missing: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.nx', 'dist', 'lint-fixtures', '.git'].includes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name === 'project.json') {
          const tags: string[] = JSON.parse(readFileSync(path, 'utf8')).tags ?? [];
          if (!tags.some((t) => t.startsWith('type:')) || !tags.some((t) => t.startsWith('scope:'))) {
            missing.push(path);
          }
        }
      }
    };
    walk(root);
    expect(missing).toEqual([]);
  });
});
