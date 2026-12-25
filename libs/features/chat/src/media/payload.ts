import type { MediaKind, MediaTransferState, StoredMediaAttachment } from '@wisetalk/client-store';

export const MAX_WAVEFORM_BARS = 64;
export const MAX_THUMBNAIL_BASE64_LENGTH = 32 * 1024;

export interface MediaPointer {
  mediaKind: MediaKind;
  blobId: string;
  blobKeyBase64: string;
  saltBase64: string;
  ciphertextSha256Hex: string;
  ciphertextSize: number;
  chunkSize: number;
  mimeType: string;
  fileName: string;
  byteSize: number;
  width?: number;
  height?: number;
  durationMs?: number;
  waveform?: number[];
  thumbnailBase64?: string;
}

const VALID_MEDIA_KINDS = new Set<string>(['image', 'voice', 'video', 'file']);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Strictly validates an untrusted E2EE MLS `MediaPointer` object so malformed
 * remote payloads never crash the receiver.
 */
export function parseMediaPointer(raw: unknown): MediaPointer | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;

  if (typeof p['mediaKind'] !== 'string' || !VALID_MEDIA_KINDS.has(p['mediaKind'])) return null;
  if (
    !isNonEmptyString(p['blobId']) ||
    !isNonEmptyString(p['blobKeyBase64']) ||
    !isNonEmptyString(p['saltBase64']) ||
    !isNonEmptyString(p['ciphertextSha256Hex']) ||
    !SHA256_HEX_RE.test(p['ciphertextSha256Hex']) ||
    !isPositiveSafeInt(p['ciphertextSize']) ||
    !isPositiveSafeInt(p['chunkSize']) ||
    !isNonEmptyString(p['mimeType']) ||
    !isNonEmptyString(p['fileName']) ||
    !isNonNegativeSafeInt(p['byteSize'])
  ) {
    return null;
  }

  const pointer: MediaPointer = {
    mediaKind: p['mediaKind'] as MediaKind,
    blobId: p['blobId'],
    blobKeyBase64: p['blobKeyBase64'],
    saltBase64: p['saltBase64'],
    ciphertextSha256Hex: p['ciphertextSha256Hex'].toLowerCase(),
    ciphertextSize: p['ciphertextSize'],
    chunkSize: p['chunkSize'],
    mimeType: p['mimeType'],
    fileName: p['fileName'],
    byteSize: p['byteSize'],
  };

  if (p['width'] !== undefined) {
    if (!isPositiveSafeInt(p['width'])) return null;
    pointer.width = p['width'];
  }
  if (p['height'] !== undefined) {
    if (!isPositiveSafeInt(p['height'])) return null;
    pointer.height = p['height'];
  }
  if (p['durationMs'] !== undefined) {
    if (typeof p['durationMs'] !== 'number' || !Number.isFinite(p['durationMs']) || p['durationMs'] < 0) return null;
    pointer.durationMs = p['durationMs'];
  }
  if (p['waveform'] !== undefined) {
    if (
      !Array.isArray(p['waveform']) ||
      p['waveform'].length > MAX_WAVEFORM_BARS ||
      !p['waveform'].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
    ) {
      return null;
    }
    pointer.waveform = [...(p['waveform'] as number[])];
  }
  if (p['thumbnailBase64'] !== undefined) {
    if (
      typeof p['thumbnailBase64'] !== 'string' ||
      p['thumbnailBase64'].length === 0 ||
      p['thumbnailBase64'].length > MAX_THUMBNAIL_BASE64_LENGTH
    ) {
      return null;
    }
    pointer.thumbnailBase64 = p['thumbnailBase64'];
  }

  return pointer;
}

export function toStoredMediaAttachment(
  pointer: MediaPointer,
  transferState: MediaTransferState,
): StoredMediaAttachment {
  return {
    ...pointer,
    ...(pointer.waveform !== undefined ? { waveform: [...pointer.waveform] } : {}),
    transferState,
  };
}
