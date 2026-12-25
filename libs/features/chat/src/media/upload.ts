import { MediaApiError, type CompletedUploadPart, type MediaApi } from '@wisetalk/client-api';
import {
  MEDIA_CHUNK_SIZE,
  type EncryptedMediaBlob,
  type MediaKey,
} from '@wisetalk/client-crypto';
import { bytesToHex, toBase64 } from '../encoding';
import type { MediaPointer } from './payload';
import type { ProcessedMediaDraft } from './preprocess';

export const DEFAULT_MULTIPART_PART_SIZE = 5 * 1024 * 1024;
const PART_URL_BATCH_SIZE = 100;

export interface MediaEncryptCrypto {
  generateMediaKey(): Promise<MediaKey>;
  encryptMediaChunk(
    blobKey: Uint8Array,
    salt: Uint8Array,
    chunkIndex: number,
    isFinal: boolean,
    plaintext: Uint8Array,
  ): Promise<Uint8Array>;
  encryptMediaBlob(plaintext: Uint8Array, chunkSize?: number): Promise<EncryptedMediaBlob>;
  sha256(data: Uint8Array): Promise<Uint8Array>;
}

/**
 * Slices concatenated chunked AEAD ciphertext (each chunk <= 65,552 bytes) into
 * zero-copy S3 parts of exact `partSizeBytes` (default 5 MiB), handling AEAD chunk
 * boundaries that span part splits seamlessly.
 */
export function sliceCiphertextIntoParts(
  ciphertext: Uint8Array,
  partSizeBytes: number = DEFAULT_MULTIPART_PART_SIZE,
): Uint8Array[] {
  if (!Number.isSafeInteger(partSizeBytes) || partSizeBytes <= 0) {
    throw new RangeError('partSizeBytes must be a positive integer');
  }
  if (ciphertext.byteLength === 0) {
    return [ciphertext];
  }
  const parts: Uint8Array[] = [];
  for (let offset = 0; offset < ciphertext.byteLength; offset += partSizeBytes) {
    const end = Math.min(offset + partSizeBytes, ciphertext.byteLength);
    parts.push(ciphertext.subarray(offset, end));
  }
  return parts;
}

interface ActiveUploadState {
  messageId: string;
  conversationId: string;
  blobId: string;
  uploadMode: 'single' | 'multipart';
  uploadUrl?: string;
  partSizeBytes?: number;
  ciphertext: Uint8Array;
  pointer: MediaPointer;
  controller: AbortController;
}

export interface MediaUploadManagerOptions {
  mediaApi: MediaApi;
  getAccessToken: () => Promise<string>;
  crypto: MediaEncryptCrypto;
  chunkSize?: number;
}

export interface StartMediaUploadParams {
  messageId: string;
  /** Canonical conversation/group ID (`conv.groupId`) for `svc-media` membership checks. */
  conversationId: string;
  draft: ProcessedMediaDraft;
  onProgress?: (progress: number) => void;
}

function clampProgress(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(1, Math.max(0, ratio));
}

export class MediaUploadManager {
  private readonly mediaApi: MediaApi;
  private readonly getAccessToken: () => Promise<string>;
  private readonly crypto: MediaEncryptCrypto;
  private readonly chunkSize: number;
  private readonly activeUploads = new Map<string, ActiveUploadState>();

  constructor(options: MediaUploadManagerOptions) {
    this.mediaApi = options.mediaApi;
    this.getAccessToken = options.getAccessToken;
    this.crypto = options.crypto;
    this.chunkSize = options.chunkSize ?? MEDIA_CHUNK_SIZE;
  }

  hasPendingUpload(messageId: string): boolean {
    return this.activeUploads.has(messageId);
  }

  getPendingPointer(messageId: string): MediaPointer | undefined {
    return this.activeUploads.get(messageId)?.pointer;
  }

  async startUpload(params: StartMediaUploadParams): Promise<MediaPointer> {
    const { messageId, conversationId, draft, onProgress } = params;
    const encrypted = await this.crypto.encryptMediaBlob(draft.bytes, this.chunkSize);

    const token = await this.getAccessToken();
    const init = await this.mediaApi.initUpload(token, {
      conversationId,
      ciphertextSizeBytes: encrypted.ciphertext.byteLength,
      mediaClass: draft.mediaClass,
    });

    const pointer: MediaPointer = {
      mediaKind: draft.mediaKind,
      blobId: init.blobId,
      blobKeyBase64: toBase64(encrypted.blobKey),
      saltBase64: toBase64(encrypted.salt),
      ciphertextSha256Hex: bytesToHex(encrypted.ciphertextSha256),
      ciphertextSize: encrypted.ciphertext.byteLength,
      chunkSize: encrypted.chunkSize,
      mimeType: draft.mimeType,
      fileName: draft.fileName,
      byteSize: draft.byteSize,
      ...(draft.width !== undefined ? { width: draft.width } : {}),
      ...(draft.height !== undefined ? { height: draft.height } : {}),
      ...(draft.durationMs !== undefined ? { durationMs: draft.durationMs } : {}),
      ...(draft.waveform !== undefined ? { waveform: [...draft.waveform] } : {}),
      ...(draft.thumbnailBase64 !== undefined ? { thumbnailBase64: draft.thumbnailBase64 } : {}),
    };

    const state: ActiveUploadState = {
      messageId,
      conversationId,
      blobId: init.blobId,
      uploadMode: init.uploadMode,
      ...(init.uploadUrl !== undefined ? { uploadUrl: init.uploadUrl } : {}),
      ...(init.partSizeBytes !== undefined ? { partSizeBytes: init.partSizeBytes } : {}),
      ciphertext: encrypted.ciphertext,
      pointer,
      controller: new AbortController(),
    };
    this.activeUploads.set(messageId, state);

    await this.executeUpload(state, false, onProgress);
    this.activeUploads.delete(messageId);
    return pointer;
  }

