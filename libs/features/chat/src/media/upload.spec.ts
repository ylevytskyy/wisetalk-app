import type { MediaApi } from '@wisetalk/client-api';
import * as webCrypto from '@wisetalk/client-crypto';
import { describe, expect, it, vi } from 'vitest';
import { decodeChatPayload, encodeChatPayload } from '../receipts';
import {
  MAX_LARGE_MEDIA_BYTES,
  MAX_SMALL_MEDIA_BYTES,
  MediaTooLargeError,
  preprocessMediaDraft,
  stripJpegMetadata,
  type MediaDraft,
} from './preprocess';
import { MediaUploadManager, sliceCiphertextIntoParts } from './upload';

function buildJpegWithExif(exifSentinel: string): Uint8Array {
  const exifPayload = new TextEncoder().encode(`Exif\0\0${exifSentinel}`);
  const app1Len = exifPayload.length + 2;
  const soi = [0xff, 0xd8];
  const app0 = [0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46]; // JFIF kept
  const app1 = [0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...exifPayload]; // EXIF stripped
  const sosAndScan = [0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0xaa, 0xbb, 0xff, 0xd9];
  return new Uint8Array([...soi, ...app0, ...app1, ...sosAndScan]);
}

describe('media payload & preprocessor', () => {
  it('encodes and decodes type:media MLS payloads and rejects malformed pointers', () => {
    const encoded = encodeChatPayload({
      type: 'media',
      messageId: 'm-1',
      sentAt: 1_700_000_000_000,
      caption: 'Hello photo',
      senderAccountId: 'acc-alice',
      media: {
        mediaKind: 'image',
        blobId: 'blob-1',
        blobKeyBase64: 'AAAA',
        saltBase64: 'BBBB',
        ciphertextSha256Hex: 'a'.repeat(64),
        ciphertextSize: 1200,
        chunkSize: 65536,
        mimeType: 'image/jpeg',
        fileName: 'photo.jpg',
        byteSize: 1000,
        width: 800,
        height: 600,
      },
    });

    const decoded = decodeChatPayload(encoded);
    expect(decoded).toMatchObject({
      type: 'media',
      messageId: 'm-1',
      caption: 'Hello photo',
      senderAccountId: 'acc-alice',
    });

    // Malformed sha256 hex must decode to null without throwing.
    const bad = new TextEncoder().encode(
      JSON.stringify({
        type: 'media',
        messageId: 'm-2',
        sentAt: 1,
        media: {
          mediaKind: 'image',
          blobId: 'b',
          blobKeyBase64: 'AA==',
          saltBase64: 'BB==',
          ciphertextSha256Hex: 'not-hex',
          ciphertextSize: 10,
          chunkSize: 65536,
          mimeType: 'image/jpeg',
          fileName: 'x.jpg',
          byteSize: 10,
        },
      }),
    );
    expect(decodeChatPayload(bad)).toBeNull();
  });

  it('strips JPEG EXIF APP1 segments in pure fallback path', async () => {
    const sentinel = 'GPS_LAT_50_4501_SECRET_EXIF';
    const rawJpeg = buildJpegWithExif(sentinel);
    expect(new TextDecoder('latin1').decode(rawJpeg)).toContain(sentinel);

    const stripped = stripJpegMetadata(rawJpeg);
    expect(new TextDecoder('latin1').decode(stripped)).not.toContain(sentinel);
    // SOI and JFIF APP0 remain intact
    expect(stripped[0]).toBe(0xff);
    expect(stripped[1]).toBe(0xd8);
    expect(stripped[2]).toBe(0xff);
    expect(stripped[3]).toBe(0xe0);

    const processed = await preprocessMediaDraft({
      mediaKind: 'image',
      bytes: rawJpeg,
      mimeType: 'image/jpeg',
      fileName: 'camera.jpg',
    });
    expect(new TextDecoder('latin1').decode(processed.bytes)).not.toContain(sentinel);
    expect(processed.mediaClass).toBe('small');
  });

  it('enforces 16 MiB small and 100 MiB large plaintext size caps', async () => {
    const overSmall: MediaDraft = {
      mediaKind: 'voice',
      bytes: new Uint8Array(MAX_SMALL_MEDIA_BYTES + 1),
      mimeType: 'audio/ogg',
      fileName: 'note.ogg',
    };
    await expect(preprocessMediaDraft(overSmall)).rejects.toBeInstanceOf(MediaTooLargeError);

    const overLarge: MediaDraft = {
      mediaKind: 'video',
      bytes: new Uint8Array(MAX_LARGE_MEDIA_BYTES + 1),
      mimeType: 'video/mp4',
      fileName: 'clip.mp4',
    };
    await expect(preprocessMediaDraft(overLarge)).rejects.toBeInstanceOf(MediaTooLargeError);
  });

  it('normalizes voice waveforms to <= 64 bars in [0, 1] and drops oversized thumbnails', async () => {
    const rawWave = Array.from({ length: 128 }, (_, i) => (i % 2 === 0 ? 1.5 : -0.2));
    const processed = await preprocessMediaDraft({
      mediaKind: 'voice',
      bytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/webm',
      fileName: 'voice.webm',
      waveform: rawWave,
      thumbnailBase64: 'x'.repeat(40_000),
    });

    expect(processed.waveform?.length).toBe(64);
    expect(processed.waveform?.every((v) => v >= 0 && v <= 1)).toBe(true);
    expect(processed.thumbnailBase64).toBeUndefined();
  });
});

