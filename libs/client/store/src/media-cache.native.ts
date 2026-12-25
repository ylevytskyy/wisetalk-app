import type {
  CachedMediaEntry,
  MediaCache,
  MediaCacheCipher,
  MediaCacheFileSystem,
} from './media-cache';

export interface NativeMediaCacheOptions {
  cipher: MediaCacheCipher;
  fs: MediaCacheFileSystem;
  /** Maximum cached plaintext bytes before LRU eviction. Defaults to 256 MiB. */
  maxBytes?: number;
  /** Base directory path within the provided filesystem adapter. */
  baseDir?: string;
  /** Optional clock override for deterministic LRU ordering in tests. */
  now?: () => number;
}

interface IndexEntry {
  fileName: string;
  byteSize: number;
  lastAccessedAt: number;
  accessSeq: number;
}

interface CacheIndex {
  nextSeq: number;
  entries: Record<string, IndexEntry>;
}

const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const DEFAULT_BASE_DIR = 'wisetalk-media-cache';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function blobFileName(blobId: string): string {
  return `${toHex(encoder.encode(blobId))}.enc`;
}

function joinPath(base: string, ...parts: string[]): string {
  const cleanBase = base.replace(/\/+$/, '');
  const cleanParts = parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter((p) => p.length > 0);
  return [cleanBase, ...cleanParts].join('/');
}

function packEntry(mimeType: string, plaintext: Uint8Array): Uint8Array {
  const mimeBytes = encoder.encode(mimeType);
  const packed = new Uint8Array(4 + mimeBytes.byteLength + plaintext.byteLength);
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

export async function createMediaCache(options: NativeMediaCacheOptions): Promise<MediaCache> {
  if (!options?.cipher || !options?.fs) {
    throw new Error('client-store: native MediaCache requires cipher and fs dependencies');
  }

  const { cipher, fs } = options;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const now = options.now ?? (() => Date.now());

  const blobsDir = joinPath(baseDir, 'blobs');
  const tmpDir = joinPath(baseDir, 'tmp');
  const indexPath = joinPath(baseDir, 'index.enc');

  await fs.makeDir(baseDir);
  await fs.makeDir(blobsDir);

  let index: CacheIndex = { nextSeq: 0, entries: {} };
  const rawIndex = await fs.readFile(indexPath);
  if (rawIndex) {
    const plainIndex = await cipher.decrypt(rawIndex);
    const parsed = JSON.parse(decoder.decode(plainIndex)) as Partial<CacheIndex>;
    index = {
      nextSeq: typeof parsed.nextSeq === 'number' ? parsed.nextSeq : 0,
      entries: parsed.entries && typeof parsed.entries === 'object' ? { ...parsed.entries } : {},
    };
  }

  async function saveIndex(): Promise<void> {
    const encrypted = await cipher.encrypt(encoder.encode(JSON.stringify(index)));
    await fs.writeFile(indexPath, encrypted);
  }

  async function evictIfNeeded(keepBlobId: string): Promise<void> {
    const all = Object.entries(index.entries);
    let totalBytes = all.reduce((sum, [, entry]) => sum + entry.byteSize, 0);
    if (totalBytes <= maxBytes) return;

    const candidates = all
      .filter(([id]) => id !== keepBlobId)
      .sort(
        ([, a], [, b]) =>
          a.lastAccessedAt - b.lastAccessedAt || a.accessSeq - b.accessSeq,
      );

    for (const [id, entry] of candidates) {
      if (totalBytes <= maxBytes) break;
      await fs.deleteFile(joinPath(blobsDir, entry.fileName));
      delete index.entries[id];
      totalBytes -= entry.byteSize;
    }
  }

  return {
    async put(blobId, mimeType, plaintext) {
      const fileName = blobFileName(blobId);
      const encrypted = await cipher.encrypt(packEntry(mimeType, plaintext));
      await fs.writeFile(joinPath(blobsDir, fileName), encrypted);

      index.nextSeq += 1;
      index.entries[blobId] = {
        fileName,
        byteSize: plaintext.byteLength,
        lastAccessedAt: now(),
        accessSeq: index.nextSeq,
      };

      await evictIfNeeded(blobId);
      await saveIndex();
    },

    async get(blobId) {
      const entry = index.entries[blobId];
      if (!entry) return null;

      const ciphertext = await fs.readFile(joinPath(blobsDir, entry.fileName));
      if (!ciphertext) {
        delete index.entries[blobId];
        await saveIndex();
        return null;
      }

      const plain = await cipher.decrypt(ciphertext);
      const unpacked = unpackEntry(plain);

      index.nextSeq += 1;
      index.entries[blobId] = {
        ...entry,
        lastAccessedAt: now(),
        accessSeq: index.nextSeq,
      };
      await saveIndex();
      return unpacked;
    },

    async has(blobId) {
      return Object.prototype.hasOwnProperty.call(index.entries, blobId);
    },

    async delete(blobId) {
      const entry = index.entries[blobId];
      if (!entry) return;
      await fs.deleteFile(joinPath(blobsDir, entry.fileName));
      delete index.entries[blobId];
      await saveIndex();
    },

    async purgeTempFiles() {
      await fs.deleteDir(tmpDir);
    },

    async clearAll() {
      await fs.deleteDir(blobsDir);
      await fs.deleteDir(tmpDir);
      await fs.deleteFile(indexPath);
      await fs.makeDir(blobsDir);
      index = { nextSeq: 0, entries: {} };
    },
  };
}
