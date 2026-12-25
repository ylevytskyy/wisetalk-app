import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../scripts/ac12-service-generator.sh');

// Runs a copy of the script in a throwaway repo root whose `node` and `pnpm` are recorders, so the guard paths can be observed
// without a database and without touching the real tree.
describe('ac12 script guards', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ac12-'));
    mkdirSync(join(root, 'tools/scripts'), { recursive: true });
    cpSync(script, join(root, 'tools/scripts/ac12-service-generator.sh'));
    mkdirSync(join(root, 'apps/svc-echo'), { recursive: true });
    writeFileSync(join(root, 'apps/svc-echo/marker.txt'), 'keep');
    writeFileSync(join(root, 'env'), 'POSTGRES_PASSWORD=unused\n');
    mkdirSync(join(root, 'bin'));
    for (const tool of ['node', 'pnpm', 'pkill']) {
      writeFileSync(join(root, 'bin', tool), `#!/bin/sh\necho "${tool} $*" >> "${root}/calls.log"\nexit 0\n`);
      chmodSync(join(root, 'bin', tool), 0o755);
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (name: string) =>
    spawnSync('bash', [join(root, 'tools/scripts/ac12-service-generator.sh'), name], {
      encoding: 'utf-8',
      env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, ENV_FILE: join(root, 'env') },
    });
  const calls = () => (existsSync(join(root, 'calls.log')) ? readFileSync(join(root, 'calls.log'), 'utf-8') : '');

  it('exits 2 for an existing service and leaves its directory and database untouched', () => {
    const res = run('svc-echo');

    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/already exists/);
    expect(readFileSync(join(root, 'apps/svc-echo/marker.txt'), 'utf-8')).toBe('keep');
    expect(calls()).toBe('');
  });

  it.each(['foo', '../svc-x', 'svc-Foo', 'svc-', ''])('exits 2 for the invalid name "%s" without running anything', (name) => {
    const res = run(name);

    expect(res.status).toBe(2);
    expect(calls()).toBe('');
    expect(existsSync(join(root, 'apps/svc-echo/marker.txt'))).toBe(true);
  });
});
