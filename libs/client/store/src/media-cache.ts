/**
 * Platform files are picked by the bundler (`media-cache.native.ts`, `media-cache.web.ts`);
 * this file holds the shared contract and the fallback used where neither applies.
 * Platform files must only `import type` from this file to avoid self-import cycles in Metro.
 */

export interface CachedMediaEntry {
  mimeType: string;
  bytes: Uint8Array;
}

export interface MediaCache {
  put(blobId: string, mimeType: string, plaintext: Uint8Array): Promise<void>;
  get(blobId: string): Promise<CachedMediaEntry | null>;
  has(blobId: string): Promise<boolean>;
  delete(blobId: string): Promise<void>;
  purgeTempFiles(): Promise<void>;
  clearAll(): Promise<void>;
}

export interface MediaCacheCipher {
  encrypt(plaintext: Uint8Array): Promise<Uint8Array>;
  decrypt(ciphertext: Uint8Array): Promise<Uint8Array>;
}

export interface MediaCacheFileSystem {
  readFile(path: string): Promise<Uint8Array | null>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  deleteFile(path: string): Promise<void>;
  listDir(dir: string): Promise<string[]>;
  makeDir(dir: string): Promise<void>;
  deleteDir(dir: string): Promise<void>;
}

export interface MediaCacheOptions {
  /** Maximum cached plaintext bytes before LRU eviction. Defaults to 256 MiB. */
  maxBytes?: number;
  /** Optional clock override for deterministic LRU ordering in tests. */
  now?: () => number;
  /** Web-only overrides. */
  indexedDB?: IDBFactory;
  crypto?: Crypto;
  dbName?: string;
  /** Native-only dependencies (injected by mobile bootstrap). */
  cipher?: MediaCacheCipher;
  fs?: MediaCacheFileSystem;
  baseDir?: string;
}

export async function createMediaCache(options?: MediaCacheOptions): Promise<MediaCache> {
  void options;
  throw new Error('client-store: no platform implementation (expected .native or .web)');
}
