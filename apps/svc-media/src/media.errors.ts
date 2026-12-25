export type MediaErrorCode =
  | 'INVALID_REQUEST'
  | 'NOT_A_MEMBER'
  | 'FORBIDDEN'
  | 'BLOB_NOT_FOUND'
  | 'BLOB_EXPIRED'
  | 'BLOB_TOO_LARGE'
  | 'QUOTA_EXCEEDED'
  | 'SIZE_MISMATCH'
  | 'INVALID_STATE';

export type MediaClassString = 'small' | 'large';
export type UploadModeString = 'single' | 'multipart';
export type UploadStateString = 'uploading' | 'ready' | 'aborted' | 'failed';

/** 16 MiB + 4 KiB AEAD chunk-tag headroom for images and voice notes. */
export const SMALL_BLOB_MAX_BYTES = 16 * 1024 * 1024 + 4096;
/** 100 MiB + 26 KiB AEAD chunk-tag headroom for video and generic files. */
export const LARGE_BLOB_MAX_BYTES = 100 * 1024 * 1024 + 26624;
/** Threshold at or below which uploads use a single presigned PUT (5 MiB). */
export const SINGLE_PUT_MAX_BYTES = 5 * 1024 * 1024;
/** S3 Multipart part size (5 MiB, matching S3/R2/SeaweedFS minimum part size). */
export const MULTIPART_PART_SIZE_BYTES = 5 * 1024 * 1024;
/** Default per-Account daily upload quota (1 GiB/day). */
export const DEFAULT_DAILY_QUOTA_BYTES = 1024 * 1024 * 1024;
/** TTL for incomplete/abandoned uploads (24 hours). */
export const INCOMPLETE_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
/** TTL for completed blobs (30 days, matching Mailbox TTL). */
export const COMPLETED_BLOB_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Presigned PUT/GET URL lifetime in seconds (15 minutes). */
export const PRESIGN_TTL_SECONDS = 15 * 60;
/** Maximum number of part URLs requested in one call. */
export const MAX_PARTS_PER_CALL = 100;

const MAX_ID_LENGTH = 128;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class MediaError extends Error {
  constructor(readonly code: MediaErrorCode) {
    super(code);
    this.name = 'MediaError';
  }
}

export function maxBytesForClass(mediaClass: MediaClassString): number {
  return mediaClass === 'small' ? SMALL_BLOB_MAX_BYTES : LARGE_BLOB_MAX_BYTES;
}

export function assertNonEmptyId(value: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new MediaError('INVALID_REQUEST');
  }
}

export function assertUuid(value: string): void {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new MediaError('INVALID_REQUEST');
  }
}
