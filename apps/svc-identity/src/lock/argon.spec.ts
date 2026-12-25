import { describe, expect, it } from 'vitest';
import { argon2id, DEFAULT_ARGON2_PARAMS, hashPin, resolveArgon2Params, verifyPin, type Argon2Params } from './argon';

/** Cheap parameters for tests; production defaults are DEFAULT_ARGON2_PARAMS. */
const CHEAP: Argon2Params = { memoryKiB: 64, passes: 1, parallelism: 1 };
const PEPPER = Buffer.alloc(32, 9);

describe('argon2id', () => {
  // RFC 9106 section 5.3 (Argon2id test vector), an independent known answer: password 32x01, salt 16x02, secret 8x03,
  // associated data 12x04, 32 KiB, 3 passes, 4 lanes, 32-byte tag.
  it('reproduces the RFC 9106 Argon2id test vector', async () => {
    const tag = await argon2id({
      message: Buffer.alloc(32, 1),
      salt: Buffer.alloc(16, 2),
      secret: Buffer.alloc(8, 3),
      associatedData: Buffer.alloc(12, 4),
      params: { memoryKiB: 32, passes: 3, parallelism: 4 },
      tagLength: 32,
    });

    expect(tag.toString('hex')).toBe('0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659');
  });
});

describe('hashPin / verifyPin', () => {
  it('stores an Argon2id string with its parameters and a salt, and nothing of the PIN', async () => {
    const stored = await hashPin('482915', { pepper: PEPPER, params: CHEAP });

    expect(stored).toMatch(/^\$argon2id\$v=19\$m=64,t=1,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(stored).not.toContain('482915');
  });

  it('uses a fresh salt for every hash, so one PIN never hashes the same twice', async () => {
    const a = await hashPin('482915', { pepper: PEPPER, params: CHEAP });
    const b = await hashPin('482915', { pepper: PEPPER, params: CHEAP });

    expect(a).not.toBe(b);
    expect(a.split('$')[4]).not.toBe(b.split('$')[4]);
  });

  it('accepts the right PIN and refuses a wrong one', async () => {
    const stored = await hashPin('482915', { pepper: PEPPER, params: CHEAP });

    expect(await verifyPin('482915', stored, { pepper: PEPPER })).toBe(true);
    expect(await verifyPin('482916', stored, { pepper: PEPPER })).toBe(false);
  });

  it('refuses the right PIN under another pepper (the pepper lives outside the database)', async () => {
    const stored = await hashPin('482915', { pepper: PEPPER, params: CHEAP });

    expect(await verifyPin('482915', stored, { pepper: Buffer.alloc(32, 8) })).toBe(false);
  });

  it('checks a hash with the parameters stored in it, not the current defaults', async () => {
    const stored = await hashPin('482915', { pepper: PEPPER, params: { memoryKiB: 128, passes: 2, parallelism: 2 } });

    expect(stored).toContain('$m=128,t=2,p=2$');
    expect(await verifyPin('482915', stored, { pepper: PEPPER })).toBe(true);
  });

  it.each(['', 'plain-text', '$argon2i$v=19$m=64,t=1,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '$argon2id$v=19$m=999999999,t=1,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'])(
    'answers false, never throws, for a stored value that is not one of ours (%j)',
    async (stored) => {
      expect(await verifyPin('482915', stored, { pepper: PEPPER })).toBe(false);
    },
  );
});

describe('resolveArgon2Params', () => {
  it('has production defaults at or above the RFC 9106 second recommended option', () => {
    expect(DEFAULT_ARGON2_PARAMS).toEqual({ memoryKiB: 65536, passes: 3, parallelism: 4 });
  });

  it('ignores every override outside NODE_ENV=test, so production can not be weakened by environment', () => {
    const env = { NODE_ENV: 'production', PIN_ARGON2_MEMORY_KIB: '64', PIN_ARGON2_PASSES: '1', PIN_ARGON2_PARALLELISM: '1' };

    expect(resolveArgon2Params(env)).toEqual(DEFAULT_ARGON2_PARAMS);
    expect(resolveArgon2Params({ PIN_ARGON2_MEMORY_KIB: '64' })).toEqual(DEFAULT_ARGON2_PARAMS);
  });

  it('honours the overrides under NODE_ENV=test', () => {
    const env = { NODE_ENV: 'test', PIN_ARGON2_MEMORY_KIB: '64', PIN_ARGON2_PASSES: '1', PIN_ARGON2_PARALLELISM: '1' };

    expect(resolveArgon2Params(env)).toEqual(CHEAP);
  });

  it('refuses a malformed override under NODE_ENV=test instead of guessing', () => {
    expect(() => resolveArgon2Params({ NODE_ENV: 'test', PIN_ARGON2_PASSES: 'many' })).toThrow(/PIN_ARGON2_PASSES/);
  });
});
