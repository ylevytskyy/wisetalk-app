import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { assertNonEmptyId, assertUuid, MediaError, PRESIGN_TTL_SECONDS } from './media.errors';
import type { MediaS3 } from './media.s3';

export const TRANSFER_BLOB_TTL_MS = 15 * 60 * 1000;
export const MAX_TRANSFER_BYTES = 50 * 1024 * 1024;

export interface TransferServiceDeps {
  pool: Pool;
  s3: MediaS3;
  now?: () => number;
}

interface TransferRow {
  transfer_id: string;
  account_id: string;
  owner_device_id: string;
  target_device_id: string;
  s3_key: string;
  ciphertext_size_bytes: string;
  expires_at: Date;
}

/**
 * Manages short-lived (15 min TTL) E2EE history-transfer blobs scoped to
 * `(account_id, owner_device_id, target_device_id)` (ADR 0015).
 * Objects are deleted immediately from S3 and Postgres upon `ackTransferBlob` or TTL sweep.
 */
export class TransferService {
  private readonly pool: Pool;
  private readonly s3: MediaS3;
  private readonly now: () => number;

  constructor(deps: TransferServiceDeps) {
    this.pool = deps.pool;
    this.s3 = deps.s3;
    this.now = deps.now ?? Date.now;
  }

  async initTransferUpload(input: {
    accountId: string;
    ownerDeviceId: string;
    targetDeviceId: string;
    ciphertextSizeBytes: number;
  }): Promise<{ transferId: string; uploadUrl: string; expiresAtMs: number }> {
    assertNonEmptyId(input.accountId);
    assertNonEmptyId(input.ownerDeviceId);
    assertNonEmptyId(input.targetDeviceId);
    if (
      !Number.isSafeInteger(input.ciphertextSizeBytes) ||
      input.ciphertextSizeBytes <= 0 ||
      input.ownerDeviceId === input.targetDeviceId
    ) {
      throw new MediaError('INVALID_REQUEST');
    }
    if (input.ciphertextSizeBytes > MAX_TRANSFER_BYTES) {
      throw new MediaError('BLOB_TOO_LARGE');
    }

    const transferId = randomUUID();
    const s3Key = `transfers/${input.accountId}/${transferId}`;
    const nowMs = this.now();
    const expiresAtMs = nowMs + TRANSFER_BLOB_TTL_MS;

    await this.pool.query(
      `INSERT INTO media.transfer_blobs
        (transfer_id, account_id, owner_device_id, target_device_id, s3_key, ciphertext_size_bytes, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        transferId,
        input.accountId,
        input.ownerDeviceId,
        input.targetDeviceId,
        s3Key,
        input.ciphertextSizeBytes,
        new Date(nowMs),
        new Date(expiresAtMs),
      ],
    );

    const uploadUrl = await this.s3.presignPutObject(s3Key, input.ciphertextSizeBytes, PRESIGN_TTL_SECONDS);
    return { transferId, uploadUrl, expiresAtMs };
  }

  async getTransferDownloadUrl(input: {
    transferId: string;
    accountId: string;
    requesterDeviceId: string;
  }): Promise<{ downloadUrl: string; ciphertextSizeBytes: number; expiresAtMs: number }> {
    assertUuid(input.transferId);
    assertNonEmptyId(input.accountId);
    assertNonEmptyId(input.requesterDeviceId);

    const row = await this.loadRow(input.transferId);
    if (row.account_id !== input.accountId || row.target_device_id !== input.requesterDeviceId) {
      throw new MediaError('FORBIDDEN');
    }
    if (row.expires_at.getTime() <= this.now()) {
      throw new MediaError('BLOB_EXPIRED');
    }

    const downloadUrl = await this.s3.presignGetObject(row.s3_key, PRESIGN_TTL_SECONDS);
    return {
      downloadUrl,
      ciphertextSizeBytes: Number(row.ciphertext_size_bytes),
      expiresAtMs: row.expires_at.getTime(),
    };
  }

  async ackTransferBlob(input: {
    transferId: string;
    accountId: string;
    requesterDeviceId: string;
  }): Promise<void> {
    assertUuid(input.transferId);
    assertNonEmptyId(input.accountId);
    assertNonEmptyId(input.requesterDeviceId);

    const row = await this.loadRow(input.transferId);
    if (row.account_id !== input.accountId || row.target_device_id !== input.requesterDeviceId) {
      throw new MediaError('FORBIDDEN');
    }

    await this.pool.query('DELETE FROM media.transfer_blobs WHERE transfer_id = $1', [input.transferId]);
    await this.s3.deleteObject(row.s3_key);
  }

  private async loadRow(transferId: string): Promise<TransferRow> {
    const { rows } = await this.pool.query<TransferRow>(
      `SELECT transfer_id, account_id, owner_device_id, target_device_id, s3_key, ciphertext_size_bytes, expires_at
       FROM media.transfer_blobs WHERE transfer_id = $1`,
      [transferId],
    );
    if (rows.length === 0) throw new MediaError('BLOB_NOT_FOUND');
    return rows[0];
  }
}
