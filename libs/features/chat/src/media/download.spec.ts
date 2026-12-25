import type { MediaApi } from '@wisetalk/client-api';
import * as webCrypto from '@wisetalk/client-crypto';
import { MediaIntegrityError } from '@wisetalk/client-crypto';
import type { CachedMediaEntry, MediaCache, StoredMediaAttachment } from '@wisetalk/client-store';
import { describe, expect, it, vi } from 'vitest';
import { bytesToHex, toBase64 } from '../encoding';
import { AUTO_DOWNLOAD_MAX_BYTES, MediaDownloadManager, shouldAutoDownload } from './download';

function createMemoryMediaCache(): MediaCache {
  const entries = new Map<string, CachedMediaEntry>();
  return {
    async put(blobId, mimeType, plaintext) {
      entries.set(blobId, { mimeType, bytes: Uint8Array.from(plaintext) });
    },
    async get(blobId) {
      const found = entries.get(blobId);
      return found ? { mimeType: found.mimeType, bytes: Uint8Array.from(found.bytes) } : null;
    },
    async has(blobId) {
      return entries.has(blobId);
    },
    async delete(blobId) {
      entries.delete(blobId);
    },
    async purgeTempFiles() {
      return undefined;
    },
    async clearAll() {
      entries.clear();
    },
  };
}

describe('shouldAutoDownload', () => {
  it('returns true only for image and voice <= 5 MiB', () => {
    expect(shouldAutoDownload({ mediaKind: 'image', byteSize: AUTO_DOWNLOAD_MAX_BYTES })).toBe(true);
    expect(shouldAutoDownload({ mediaKind: 'voice', byteSize: 1024 })).toBe(true);
    expect(shouldAutoDownload({ mediaKind: 'image', byteSize: AUTO_DOWNLOAD_MAX_BYTES + 1 })).toBe(false);
    expect(shouldAutoDownload({ mediaKind: 'video', byteSize: 1024 })).toBe(false);
    expect(shouldAutoDownload({ mediaKind: 'file', byteSize: 1024 })).toBe(false);
  });
});