describe('MediaUploadManager', () => {
  it('slices concatenated AEAD chunks cleanly across 5 MiB part boundaries', () => {
    const partSize = 5 * 1024 * 1024;
    // 65552 * 81 = 5,309,712 bytes (> 5 MiB, spans part 1/2 boundary mid-chunk)
    const ciphertext = new Uint8Array(65_552 * 81);
    ciphertext[partSize - 1] = 0xab;
    ciphertext[partSize] = 0xcd;

    const parts = sliceCiphertextIntoParts(ciphertext, partSize);
    expect(parts).toHaveLength(2);
    expect(parts[0].byteLength).toBe(partSize);
    expect(parts[1].byteLength).toBe(ciphertext.byteLength - partSize);
    expect(parts[0][partSize - 1]).toBe(0xab);
    expect(parts[1][0]).toBe(0xcd);
  });

  it('uploads small blobs via single-PUT and completes', async () => {
    const uploadedBodies: Uint8Array[] = [];
    const mediaApi: MediaApi = {
      initUpload: vi.fn(async () => ({
        blobId: 'blob-single',
        uploadMode: 'single' as const,
        uploadUrl: 'https://s3.local/put/blob-single',
        expiresAt: '2026-12-01T00:00:00.000Z',
      })),
      getUploadPartUrls: vi.fn(),
      getUploadStatus: vi.fn(),
      completeUpload: vi.fn(async () => ({ blobId: 'blob-single', expiresAt: '2026-12-24T00:00:00.000Z' })),
      abortUpload: vi.fn(),
      getDownloadUrl: vi.fn(),
      putPresignedUrl: vi.fn(async (_url, body, opts) => {
        uploadedBodies.push(body);
        opts?.onProgress?.(body.byteLength, body.byteLength);
        return { etag: '"single-etag"' };
      }),
      getPresignedUrl: vi.fn(),
    };

    const manager = new MediaUploadManager({
      mediaApi,
      getAccessToken: async () => 'tok',
      crypto: webCrypto,
    });

    const draft = await preprocessMediaDraft({
      mediaKind: 'image',
      bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      mimeType: 'image/png',
      fileName: 'pic.png',
    });

    const progressValues: number[] = [];
    const pointer = await manager.startUpload({
      messageId: 'msg-1',
      conversationId: 'group-hex-1',
      draft,
      onProgress: (p) => progressValues.push(p),
    });

    expect(pointer.blobId).toBe('blob-single');
    expect(uploadedBodies).toHaveLength(1);
    expect(mediaApi.initUpload).toHaveBeenCalledWith('tok', {
      conversationId: 'group-hex-1',
      ciphertextSizeBytes: pointer.ciphertextSize,
      mediaClass: 'small',
    });
    expect(mediaApi.completeUpload).toHaveBeenCalledWith('tok', 'blob-single', []);
    expect(progressValues[progressValues.length - 1]).toBe(1);
  });

  it('resumes multipart upload by querying getUploadStatus and uploading only missing parts', async () => {
    const partSize = 64 * 1024; // small synthetic part size to keep test fast while exercising multi-part logic
    const storedParts = new Map<number, { etag: string; bytes: Uint8Array }>();
    let failPart2Once = true;

    const mediaApi: MediaApi = {
      initUpload: vi.fn(async (_tok, req) => ({
        blobId: 'blob-mp',
        uploadMode: 'multipart' as const,
        partSizeBytes: partSize,
        partCount: Math.ceil(req.ciphertextSizeBytes / partSize),
        expiresAt: '2026-12-01T00:00:00.000Z',
      })),
      getUploadPartUrls: vi.fn(async (_tok, _blobId, partNumbers) => ({
        urls: partNumbers.map((partNumber) => ({
          partNumber,
          url: `https://s3.local/mp/${partNumber}`,
          expiresAt: '2026-12-01T00:00:00.000Z',
        })),
      })),
      getUploadStatus: vi.fn(async () => ({
        blobId: 'blob-mp',
        uploadState: 'uploading' as const,
        uploadMode: 'multipart' as const,
        uploadedParts: [...storedParts.entries()].map(([partNumber, info]) => ({
          partNumber,
          etag: info.etag,
          sizeBytes: info.bytes.byteLength,
        })),
      })),
      completeUpload: vi.fn(async () => ({ blobId: 'blob-mp', expiresAt: '2026-12-24T00:00:00.000Z' })),
      abortUpload: vi.fn(async () => undefined),
      getDownloadUrl: vi.fn(),
      putPresignedUrl: vi.fn(async (url, body, opts) => {
        const partNumber = Number(url.split('/').pop());
        if (partNumber === 2 && failPart2Once) {
          failPart2Once = false;
          throw new Error('simulated part 2 network drop');
        }
        const etag = `"etag-p${partNumber}"`;
        storedParts.set(partNumber, { etag, bytes: Uint8Array.from(body) });
        opts?.onProgress?.(body.byteLength, body.byteLength);
        return { etag };
      }),
      getPresignedUrl: vi.fn(),
    };

    const manager = new MediaUploadManager({
      mediaApi,
      getAccessToken: async () => 'tok',
      crypto: webCrypto,
    });

    const plaintext = new Uint8Array(150 * 1024);
    for (let i = 0; i < plaintext.length; i += 1) plaintext[i] = i & 0xff;
    const draft = await preprocessMediaDraft({
      mediaKind: 'file',
      bytes: plaintext,
      mimeType: 'application/octet-stream',
      fileName: 'big.bin',
    });

    await expect(
      manager.startUpload({
        messageId: 'msg-mp',
        conversationId: 'group-mp',
        draft,
      }),
    ).rejects.toThrow('simulated part 2 network drop');

    // Part 1 succeeded before failure.
    expect([...storedParts.keys()]).toEqual([1]);

    // Resume should query getUploadStatus, skip part 1, request URLs only for missing parts [2, 3], and complete with [1, 2, 3].
    const pointer = await manager.retryUpload('msg-mp');
    expect(pointer.blobId).toBe('blob-mp');
    expect(mediaApi.getUploadStatus).toHaveBeenCalledWith('tok', 'blob-mp');
    expect(mediaApi.getUploadPartUrls).toHaveBeenLastCalledWith('tok', 'blob-mp', [2, 3]);
    expect(mediaApi.completeUpload).toHaveBeenCalledWith('tok', 'blob-mp', [
      { partNumber: 1, etag: '"etag-p1"' },
      { partNumber: 2, etag: '"etag-p2"' },
      { partNumber: 3, etag: '"etag-p3"' },
    ]);
  });

  it('cancels an active/pending upload and calls abortUpload on the server', async () => {
    const mediaApi: MediaApi = {
      initUpload: vi.fn(async () => ({
        blobId: 'blob-cancel',
        uploadMode: 'single' as const,
        uploadUrl: 'https://s3.local/put/cancel',
        expiresAt: '2026-12-01T00:00:00.000Z',
      })),
      getUploadPartUrls: vi.fn(),
      getUploadStatus: vi.fn(),
      completeUpload: vi.fn(),
      abortUpload: vi.fn(async () => undefined),
      getDownloadUrl: vi.fn(),
      putPresignedUrl: vi.fn(async () => {
        throw new Error('offline');
      }),
      getPresignedUrl: vi.fn(),
    };

    const manager = new MediaUploadManager({
      mediaApi,
      getAccessToken: async () => 'tok',
      crypto: webCrypto,
    });

    const draft = await preprocessMediaDraft({
      mediaKind: 'file',
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: 'text/plain',
      fileName: 'a.txt',
    });

    await expect(
      manager.startUpload({ messageId: 'msg-c', conversationId: 'group-c', draft }),
    ).rejects.toThrow('offline');

    await manager.cancelUpload('msg-c');
    expect(mediaApi.abortUpload).toHaveBeenCalledWith('tok', 'blob-cancel');
    expect(manager.hasPendingUpload('msg-c')).toBe(false);
  });
});