  async retryUpload(messageId: string, onProgress?: (progress: number) => void): Promise<MediaPointer> {
    const state = this.activeUploads.get(messageId);
    if (state === undefined) {
      throw new Error(`No resumable upload found for message ${messageId}`);
    }
    state.controller = new AbortController();
    await this.executeUpload(state, true, onProgress);
    this.activeUploads.delete(messageId);
    return state.pointer;
  }

  async cancelUpload(messageId: string): Promise<void> {
    const state = this.activeUploads.get(messageId);
    if (state === undefined) return;
    state.controller.abort();
    this.activeUploads.delete(messageId);
    try {
      const token = await this.getAccessToken();
      await this.mediaApi.abortUpload(token, state.blobId);
    } catch (err) {
      if (err instanceof MediaApiError && (err.code === 'BLOB_NOT_FOUND' || err.code === 'INVALID_STATE')) {
        return;
      }
      throw err;
    }
  }

  private async executeUpload(
    state: ActiveUploadState,
    isResume: boolean,
    onProgress?: (progress: number) => void,
  ): Promise<void> {
    const totalBytes = Math.max(1, state.ciphertext.byteLength);

    if (state.uploadMode === 'single') {
      if (isResume) {
        const token = await this.getAccessToken();
        const status = await this.mediaApi.getUploadStatus(token, state.blobId);
        if (status.uploadState === 'ready') {
          onProgress?.(1);
          return;
        }
      }
      if (!state.uploadUrl) {
        throw new Error(`Missing presigned uploadUrl for single upload ${state.blobId}`);
      }
      await this.mediaApi.putPresignedUrl(state.uploadUrl, state.ciphertext, {
        signal: state.controller.signal,
        onProgress: (loaded) => onProgress?.(clampProgress(loaded / totalBytes)),
      });
      const token = await this.getAccessToken();
      await this.mediaApi.completeUpload(token, state.blobId, []);
      onProgress?.(1);
      return;
    }

    const partSizeBytes = state.partSizeBytes ?? DEFAULT_MULTIPART_PART_SIZE;
    const parts = sliceCiphertextIntoParts(state.ciphertext, partSizeBytes);
    const uploadedPartsMap = new Map<number, string>();
    let completedBytes = 0;

    if (isResume) {
      const token = await this.getAccessToken();
      const status = await this.mediaApi.getUploadStatus(token, state.blobId);
      if (status.uploadState === 'ready') {
        onProgress?.(1);
        return;
      }
      for (const p of status.uploadedParts) {
        uploadedPartsMap.set(p.partNumber, p.etag);
        const partSlice = parts[p.partNumber - 1];
        if (partSlice !== undefined) {
          completedBytes += partSlice.byteLength;
        }
      }
      if (completedBytes > 0) {
        onProgress?.(clampProgress(completedBytes / totalBytes));
      }
    }

    const missingPartNumbers: number[] = [];
    for (let i = 1; i <= parts.length; i += 1) {
      if (!uploadedPartsMap.has(i)) {
        missingPartNumbers.push(i);
      }
    }

    for (let batchStart = 0; batchStart < missingPartNumbers.length; batchStart += PART_URL_BATCH_SIZE) {
      const batch = missingPartNumbers.slice(batchStart, batchStart + PART_URL_BATCH_SIZE);
      const token = await this.getAccessToken();
      const { urls } = await this.mediaApi.getUploadPartUrls(token, state.blobId, batch);
      const urlByPart = new Map(urls.map((u) => [u.partNumber, u.url]));

      for (const partNumber of batch) {
        const url = urlByPart.get(partNumber);
        const partBytes = parts[partNumber - 1];
        if (url === undefined || partBytes === undefined) {
          throw new Error(`Missing presigned URL or bytes for part ${partNumber}`);
        }
        const baseBytes = completedBytes;
        const { etag } = await this.mediaApi.putPresignedUrl(url, partBytes, {
          signal: state.controller.signal,
          onProgress: (loaded) => onProgress?.(clampProgress((baseBytes + loaded) / totalBytes)),
        });
        if (!etag) {
          throw new Error(`Missing ETag header from S3 for part ${partNumber}`);
        }
        uploadedPartsMap.set(partNumber, etag);
        completedBytes += partBytes.byteLength;
        onProgress?.(clampProgress(completedBytes / totalBytes));
      }
    }

    const completedParts: CompletedUploadPart[] = [...uploadedPartsMap.entries()]
      .sort(([a], [b]) => a - b)
      .map(([partNumber, etag]) => ({ partNumber, etag }));

    const token = await this.getAccessToken();
    await this.mediaApi.completeUpload(token, state.blobId, completedParts);
    onProgress?.(1);
  }
}
