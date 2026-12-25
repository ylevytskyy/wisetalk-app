import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Metro and jest-expo resolve './secret-store' to secret-store.native.ts or secret-store.web.ts on a device or in a browser, so a
// platform file that value-imports its own base module imports itself, and a value that only the base file exports (SECRET_KEYS)
// comes out undefined at runtime. Vitest has no platform extensions, so the unit specs can not see it; this reads the sources.
const dir = join(import.meta.dirname);
const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));

describe('platform file imports', () => {
  it('has no platform file that imports a value from its own base module', () => {
    const offenders = sources
      .filter((f) => /\.(native|web)\.ts$/.test(f))
      .flatMap((f) => {
        const base = f.replace(/\.(native|web)\.ts$/, '');
        const own = new RegExp(`import\\s+(?!type\\b)[^;]*from\\s+'\\./${base}'`);
        return own.test(readFileSync(join(dir, f), 'utf8')) ? [f] : [];
      });

    expect(offenders).toEqual([]);
  });

  it('exports SECRET_KEYS from a module that has no platform variant', () => {
    const index = readFileSync(join(dir, 'index.ts'), 'utf8');
    const source = /SECRET_KEYS[^;]*from\s+'\.\/([\w.-]+)'/.exec(index)?.[1];

    expect(source).toBeDefined();
    expect(sources.filter((f) => f.startsWith(`${source}.native`) || f.startsWith(`${source}.web`))).toEqual([]);
  });
});
