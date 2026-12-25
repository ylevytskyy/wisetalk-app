import type { CachedMediaEntry, MediaCache, MediaCacheOptions } from './media-cache';

const DEFAULT_DB_NAME = 'wisetalk-media';
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const KEYS = 'keys';
const ENTRIES = 'entries';
const VAULT_KEY = 'vault';
const IV_BYTES = 12;

interface SealedMediaRecord {
  iv: Uint8Array<ArrayBuffer>;
  ct: Uint8Array<ArrayBuffer>;
  byteSize: number;
  lastAccessedAt: number;
  accessSeq: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const wrap = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });

function packEntry(mimeType: string, plaintext: Uint8Array): Uint8Array<ArrayBuffer> {
  const mimeBytes = encoder.encode(mimeType);
  const packed = new Uint8Array(new ArrayBuffer(4 + mimeBytes.byteLength + plaintext.byteLength));
  new DataView(packed.buffer).setUint32(0, mimeBytes.byteLength, false);
  packed.set(mimeBytes, 4);
  packed.set(plaintext, 4 + mimeBytes.byteLength);
  return packed;
}

function unpackEntry(plain: Uint8Array): CachedMediaEntry {
  if (plain.byteLength < 4) {
    throw new Error('client-store: corrupted media cache entry');
  }
  const mimeLen = new DataView(plain.buffer, plain.byteOffset, 4).getUint32(0, false);
  if (4 + mimeLen > plain.byteLength) {
    throw new Error('client-store: corrupted media cache entry header');
  }
  const mimeType = decoder.decode(plain.subarray(4, 4 + mimeLen));
  const bytes = plain.slice(4 + mimeLen);
  return { mimeType, bytes };
}

class MediaVault {
  private readonly idb: IDBFactory;
  private readonly subtle: SubtleCrypto;
  private readonly rng: Crypto;
  private readonly dbName: string;
  private db?: Promise<IDBDatabase>;
  private key?: Promise<CryptoKey>;

  constructor(options: MediaCacheOptions) {
    const idb = options.indexedDB ?? globalThis.indexedDB;
    const c = options.crypto ?? globalThis.crypto;
    if (!idb || !c?.subtle) throw new Error('client-store: IndexedDB and WebCrypto are required');
    this.idb = idb;
    this.rng = c;
    this.subtle = c.subtle;
    this.dbName = options.dbName ?? DEFAULT_DB_NAME;
  }

  open(): Promise<IDBDatabase> {
    this.db ??= new Promise((res, rej) => {
      const req = this.idb.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS);
        if (!db.objectStoreNames.contains(ENTRIES)) db.createObjectStore(ENTRIES);
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    return this.db;
  }

  private async cryptoKey(): Promise<CryptoKey> {
    this.key ??= (async () => {
      const db = await this.open();
      const existing = await wrap<CryptoKey | undefined>(
        db.transaction(KEYS, 'readonly').objectStore(KEYS).get(VAULT_KEY),
      );
      if (existing) return existing;
      const fresh = await this.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      const tx = db.transaction(KEYS, 'readwrite');
      tx.objectStore(KEYS).add(fresh, VAULT_KEY).onerror = (e) => e.preventDefault();
      await done(tx);
      return wrap<CryptoKey>(db.transaction(KEYS, 'readonly').objectStore(KEYS).get(VAULT_KEY));
    })();
    return this.key;
  }

  async seal(blobId: string, mimeType: string, plaintext: Uint8Array): Promise<{ iv: Uint8Array<ArrayBuffer>; ct: Uint8Array<ArrayBuffer> }> {
    const key = await this.cryptoKey();
    const iv = this.rng.getRandomValues(new Uint8Array(new ArrayBuffer(IV_BYTES)));
    const additionalData = encoder.encode(`${ENTRIES}/${blobId}`);
    const packed = packEntry(mimeType, plaintext);
    const ct = new Uint8Array(
      await this.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, packed),
    );
    return { iv, ct };
  }

