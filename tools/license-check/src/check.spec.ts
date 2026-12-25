import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWLIST, evaluate } from './check.mjs';

const root = resolve(__dirname, '../../..');
const cli = resolve(root, 'tools/license-check/cli.mjs');
const pkgs = (license: string | string[]) => ({ 'pkg@1.0.0': { licenses: license } });
const bad = (license: string | string[]) => evaluate(pkgs(license), ALLOWLIST).map((v) => v.name);

describe('license evaluate', () => {
  it('accepts every allowlisted id', () => {
    for (const id of ALLOWLIST) expect(bad(id)).toEqual([]);
  });

  it('allows CC0-1.0 but not other Creative Commons ids', () => {
    expect(bad('CC0-1.0')).toEqual([]);
    expect(bad('CC-BY-NC-4.0')).toEqual(['pkg@1.0.0']);
  });

  it('skips only an exact name@version exception', () => {
    const ex = { 'pkg@1.0.0': 'LICENSE file read, MIT' };
    expect(evaluate(pkgs('MIT*'), ALLOWLIST, ex)).toEqual([]);
    expect(evaluate({ 'pkg@1.0.1': { licenses: 'MIT*' } }, ALLOWLIST, ex).map((v) => v.name)).toEqual(['pkg@1.0.1']);
    expect(evaluate(pkgs('MIT*'), ALLOWLIST, {}).map((v) => v.name)).toEqual(['pkg@1.0.0']);
  });

  it('rejects GPL-3.0 and names the package', () => {
    expect(bad('GPL-3.0')).toEqual(['pkg@1.0.0']);
  });

  it('does not let GPL inside LGPL, AGPL or GPL-3.0-or-later match', () => {
    for (const id of ['LGPL-3.0', 'AGPL-3.0', 'GPL-3.0-or-later', 'MIT-0-GPL']) {
      expect(bad(id)).toEqual(['pkg@1.0.0']);
    }
  });

  it('takes the permissive side of a dual license', () => {
    expect(bad('(MIT OR GPL-3.0)')).toEqual([]);
    expect(bad('GPL-3.0 OR Apache-2.0')).toEqual([]);
  });

  it('rejects a dual license when both sides are outside the allowlist', () => {
    expect(bad('(GPL-3.0 OR LGPL-3.0)')).toEqual(['pkg@1.0.0']);
  });

  it('requires every side of an AND expression to be allowed', () => {
    expect(bad('(MIT AND GPL-3.0)')).toEqual(['pkg@1.0.0']);
    expect(bad('(MIT AND ISC)')).toEqual([]);
  });

  it('applies parentheses and gives AND precedence over OR', () => {
    expect(bad('(MIT OR ISC) AND GPL-3.0')).toEqual(['pkg@1.0.0']);
    expect(bad('(MIT OR GPL-3.0) AND ISC')).toEqual([]);
    expect(bad('MIT AND GPL-3.0')).toEqual(['pkg@1.0.0']);
    expect(bad('GPL-3.0 OR MIT AND ISC')).toEqual([]);
    expect(bad('GPL-3.0 OR MIT AND LGPL-3.0')).toEqual(['pkg@1.0.0']);
    for (const id of ['LGPL-3.0', 'AGPL-3.0']) expect(bad(`MIT AND ${id}`)).toEqual(['pkg@1.0.0']);
  });

  it('rejects guessed (starred), unknown and missing licenses', () => {
    for (const id of ['MIT*', 'UNKNOWN', 'UNLICENSED', '']) expect(bad(id)).toEqual(['pkg@1.0.0']);
  });

  it('accepts a license array when one entry is allowed, rejects when none is', () => {
    expect(bad(['GPL-3.0', 'MIT'])).toEqual([]);
    expect(bad(['GPL-3.0', 'LGPL-3.0'])).toEqual(['pkg@1.0.0']);
  });
});

describe('license CLI', () => {
  it('exits 0 on the real tree', () => {
    execFileSync('node', [cli], { cwd: root, stdio: 'pipe' });
  }, 60_000);

  it('exits non-zero and names the package on the GPL-3.0 fixture', () => {
    const r = spawnSync('node', [cli, '--start', 'tools/license-fixtures/gpl'], { cwd: root, encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toContain('gpl-pkg@1.0.0');
    expect(r.stderr + r.stdout).toContain('GPL-3.0');
  }, 60_000);

  it('says it excluded dev dependencies', () => {
    const out = execFileSync('node', [cli], { cwd: root, encoding: 'utf8' });
    expect(out).toMatch(/excluded \d+ dev-only package/);
  }, 60_000);
});
