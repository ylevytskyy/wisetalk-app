import type { MediaApi } from '@wisetalk/client-api';
import type { CachedMediaEntry, MediaCache, StoredMediaAttachment } from '@wisetalk/client-store';
import { fromBase64, hexToBytes } from '../encoding';

export const AUTO_DOWNLOAD_MAX_BYTES = 5 * 1024 * 1024;

export interface MediaDecryptCrypto {
  decryptMediaBlob(
    ciphertext: Uint8Array,
    blobKey: Uint8Array,
    salt: Uint8Array,
    expectedSha256: Uint8Array,
    chunkSize?: number,
  ): Promise<Uint8Array>;
}

/** Smart auto-download policy: images & voice notes <= 5 MiB auto-download; video, files, and larger images are tap-to-download. */
export function shouldAutoDownload(media: Pick<StoredMediaAttachment, 'mediaKind' | 'byteSize'>): boolean {
  return (media.mediaKind === 'image' || media.mediaKind === 'voice') && media.byteSize <= AUTO_DOWNLOAD_MAX_BYTES;
}

export interface MediaDownloadManagerOptions {
  mediaApi: MediaApi;
  mediaCache: MediaCache;
  getAccessToken: () => Promise<string>;
  crypto: MediaDecryptCrypto;
}

export interface DownloadMediaParams {
  messageId: string;
  media: StoredMediaAttachment;
  onProgress?: (progress: number) => void;
}

function clampProgress(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(1, Math.max(0, ratio));
}

export class MediaDownloadManager {
  private readonly mediaApi: MediaApi;
  private readonly mediaCache: MediaCache;
  private readonly getAccessToken: () => Promise<string>;
  private readonly crypto: MediaDecryptCrypto;
  private readonly inFlight = new Map<string, Promise<CachedMediaEntry>>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(options: MediaDownloadManagerOptions) {
    this.mediaApi = options.mediaApi;
    this.mediaCache = options.mediaCache;
    this.getAccessToken = options.getAccessToken;
    this.crypto = options.crypto;
  }

  async downloadMedia(params: DownloadMediaParams): Promise<CachedMediaEntry> {
    const existing = this.inFlight.get(params.messageId);
    if (existing !== undefined) return existing;

    const task = this.runDownload(params).finally(() => {
      this.inFlight.delete(params.messageId);
      this.controllers.delete(params.messageId);
    });
    this.inFlight.set(params.messageId, task);
    return task;
  }

  cancelDownload(messageId: string): void {
    const controller = this.controllers.get(messageId);
    if (controller !== undefined) {
      controller.abort();
      this.controllers.delete(messageId);
    }
  }

  private async runDownload(params: DownloadMediaParams): Promise<CachedMediaEntry> {
    const { messageId, media, onProgress } = params;

    const cached = await this.mediaCache.get(media.blobId);
    if (cached !== null) {
      onProgress?.(1);
      return cached;
    }

    const controller = new AbortController();
    this.controllers.set(messageId, controller);

    const token = await this.getAccessToken();
    const { downloadUrl, ciphertextSizeBytes } = await this.mediaApi.getDownloadUrl(token, media.blobId);
    const expectedTotal = Math.max(1, ciphertextSizeBytes || media.ciphertextSize);

    const ciphertext = await this.mediaApi.getPresignedUrl(downloadUrl, {
      signal: controller.signal,
      onProgress: (loaded, total) => onProgress?.(clampProgress(loaded / (total > 0 ? total : expectedTotal))),
    });

    // Verifies full ciphertext SHA-256 and per-chunk AEAD tags before returning any plaintext.
    // Throws MediaIntegrityError on tamper/truncation so ZERO bytes are written to MediaCache.
    const plaintext = await this.crypto.decryptMediaBlob(
      ciphertext,
      fromBase64(media.blobKeyBase64),
      fromBase64(media.saltBase64),
      hexToBytes(media.ciphertextSha256Hex),
      media.chunkSize,
    );

    await this.mediaCache.put(media.blobId, media.mimeType, plaintext);
    onProgress?.(1);
    return { mimeType: media.mimeType, bytes: plaintext };
  }
}
