import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MediaCacheCipher, MediaCacheFileSystem } from './media-cache';
import { createMediaCache } from './media-cache.native';

const SENTINEL_BYTES = 'SENTINEL_NATIVE_MEDIA_BYTES_7733';
const SENTINEL_MIME = 'application/x-sentinel-native-mime-7733';

function createNodeAesGcmCipher(key = randomBytes(32)): MediaCacheCipher {
  return {
    async encrypt(plaintext: Uint8Array): Promise<Uint8Array> {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      return new Uint8Array(Buffer.concat([iv, tag, ct]));
    },
    async decrypt(ciphertext: Uint8Array): Promise<Uint8Array> {
      const buf = Buffer.from(ciphertext);
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const ct = buf.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]));
    },
  };
}

function createNodeFileSystem(rootDir: string): MediaCacheFileSystem {
  const resolve = (p: string) => (p.startsWith(rootDir) ? p : join(rootDir, p));
  return {
    async readFile(path) {
      try {
        return new Uint8Array(readFileSync(resolve(path)));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    async writeFile(path, data) {
      const full = resolve(path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, data);
    },
    async deleteFile(path) {
      rmSync(resolve(path), { force: true });
    },
    async listDir(dir) {
      try {
        return readdirSync(resolve(dir));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
    },
    async makeDir(dir) {
      mkdirSync(resolve(dir), { recursive: true });
    },
    async deleteDir(dir) {
      rmSync(resolve(dir), { recursive: true, force: true });
    },
  };
}

function readAllFilesRecursive(dir: string): Buffer {
  const chunks: Buffer[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else chunks.push(readFileSync(full));
    }
  };
  walk(dir);
  return Buffer.concat(chunks);
}

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'wt-media-cache-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('native MediaCache (injected cipher + fs)', () => {
  it('round-trips put/get/has/delete/clearAll and persists across reopen', async () => {
    const cipher = createNodeAesGcmCipher();
    const fs = createNodeFileSystem(dir);
    const cache = await createMediaCache({ cipher, fs, baseDir: 'cache' });

    expect(await cache.has('missing')).toBe(false);
    expect(await cache.get('missing')).toBeNull();

    const payload = new Uint8Array([10, 20, 30, 40, 255, 0, 128]);
    await cache.put('blob-1', 'audio/m4a', payload);
    await cache.put('blob-empty', 'application/octet-stream', new Uint8Array(0));

    expect(await cache.has('blob-1')).toBe(true);
    expect(await cache.has('blob-empty')).toBe(true);

    const reopened = await createMediaCache({ cipher, fs, baseDir: 'cache' });
    const got1 = await reopened.get('blob-1');
    expect(got1).not.toBeNull();
    expect(got1!.mimeType).toBe('audio/m4a');
    expect(Array.from(got1!.bytes)).toEqual(Array.from(payload));

    const gotEmpty = await reopened.get('blob-empty');
    expect(gotEmpty).not.toBeNull();
    expect(gotEmpty!.mimeType).toBe('application/octet-stream');
    expect(gotEmpty!.bytes.byteLength).toBe(0);

    await reopened.delete('blob-1');
    expect(await reopened.has('blob-1')).toBe(false);
    expect(await reopened.get('blob-1')).toBeNull();
    await expect(reopened.delete('missing')).resolves.toBeUndefined();

    await reopened.clearAll();
    expect(await reopened.has('blob-empty')).toBe(false);
    expect(await reopened.get('blob-empty')).toBeNull();
  });

  it('writes zero plaintext sentinel bytes or MIME strings to disk', async () => {
    const cipher = createNodeAesGcmCipher();
    const fs = createNodeFileSystem(dir);
    const cache = await createMediaCache({ cipher, fs, baseDir: 'cache' });

    await cache.put('blob-sec', SENTINEL_MIME, new TextEncoder().encode(SENTINEL_BYTES));

    const disk = readAllFilesRecursive(dir);
    expect(disk.length).toBeGreaterThan(0);
    expect(disk.includes(Buffer.from(SENTINEL_BYTES))).toBe(false);
    expect(disk.includes(Buffer.from(SENTINEL_MIME))).toBe(false);
  });

  it('enforces LRU eviction when total stored bytes exceed maxBytes and updates recency on get/put', async () => {
    const cipher = createNodeAesGcmCipher();
    const fs = createNodeFileSystem(dir);
    let tick = 1000;
    const cache = await createMediaCache({
      cipher,
      fs,
      baseDir: 'cache',
      maxBytes: 100,
      now: () => (tick += 10),
    });

    await cache.put('blob-a', 'image/jpeg', new Uint8Array(40));
    await cache.put('blob-b', 'image/jpeg', new Uint8Array(40));
    // Touch A so B is LRU
    expect(await cache.get('blob-a')).not.toBeNull();

    // Put C (40 bytes) -> total 120 > 100 -> evict B
    await cache.put('blob-c', 'image/jpeg', new Uint8Array(40));
    expect(await cache.has('blob-b')).toBe(false);
    expect(await cache.has('blob-a')).toBe(true);
    expect(await cache.has('blob-c')).toBe(true);

    // Reopen and verify LRU state persisted
    const reopened = await createMediaCache({
      cipher,
      fs,
      baseDir: 'cache',
      maxBytes: 100,
      now: () => (tick += 10),
    });
    expect(await reopened.has('blob-b')).toBe(false);
    expect(await reopened.has('blob-a')).toBe(true);
    expect(await reopened.has('blob-c')).toBe(true);

    // Touch C so A is now LRU; put D (50 bytes) -> total 130 > 100 -> evict A
    expect(await reopened.get('blob-c')).not.toBeNull();
    await reopened.put('blob-d', 'image/jpeg', new Uint8Array(50));
    expect(await reopened.has('blob-a')).toBe(false);
    expect(await reopened.has('blob-c')).toBe(true);
    expect(await reopened.has('blob-d')).toBe(true);
  });

  it('purges temp files directory without disturbing cached blobs', async () => {
    const cipher = createNodeAesGcmCipher();
    const fs = createNodeFileSystem(dir);
    const cache = await createMediaCache({ cipher, fs, baseDir: 'cache' });

    await cache.put('blob-keep', 'video/mp4', new Uint8Array([1, 2, 3, 4]));
    await fs.writeFile('cache/tmp/temp-preview.mp4', new Uint8Array([9, 8, 7]));
    expect(await fs.readFile('cache/tmp/temp-preview.mp4')).not.toBeNull();

    await cache.purgeTempFiles();

    expect(await fs.readFile('cache/tmp/temp-preview.mp4')).toBeNull();
    const kept = await cache.get('blob-keep');
    expect(kept).not.toBeNull();
    expect(Array.from(kept!.bytes)).toEqual([1, 2, 3, 4]);
  });
});
