import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createMlsStateStore, createSecretStore } from './secret-store.web';

const SENTINEL = 'SENTINEL-clear-text-0123456789';

/** Every value in every object store, as raw records (what a disk reader would see). */
async function dumpIndexedDb(factory: IDBFactory): Promise<unknown[]> {
  const dbs = await factory.databases();
  const out: unknown[] = [];
  for (const { name } of dbs) {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = factory.open(name!);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    for (const store of Array.from(db.objectStoreNames)) {
      const tx = db.transaction(store, 'readonly');
      const all = tx.objectStore(store).getAll();
      await new Promise<void>((res) => (tx.oncomplete = () => res()));
      out.push(...all.result);
    }
    db.close();
  }
  return out;
}

/** Bytes of all primitive/binary leaves, plus JSON of strings, concatenated for substring search. */
function flatten(v: unknown, acc: number[] = []): number[] {
  if (typeof v === 'string') acc.push(...new TextEncoder().encode(v));
  else if (v instanceof ArrayBuffer) acc.push(...new Uint8Array(v));
  else if (ArrayBuffer.isView(v)) acc.push(...new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  else if (v && typeof v === 'object' && !(v instanceof CryptoKey))
    for (const x of Object.values(v)) flatten(x, acc);
  return acc;
}
const contains = (haystack: number[], needle: string) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

describe('web SecretStore', () => {
  it('returns a stored secret from a new instance after "restart"', async () => {
    const idb = new IDBFactory();
    await createSecretStore({ indexedDB: idb }).set('refresh-token', 'tok-1');
    const restarted = createSecretStore({ indexedDB: idb });
    expect(await restarted.get('refresh-token')).toBe('tok-1');
  });

  it('returns null for a key that was never set', async () => {
    const s = createSecretStore({ indexedDB: new IDBFactory() });
    expect(await s.get('refresh-token')).toBeNull();
  });

  it('returns null after the secret is deleted, also from a new instance', async () => {
    const idb = new IDBFactory();
    const s = createSecretStore({ indexedDB: idb });
    await s.set('refresh-token', 'tok-1');
    await s.delete('refresh-token');
    expect(await s.get('refresh-token')).toBeNull();
    expect(await createSecretStore({ indexedDB: idb }).get('refresh-token')).toBeNull();
  });

  it('does not keep a secret in clear text in IndexedDB', async () => {
    const idb = new IDBFactory();
    await createSecretStore({ indexedDB: idb }).set('refresh-token', SENTINEL);
    const raw = await dumpIndexedDb(idb);
    expect(raw.length).toBeGreaterThan(0);
    expect(contains(flatten(raw), SENTINEL)).toBe(false);
  });
});

describe('web MlsStateStore', () => {
  const blob = new TextEncoder().encode(`mls-state:${SENTINEL}`);

  it('loads null before anything is saved', async () => {
    expect(await createMlsStateStore({ indexedDB: new IDBFactory() }).load()).toBeNull();
  });

  it('loads the saved blob from a new instance after "restart"', async () => {
    const idb = new IDBFactory();
    await createMlsStateStore({ indexedDB: idb }).save(blob);
    const loaded = await createMlsStateStore({ indexedDB: idb }).load();
    expect(Array.from(loaded!)).toEqual(Array.from(blob));
  });

  it('keeps the saved blob unreadable as clear text in IndexedDB', async () => {
    const idb = new IDBFactory();
    await createMlsStateStore({ indexedDB: idb }).save(blob);
    const raw = await dumpIndexedDb(idb);
    expect(raw.length).toBeGreaterThan(0);
    expect(contains(flatten(raw), SENTINEL)).toBe(false);
  });

  it('holds the encryption key as a non-extractable AES-GCM CryptoKey', async () => {
    const idb = new IDBFactory();
    await createMlsStateStore({ indexedDB: idb }).save(blob);
    const keys = (await dumpIndexedDb(idb)).filter((r): r is CryptoKey => r instanceof CryptoKey);
    expect(keys).toHaveLength(1);
    expect(keys[0].extractable).toBe(false);
    expect(keys[0].algorithm.name).toBe('AES-GCM');
    await expect(crypto.subtle.exportKey('raw', keys[0])).rejects.toThrow();
  });

  it('shares the vault key with SecretStore so one key protects both', async () => {
    const idb = new IDBFactory();
    await createSecretStore({ indexedDB: idb }).set('a', 'b');
    await createMlsStateStore({ indexedDB: idb }).save(blob);
    const keys = (await dumpIndexedDb(idb)).filter((r) => r instanceof CryptoKey);
    expect(keys).toHaveLength(1);
  });
});