describe('MediaDownloadManager', () => {
  it('returns cached entry without calling network when already present in MediaCache', async () => {
    const cache = createMemoryMediaCache();
    await cache.put('blob-cached', 'image/png', new Uint8Array([9, 8, 7]));

    const mediaApi: MediaApi = {
      initUpload: vi.fn(),
      getUploadPartUrls: vi.fn(),
      getUploadStatus: vi.fn(),
      completeUpload: vi.fn(),
      abortUpload: vi.fn(),
      getDownloadUrl: vi.fn(),
      putPresignedUrl: vi.fn(),
      getPresignedUrl: vi.fn(),
    };

    const manager = new MediaDownloadManager({
      mediaApi,
      mediaCache: cache,
      getAccessToken: async () => 'tok',
      crypto: webCrypto,
    });

    const attachment: StoredMediaAttachment = {
      mediaKind: 'image',
      blobId: 'blob-cached',
      mimeType: 'image/png',
      fileName: 'cached.png',
      byteSize: 3,
      ciphertextSize: 19,
      chunkSize: 65536,
      blobKeyBase64: 'AAAA',
      saltBase64: 'BBBB',
      ciphertextSha256Hex: 'a'.repeat(64),
      transferState: 'pending_download',
    };

    const result = await manager.downloadMedia({ messageId: 'm-1', media: attachment });
    expect(result).toEqual({ mimeType: 'image/png', bytes: new Uint8Array([9, 8, 7]) });
    expect(mediaApi.getDownloadUrl).not.toHaveBeenCalled();
  });

  it('downloads, verifies SHA-256, decrypts, and caches valid ciphertext', async () => {
    const plaintext = new TextEncoder().encode('hello encrypted media blob!');
    const enc = await webCrypto.encryptMediaBlob(plaintext);
    const cache = createMemoryMediaCache();

    const mediaApi: MediaApi = {
      initUpload: vi.fn(),
      getUploadPartUrls: vi.fn(),
      getUploadStatus: vi.fn(),
      completeUpload: vi.fn(),
      abortUpload: vi.fn(),
      getDownloadUrl: vi.fn(async () => ({
        downloadUrl: 'https://s3.local/get/blob-ok',
        ciphertextSizeBytes: enc.ciphertext.byteLength,
        expiresAt: '2026-12-01T00:00:00.000Z',
      })),
      putPresignedUrl: vi.fn(),
      getPresignedUrl: vi.fn(async (_url, opts) => {
        opts?.onProgress?.(enc.ciphertext.byteLength, enc.ciphertext.byteLength);
        return enc.ciphertext;
      }),
    };

    const manager = new MediaDownloadManager({
      mediaApi,
      mediaCache: cache,
      getAccessToken: async () => 'tok',
      crypto: webCrypto,
    });

    const attachment: StoredMediaAttachment = {
      mediaKind: 'image',
      blobId: 'blob-ok',
      mimeType: 'image/jpeg',
      fileName: 'ok.jpg',
      byteSize: plaintext.byteLength,
      ciphertextSize: enc.ciphertext.byteLength,
      chunkSize: enc.chunkSize,
      blobKeyBase64: toBase64(enc.blobKey),
      saltBase64: toBase64(enc.salt),
      ciphertextSha256Hex: bytesToHex(enc.ciphertextSha256),
      transferState: 'pending_download',
    };

    const progress: number[] = [];
    const entry = await manager.downloadMedia({
      messageId: 'm-ok',
      media: attachment,
      onProgress: (p) => progress.push(p),
    });

    expect(entry.mimeType).toBe('image/jpeg');
    expect(entry.bytes).toEqual(plaintext);
    expect(await cache.has('blob-ok')).toBe(true);
    expect(progress[progress.length - 1]).toBe(1);
  });

  it('throws MediaIntegrityError and writes ZERO bytes to MediaCache on tampered ciphertext', async () => {
    const plaintext = new TextEncoder().encode('authentic payload');
    const enc = await webCrypto.encryptMediaBlob(plaintext);
    const tampered = Uint8Array.from(enc.ciphertext);
    tampered[0] ^= 0xff;

    const cache = createMemoryMediaCache();
    const putSpy = vi.spyOn(cache, 'put');

    const mediaApi: MediaApi = {
      initUpload: vi.fn(),
      getUploadPartUrls: vi.fn(),
      getUploadStatus: vi.fn(),
      completeUpload: vi.fn(),
      abortUpload: vi.fn(),
      getDownloadUrl: vi.fn(async () => ({
        downloadUrl: 'https://s3.local/get/blob-bad',
        ciphertextSizeBytes: tampered.byteLength,
        expiresAt: '2026-12-01T00:00:00.000Z',
      })),
      putPresignedUrl: vi.fn(),
      getPresignedUrl: vi.fn(async () => tampered),
    };

    const manager = new MediaDownloadManager({
      mediaApi,
      mediaCache: cache,
      getAccessToken: async () => 'tok',
      crypto: webCrypto,
    });

    const attachment: StoredMediaAttachment = {
      mediaKind: 'file',
      blobId: 'blob-bad',
      mimeType: 'application/pdf',
      fileName: 'doc.pdf',
      byteSize: plaintext.byteLength,
      ciphertextSize: enc.ciphertext.byteLength,
      chunkSize: enc.chunkSize,
      blobKeyBase64: toBase64(enc.blobKey),
      saltBase64: toBase64(enc.salt),
      ciphertextSha256Hex: bytesToHex(enc.ciphertextSha256),
      transferState: 'pending_download',
    };

    await expect(manager.downloadMedia({ messageId: 'm-bad', media: attachment })).rejects.toBeInstanceOf(
      MediaIntegrityError,
    );
    expect(putSpy).not.toHaveBeenCalled();
    expect(await cache.has('blob-bad')).toBe(false);
  });
});
