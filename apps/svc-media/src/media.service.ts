import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Valkey } from '@wisetalk/server-kernel';
import {
  assertNonEmptyId,
  assertUuid,
  COMPLETED_BLOB_TTL_MS,
  DEFAULT_DAILY_QUOTA_BYTES,
  INCOMPLETE_UPLOAD_TTL_MS,
  MAX_PARTS_PER_CALL,
  maxBytesForClass,
  MediaError,
  MULTIPART_PART_SIZE_BYTES,
  PRESIGN_TTL_SECONDS,
  SINGLE_PUT_MAX_BYTES,
  type MediaClassString,
  type UploadModeString,
  type UploadStateString,
} from './media.errors';
import type { CompletedPartInput, ListedPart, MediaS3 } from './media.s3';

export interface MembershipChecker {
  checkMembership(conversationId: string, deviceId: string): Promise<boolean>;
}

export interface MediaServiceDeps {
  pool: Pool;
  valkey: Valkey;
  s3: MediaS3;
  membership: MembershipChecker;
  dailyQuotaBytes?: number;
  now?: () => number;
}

export interface InitUploadInput {
  conversationId: string;
  ownerAccountId: string;
  ownerDeviceId: string;
  ciphertextSizeBytes: number;
  mediaClass: MediaClassString;
}

export interface InitUploadResult {
  blobId: string;
  uploadMode: UploadModeString;
  uploadUrl?: string;
  partSizeBytes?: number;
  partCount?: number;
  expiresAtMs: number;
}

export interface GetUploadPartUrlsInput {
  blobId: string;
  requesterDeviceId: string;
  partNumbers: number[];
}

export interface GetUploadPartUrlsResult {
  urls: { partNumber: number; url: string; expiresAtMs: number }[];
}

export interface GetUploadStatusInput {
  blobId: string;
  requesterDeviceId: string;
}

export interface GetUploadStatusResult {
  blobId: string;
  uploadState: UploadStateString;
  uploadMode: UploadModeString;
  uploadedParts: ListedPart[];
}

export interface CompleteUploadInput {
  blobId: string;
  requesterDeviceId: string;
  parts?: CompletedPartInput[];
}

export interface CompleteUploadResult {
  blobId: string;
  expiresAtMs: number;
}

export interface AbortUploadInput {
  blobId: string;
  requesterDeviceId: string;
}

export interface GetDownloadUrlInput {
  blobId: string;
  requesterDeviceId: string;
}

export interface GetDownloadUrlResult {
  downloadUrl: string;
  ciphertextSizeBytes: number;
  expiresAtMs: number;
}

interface BlobRow {
  blob_id: string;
  conversation_id: string;
  owner_account_id: string;
  owner_device_id: string;
  s3_key: string;
  media_class: MediaClassString;
  upload_mode: UploadModeString;
  upload_state: UploadStateString;
  declared_size_bytes: string;
  actual_size_bytes: string | null;
  s3_upload_id: string | null;
  part_size_bytes: number | null;
  created_at: Date;
  expires_at: Date;
}

const QUOTA_KEY_TTL_SECONDS = 24 * 60 * 60;

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function normalizeEtag(etag: string): string {
  return etag.replace(/^"+|"+$/g, '');
}

/**
 * Core Media Blob orchestration service:
 * - Conversation-scoped membership enforcement via `svc-messaging` `CheckMembership`
 * - Per-Account daily upload quota in Valkey (default 1 GiB/day)
 * - Single-PUT (<= 5 MiB) and resumable S3 Multipart (> 5 MiB, 5 MiB parts)
 * - Size verification against declared size and media-class cap on `completeUpload`
 * - Zero MIME type, filename, or plaintext metadata stored or logged.
 */
export class MediaService {
  private readonly pool: Pool;
  private readonly valkey: Valkey;
  private readonly s3: MediaS3;
  private readonly membership: MembershipChecker;
  private readonly dailyQuotaBytes: number;
  private readonly now: () => number;

  constructor(deps: MediaServiceDeps) {
    this.pool = deps.pool;
    this.valkey = deps.valkey;
    this.s3 = deps.s3;
    this.membership = deps.membership;
    this.dailyQuotaBytes = deps.dailyQuotaBytes ?? DEFAULT_DAILY_QUOTA_BYTES;
    this.now = deps.now ?? Date.now;
  }

