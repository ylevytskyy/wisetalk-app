import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createMediaCache } from './media-cache.web';

const SENTINEL_BYTES = 'SENTINEL_MEDIA_PAYLOAD_BYTES_4242';
const SENTINEL_MIME = 'application/x-sentinel-secret-mime-4242';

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

function flatten(v: unknown, acc: number[] = []): number[] {
  if (typeof v === 'string') acc.push(...new TextEncoder().encode(v));
  else if (v instanceof ArrayBuffer) acc.push(...new Uint8Array(v));
  else if (ArrayBuffer.isView(v)) acc.push(...new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  else if (v && typeof v === 'object' && !(v instanceof CryptoKey)) {
    for (const x of Object.values(v)) flatten(x, acc);
  }
  return acc;
}

const contains = (haystack: number[], needle: string) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

describe('web MediaCache (IndexedDB + WebCrypto AES-GCM)', () => {
  it('round-trips put/get/has/delete/clearAll and persists across reopen', async () => {
    const idb = new IDBFactory();
    const cache = await createMediaCache({ indexedDB: idb });

    expect(await cache.has('missing')).toBe(false);
    expect(await cache.get('missing')).toBeNull();

    const payload = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 255]);
    await cache.put('blob-1', 'image/webp', payload);
    await cache.put('blob-empty', 'application/octet-stream', new Uint8Array(0));

    expect(await cache.has('blob-1')).toBe(true);
    expect(await cache.has('blob-empty')).toBe(true);

    const reopened = await createMediaCache({ indexedDB: idb });
    const got1 = await reopened.get('blob-1');
    expect(got1).not.toBeNull();
    expect(got1!.mimeType).toBe('image/webp');
    expect(Array.from(got1!.bytes)).toEqual(Array.from(payload));

    const gotEmpty = await reopened.get('blob-empty');
    expect(gotEmpty).not.toBeNull();
    expect(gotEmpty!.mimeType).toBe('application/octet-stream');
    expect(gotEmpty!.bytes.byteLength).toBe(0);

    await reopened.delete('blob-1');
    expect(await reopened.has('blob-1')).toBe(false);
    expect(await reopened.get('blob-1')).toBeNull();
    await expect(reopened.delete('missing')).resolves.toBeUndefined();

    await expect(reopened.purgeTempFiles()).resolves.toBeUndefined();

    await reopened.clearAll();
    expect(await reopened.has('blob-empty')).toBe(false);
    expect(await reopened.get('blob-empty')).toBeNull();
  });

  it('stores zero plaintext sentinel bytes or MIME strings in raw IndexedDB and uses non-extractable AES-GCM key with fresh IVs', async () => {
    const idb = new IDBFactory();
    const cache = await createMediaCache({ indexedDB: idb });

    const bytes = new TextEncoder().encode(SENTINEL_BYTES);
    await cache.put('blob-sec-1', SENTINEL_MIME, bytes);
    await cache.put('blob-sec-2', SENTINEL_MIME, bytes);

    const raw = await dumpIndexedDb(idb);
    expect(raw.length).toBeGreaterThan(0);

    const flat = flatten(raw);
    expect(contains(flat, SENTINEL_BYTES)).toBe(false);
    expect(contains(flat, SENTINEL_MIME)).toBe(false);

    const keys = raw.filter((r): r is CryptoKey => r instanceof CryptoKey);
    expect(keys).toHaveLength(1);
    expect(keys[0].extractable).toBe(false);
    expect(keys[0].algorithm.name).toBe('AES-GCM');
    await expect(crypto.subtle.exportKey('raw', keys[0])).rejects.toThrow();

    // Fresh 12-byte IV per entry
    const records = raw.filter(
      (r): r is { iv: Uint8Array; ct: Uint8Array } =>
        Boolean(r) && typeof r === 'object' && !(r instanceof CryptoKey) && 'iv' in (r as object),
    );
    expect(records).toHaveLength(2);
    expect(records[0].iv.byteLength).toBe(12);
    expect(records[1].iv.byteLength).toBe(12);
    expect(Buffer.from(records[0].iv).equals(Buffer.from(records[1].iv))).toBe(false);
  });

  it('enforces LRU eviction when stored bytes exceed maxBytes and updates recency on get/put', async () => {
    const idb = new IDBFactory();
    let tick = 1000;
    const cache = await createMediaCache({
      indexedDB: idb,
      maxBytes: 100,
      now: () => (tick += 10),
    });

    await cache.put('blob-a', 'image/png', new Uint8Array(40));
    await cache.put('blob-b', 'image/png', new Uint8Array(40));
    // Touch A so B becomes least-recently-used
    expect(await cache.get('blob-a')).not.toBeNull();

    // Total would be 120 > 100 -> evict B (LRU), keep A and C
    await cache.put('blob-c', 'image/png', new Uint8Array(40));
    expect(await cache.has('blob-b')).toBe(false);
    expect(await cache.has('blob-a')).toBe(true);
    expect(await cache.has('blob-c')).toBe(true);

    // Overwriting A with 50 bytes keeps total at 90 <= 100 and makes A newest
    await cache.put('blob-a', 'image/png', new Uint8Array(50));
    expect(await cache.has('blob-a')).toBe(true);
    expect(await cache.has('blob-c')).toBe(true);

    // Adding D (50 bytes) -> total 140 > 100 -> evict C (40 bytes), leaving A (50) + D (50) = 100
    await cache.put('blob-d', 'image/png', new Uint8Array(50));
    expect(await cache.has('blob-c')).toBe(false);
    expect(await cache.has('blob-a')).toBe(true);
    expect(await cache.has('blob-d')).toBe(true);
  });
});
