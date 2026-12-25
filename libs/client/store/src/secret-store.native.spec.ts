import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createMlsStateStore,
  createSecretStore,
  type SecureStoreLike,
} from './secret-store.native';
import { nodeOpenDb } from './test-support/node-sqlcipher';

const SENTINEL = 'SENTINEL-clear-text-0123456789';

/** In-memory stand-in for the Keychain/Keystore-backed module. */
const fakeSecureStore = (backing = new Map<string, string>()): SecureStoreLike & { backing: Map<string, string> } => ({
  backing,
  getItemAsync: async (k) => backing.get(k) ?? null,
  setItemAsync: async (k, v) => void backing.set(k, v),
  deleteItemAsync: async (k) => void backing.delete(k),
});

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'wt-store-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const diskBytes = () =>
  Buffer.concat(readdirSync(dir).map((f) => readFileSync(join(dir, f))));

describe('native SecretStore (expo-secure-store)', () => {
  it('returns a stored secret from a new instance after "restart"', async () => {
    const backing = new Map<string, string>();
    await createSecretStore({ secureStore: fakeSecureStore(backing) }).set('refresh-token', 'tok-1');
    const restarted = createSecretStore({ secureStore: fakeSecureStore(backing) });
    expect(await restarted.get('refresh-token')).toBe('tok-1');
  });

  it('returns null for a key that was never set', async () => {
    expect(await createSecretStore({ secureStore: fakeSecureStore() }).get('x')).toBeNull();
  });

  it('returns null after the secret is deleted', async () => {
    const backing = new Map<string, string>();
    const s = createSecretStore({ secureStore: fakeSecureStore(backing) });
    await s.set('refresh-token', 'tok-1');
    await s.delete('refresh-token');
    expect(await s.get('refresh-token')).toBeNull();
    expect(backing.size).toBe(0);
  });
});

describe('native MlsStateStore (SQLCipher)', () => {
  const blob = new TextEncoder().encode(`mls-state:${SENTINEL}`);
  const setup = (secrets = createSecretStore({ secureStore: fakeSecureStore() }), opened: Array<{ name: string; encryptionKey?: string }> = []) => ({
    secrets,
    opened,
    make: () => createMlsStateStore({ secrets, openDb: nodeOpenDb(dir, opened) }),
  });

  it('loads null before anything is saved', async () => {
    expect(await setup().make().load()).toBeNull();
  });

  it('loads the saved blob from a new instance after "restart"', async () => {
    const { make } = setup();
    await make().save(blob);
    const loaded = await make().load();
    expect(Array.from(loaded!)).toEqual(Array.from(blob));
  });

  it('keeps the saved blob unreadable as clear text in the database file', async () => {
    await setup().make().save(blob);
    const bytes = diskBytes();
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.includes(Buffer.from(SENTINEL))).toBe(false);
    // Control: the same bytes written without a key do show up, so the check can fail.
    const plain = nodeOpenDb(dir)({ name: 'control.db' });
    await plain.execute('CREATE TABLE t (b BLOB)');
    await plain.execute('INSERT INTO t VALUES (?)', [blob]);
    plain.close();
    expect(readFileSync(join(dir, 'control.db')).includes(Buffer.from(SENTINEL))).toBe(true);
  });

  it('opens the database with the storage key held in the SecretStore', async () => {
    const { make, secrets, opened } = setup();
    await make().save(blob);
    const key = await secrets.get('storage-key');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.every((o) => o.encryptionKey === key)).toBe(true);
  });

  it('reuses the same storage key across instances instead of minting a new one', async () => {
    const { make, secrets } = setup();
    await make().save(blob);
    const first = await secrets.get('storage-key');
    await make().load();
    expect(await secrets.get('storage-key')).toBe(first);
  });

  it('cannot read the database with a different key', async () => {
    const { make } = setup();
    await make().save(blob);
    const other = nodeOpenDb(dir)({ name: 'mls-state.db', encryptionKey: 'f'.repeat(64) });
    await expect(other.execute('SELECT * FROM mls_state')).rejects.toThrow();
    other.close();
  });

  it('starts empty again once the storage key is cleared', async () => {
    const { make, secrets } = setup();
    await make().save(blob);
    await secrets.delete('storage-key');
    // The old file is unreadable without its key; the store must not return stale or crash on it.
    expect(await make().load()).toBeNull();
  });
});