  private async reserveDailyQuota(ownerAccountId: string, sizeBytes: number, nowMs: number): Promise<void> {
    const key = `media:quota:${ownerAccountId}:${utcDayKey(nowMs)}`;
    const newTotal = await this.valkey.incrby(key, sizeBytes);
    if (newTotal === sizeBytes) {
      await this.valkey.expire(key, QUOTA_KEY_TTL_SECONDS);
    }
    if (newTotal > this.dailyQuotaBytes) {
      await this.valkey.decrby(key, sizeBytes);
      throw new MediaError('QUOTA_EXCEEDED');
    }
  }

  private async loadBlob(blobId: string): Promise<BlobRow> {
    assertUuid(blobId);
    const { rows } = await this.pool.query<BlobRow>(
      `SELECT blob_id, conversation_id, owner_account_id, owner_device_id, s3_key,
              media_class, upload_mode, upload_state, declared_size_bytes, actual_size_bytes,
              s3_upload_id, part_size_bytes, created_at, expires_at
       FROM media.media_blobs
       WHERE blob_id = $1`,
      [blobId],
    );
    if (rows.length === 0) throw new MediaError('BLOB_NOT_FOUND');
    return rows[0]!;
  }

  async initUpload(input: InitUploadInput): Promise<InitUploadResult> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.ownerAccountId);
    assertNonEmptyId(input.ownerDeviceId);
    if (
      (input.mediaClass !== 'small' && input.mediaClass !== 'large') ||
      !Number.isSafeInteger(input.ciphertextSizeBytes) ||
      input.ciphertextSizeBytes <= 0
    ) {
      throw new MediaError('INVALID_REQUEST');
    }

    const cap = maxBytesForClass(input.mediaClass);
    if (input.ciphertextSizeBytes > cap) {
      throw new MediaError('BLOB_TOO_LARGE');
    }

    const isMember = await this.membership.checkMembership(input.conversationId, input.ownerDeviceId);
    if (!isMember) {
      throw new MediaError('NOT_A_MEMBER');
    }

    const nowMs = this.now();
    await this.reserveDailyQuota(input.ownerAccountId, input.ciphertextSizeBytes, nowMs);

    const blobId = randomUUID();
    const s3Key = `blobs/${blobId}`;
    const createdAt = new Date(nowMs);
    const expiresAtMs = nowMs + INCOMPLETE_UPLOAD_TTL_MS;
    const expiresAt = new Date(expiresAtMs);

    if (input.ciphertextSizeBytes <= SINGLE_PUT_MAX_BYTES) {
      await this.pool.query(
        `INSERT INTO media.media_blobs (
           blob_id, conversation_id, owner_account_id, owner_device_id, s3_key,
           media_class, upload_mode, upload_state, declared_size_bytes,
           created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'single', 'uploading', $7, $8, $9)`,
        [
          blobId,
          input.conversationId,
          input.ownerAccountId,
          input.ownerDeviceId,
          s3Key,
          input.mediaClass,
          input.ciphertextSizeBytes,
          createdAt,
          expiresAt,
        ],
      );
      const uploadUrl = await this.s3.presignPutObject(s3Key, input.ciphertextSizeBytes, PRESIGN_TTL_SECONDS);
      return {
        blobId,
        uploadMode: 'single',
        uploadUrl,
        expiresAtMs,
      };
    }

    const partSizeBytes = MULTIPART_PART_SIZE_BYTES;
    const partCount = Math.ceil(input.ciphertextSizeBytes / partSizeBytes);
    const s3UploadId = await this.s3.createMultipartUpload(s3Key);
    try {
      await this.pool.query(
        `INSERT INTO media.media_blobs (
           blob_id, conversation_id, owner_account_id, owner_device_id, s3_key,
           media_class, upload_mode, upload_state, declared_size_bytes,
           s3_upload_id, part_size_bytes, created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'multipart', 'uploading', $7, $8, $9, $10, $11)`,
        [
          blobId,
          input.conversationId,
          input.ownerAccountId,
          input.ownerDeviceId,
          s3Key,
          input.mediaClass,
          input.ciphertextSizeBytes,
          s3UploadId,
          partSizeBytes,
          createdAt,
          expiresAt,
        ],
      );
    } catch (err) {
      await this.s3.abortMultipartUpload(s3Key, s3UploadId).catch(() => {});
      throw err;
    }

    return {
      blobId,
      uploadMode: 'multipart',
      partSizeBytes,
      partCount,
      expiresAtMs,
    };
  }

  async getUploadPartUrls(input: GetUploadPartUrlsInput): Promise<GetUploadPartUrlsResult> {
    assertNonEmptyId(input.requesterDeviceId);
    if (input.partNumbers.length === 0 || input.partNumbers.length > MAX_PARTS_PER_CALL) {
      throw new MediaError('INVALID_REQUEST');
    }

    const row = await this.loadBlob(input.blobId);
    if (row.owner_device_id !== input.requesterDeviceId) {
      throw new MediaError('FORBIDDEN');
    }
    if (row.upload_mode !== 'multipart' || row.upload_state !== 'uploading' || !row.s3_upload_id || !row.part_size_bytes) {
      throw new MediaError('INVALID_STATE');
    }

    const nowMs = this.now();
    if (row.expires_at.getTime() <= nowMs) {
      throw new MediaError('BLOB_EXPIRED');
    }

    const declaredSize = Number(row.declared_size_bytes);
    const maxPartNumber = Math.ceil(declaredSize / row.part_size_bytes);
    const seen = new Set<number>();
    for (const partNumber of input.partNumbers) {
      if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > maxPartNumber || seen.has(partNumber)) {
        throw new MediaError('INVALID_REQUEST');
      }
      seen.add(partNumber);
    }

    const urlExpiresAtMs = nowMs + PRESIGN_TTL_SECONDS * 1000;
    const partSizeBytes = row.part_size_bytes;
    const urls = await Promise.all(
      input.partNumbers.map(async (partNumber) => {
        const expectedPartLength =
          partNumber < maxPartNumber ? partSizeBytes : declaredSize - (maxPartNumber - 1) * partSizeBytes;
        return {
          partNumber,
          url: await this.s3.presignUploadPart(
            row.s3_key,
            row.s3_upload_id!,
            partNumber,
            expectedPartLength,
            PRESIGN_TTL_SECONDS,
          ),
          expiresAtMs: urlExpiresAtMs,
        };
      }),
    );
    return { urls };
  }

  async getUploadStatus(input: GetUploadStatusInput): Promise<GetUploadStatusResult> {
    assertNonEmptyId(input.requesterDeviceId);
    const row = await this.loadBlob(input.blobId);
    if (row.owner_device_id !== input.requesterDeviceId) {
      throw new MediaError('FORBIDDEN');
    }

    let uploadedParts: ListedPart[] = [];
    if (row.upload_mode === 'multipart' && row.upload_state === 'uploading' && row.s3_upload_id) {
      uploadedParts = await this.s3.listParts(row.s3_key, row.s3_upload_id);
    }

    return {
      blobId: row.blob_id,
      uploadState: row.upload_state,
      uploadMode: row.upload_mode,
      uploadedParts,
    };
  }

  async completeUpload(input: CompleteUploadInput): Promise<CompleteUploadResult> {
    assertNonEmptyId(input.requesterDeviceId);
    const row = await this.loadBlob(input.blobId);
    if (row.owner_device_id !== input.requesterDeviceId) {
      throw new MediaError('FORBIDDEN');
    }
    if (row.upload_state !== 'uploading') {
      throw new MediaError('INVALID_STATE');
    }

    const nowMs = this.now();
    if (row.expires_at.getTime() <= nowMs) {
      throw new MediaError('BLOB_EXPIRED');
    }

    const declaredSize = Number(row.declared_size_bytes);
    const cap = maxBytesForClass(row.media_class);
    let actualSize: number;

    if (row.upload_mode === 'single') {
      const head = await this.s3.headObject(row.s3_key);
      if (head === null) {
        throw new MediaError('INVALID_STATE');
      }
      actualSize = head.contentLength;
      if (actualSize > cap) {
        await this.s3.deleteObject(row.s3_key);
        await this.pool.query(`UPDATE media.media_blobs SET upload_state = 'failed', expires_at = $2 WHERE blob_id = $1`, [
          row.blob_id,
          new Date(nowMs),
        ]);
        throw new MediaError('BLOB_TOO_LARGE');
      }
      if (actualSize <= 0 || actualSize > declaredSize) {
        await this.s3.deleteObject(row.s3_key);
        await this.pool.query(`UPDATE media.media_blobs SET upload_state = 'failed', expires_at = $2 WHERE blob_id = $1`, [
          row.blob_id,
          new Date(nowMs),
        ]);
        throw new MediaError('SIZE_MISMATCH');
      }
    } else {
      if (!row.s3_upload_id) {
        throw new MediaError('INVALID_STATE');
      }
      const listed = await this.s3.listParts(row.s3_key, row.s3_upload_id);
      if (listed.length === 0) {
        throw new MediaError('INVALID_STATE');
      }

      const listedByNum = new Map(listed.map((p) => [p.partNumber, p]));
      const partsToComplete: CompletedPartInput[] = [];
      let totalSize = 0;

      if (input.parts !== undefined && input.parts.length > 0) {
        const seen = new Set<number>();
        for (const p of input.parts) {
          if (!Number.isSafeInteger(p.partNumber) || p.partNumber < 1 || !p.etag || seen.has(p.partNumber)) {
            throw new MediaError('INVALID_REQUEST');
          }
          seen.add(p.partNumber);
          const found = listedByNum.get(p.partNumber);
          if (!found || normalizeEtag(found.etag) !== normalizeEtag(p.etag)) {
            throw new MediaError('INVALID_STATE');
          }
          totalSize += found.sizeBytes;
          partsToComplete.push({ partNumber: p.partNumber, etag: found.etag });
        }
      } else {
        for (const p of listed) {
          totalSize += p.sizeBytes;
          partsToComplete.push({ partNumber: p.partNumber, etag: p.etag });
        }
      }

      if (totalSize > cap) {
        await this.s3.abortMultipartUpload(row.s3_key, row.s3_upload_id);
        await this.pool.query(`UPDATE media.media_blobs SET upload_state = 'failed', expires_at = $2 WHERE blob_id = $1`, [
          row.blob_id,
          new Date(nowMs),
        ]);
        throw new MediaError('BLOB_TOO_LARGE');
      }
      if (totalSize <= 0 || totalSize !== declaredSize) {
        await this.s3.abortMultipartUpload(row.s3_key, row.s3_upload_id);
        await this.pool.query(`UPDATE media.media_blobs SET upload_state = 'failed', expires_at = $2 WHERE blob_id = $1`, [
          row.blob_id,
          new Date(nowMs),
        ]);
        throw new MediaError('SIZE_MISMATCH');
      }

      await this.s3.completeMultipartUpload(row.s3_key, row.s3_upload_id, partsToComplete);
      actualSize = totalSize;
    }

    const completedExpiresAtMs = nowMs + COMPLETED_BLOB_TTL_MS;
    const updated = await this.pool.query(
      `UPDATE media.media_blobs
       SET upload_state = 'ready', actual_size_bytes = $2, expires_at = $3
       WHERE blob_id = $1 AND upload_state = 'uploading'
       RETURNING blob_id`,
      [row.blob_id, actualSize, new Date(completedExpiresAtMs)],
    );
    if (updated.rowCount === 0) {
      throw new MediaError('INVALID_STATE');
    }

    return {
      blobId: row.blob_id,
      expiresAtMs: completedExpiresAtMs,
    };
  }

  async abortUpload(input: AbortUploadInput): Promise<void> {
    assertNonEmptyId(input.requesterDeviceId);
    const row = await this.loadBlob(input.blobId);
    if (row.owner_device_id !== input.requesterDeviceId) {
      throw new MediaError('FORBIDDEN');
    }
    if (row.upload_state !== 'uploading') {
      throw new MediaError('INVALID_STATE');
    }

    if (row.upload_mode === 'multipart' && row.s3_upload_id) {
      await this.s3.abortMultipartUpload(row.s3_key, row.s3_upload_id);
    } else {
      await this.s3.deleteObject(row.s3_key);
    }

    await this.pool.query(
      `UPDATE media.media_blobs SET upload_state = 'aborted', expires_at = $2 WHERE blob_id = $1`,
      [row.blob_id, new Date(this.now())],
    );
  }

  async getDownloadUrl(input: GetDownloadUrlInput): Promise<GetDownloadUrlResult> {
    assertNonEmptyId(input.requesterDeviceId);
    const row = await this.loadBlob(input.blobId);

    const isMember = await this.membership.checkMembership(row.conversation_id, input.requesterDeviceId);
    if (!isMember) {
      throw new MediaError('NOT_A_MEMBER');
    }

    const nowMs = this.now();
    if (row.expires_at.getTime() <= nowMs) {
      throw new MediaError('BLOB_EXPIRED');
    }
    if (row.upload_state !== 'ready') {
      throw new MediaError('INVALID_STATE');
    }

    const downloadUrl = await this.s3.presignGetObject(row.s3_key, PRESIGN_TTL_SECONDS);
    return {
      downloadUrl,
      ciphertextSizeBytes: Number(row.actual_size_bytes ?? row.declared_size_bytes),
      expiresAtMs: nowMs + PRESIGN_TTL_SECONDS * 1000,
    };
  }
}