  async unseal(blobId: string, record: SealedMediaRecord): Promise<CachedMediaEntry> {
    const key = await this.cryptoKey();
    const additionalData = encoder.encode(`${ENTRIES}/${blobId}`);
    const plain = new Uint8Array(
      await this.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData }, key, record.ct),
    );
    return unpackEntry(plain);
  }

  async listEntries(): Promise<Array<{ key: string; record: SealedMediaRecord }>> {
    const db = await this.open();
    return new Promise((res, rej) => {
      const out: Array<{ key: string; record: SealedMediaRecord }> = [];
      const tx = db.transaction(ENTRIES, 'readonly');
      const req = tx.objectStore(ENTRIES).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          res(out);
          return;
        }
        out.push({ key: String(cursor.key), record: cursor.value as SealedMediaRecord });
        cursor.continue();
      };
      req.onerror = () => rej(req.error);
    });
  }
}

export async function createMediaCache(options: MediaCacheOptions = {}): Promise<MediaCache> {
  const vault = new MediaVault(options);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const now = options.now ?? (() => Date.now());

  const db = await vault.open();
  const initial = await vault.listEntries();
  let seq = initial.reduce((max, item) => Math.max(max, item.record.accessSeq ?? 0), 0);

  async function evictIfNeeded(keepBlobId: string): Promise<void> {
    const all = await vault.listEntries();
    let totalBytes = all.reduce((sum, item) => sum + item.record.byteSize, 0);
    if (totalBytes <= maxBytes) return;

    const candidates = all
      .filter((item) => item.key !== keepBlobId)
      .sort(
        (a, b) =>
          a.record.lastAccessedAt - b.record.lastAccessedAt ||
          a.record.accessSeq - b.record.accessSeq,
      );

    const toDelete: string[] = [];
    for (const candidate of candidates) {
      if (totalBytes <= maxBytes) break;
      toDelete.push(candidate.key);
      totalBytes -= candidate.record.byteSize;
    }

    if (toDelete.length > 0) {
      const tx = db.transaction(ENTRIES, 'readwrite');
      const store = tx.objectStore(ENTRIES);
      for (const key of toDelete) {
        store.delete(key);
      }
      await done(tx);
    }
  }

  return {
    async put(blobId, mimeType, plaintext) {
      const { iv, ct } = await vault.seal(blobId, mimeType, plaintext);
      const record: SealedMediaRecord = {
        iv,
        ct,
        byteSize: plaintext.byteLength,
        lastAccessedAt: now(),
        accessSeq: ++seq,
      };
      const tx = db.transaction(ENTRIES, 'readwrite');
      tx.objectStore(ENTRIES).put(record, blobId);
      await done(tx);
      await evictIfNeeded(blobId);
    },

    async get(blobId) {
      const record = await wrap<SealedMediaRecord | undefined>(
        db.transaction(ENTRIES, 'readonly').objectStore(ENTRIES).get(blobId),
      );
      if (!record) return null;
      const entry = await vault.unseal(blobId, record);
      const updated: SealedMediaRecord = {
        ...record,
        lastAccessedAt: now(),
        accessSeq: ++seq,
      };
      const tx = db.transaction(ENTRIES, 'readwrite');
      tx.objectStore(ENTRIES).put(updated, blobId);
      await done(tx);
      return entry;
    },

    async has(blobId) {
      const key = await wrap<IDBValidKey | undefined>(
        db.transaction(ENTRIES, 'readonly').objectStore(ENTRIES).getKey(blobId),
      );
      return key !== undefined;
    },

    async delete(blobId) {
      const tx = db.transaction(ENTRIES, 'readwrite');
      tx.objectStore(ENTRIES).delete(blobId);
      await done(tx);
    },

    async purgeTempFiles() {
      // Web uses in-memory blob: URLs; there are no on-disk temp files to purge.
    },

    async clearAll() {
      const tx = db.transaction(ENTRIES, 'readwrite');
      tx.objectStore(ENTRIES).clear();
      await done(tx);
    },
  };
}
