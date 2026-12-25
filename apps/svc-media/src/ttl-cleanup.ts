import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import type { Pool } from 'pg';
import type { MediaS3 } from './media.s3';

export interface TtlCleanupDeps {
  pool: Pool;
  s3: MediaS3;
  /** Sweep interval in ms; 0 disables background sweeping (tests call `purgeExpired` directly). */
  intervalMs?: number;
  now?: () => number;
}

export interface PurgeResult {
  completedDeleted: number;
  incompleteAborted: number;
  totalDeleted: number;
}

interface ExpiredRow {
  blob_id: string;
  s3_key: string;
  upload_mode: string;
  upload_state: string;
  s3_upload_id: string | null;
}

/**
 * Periodically sweeps expired Media Blobs:
 * - Completed blobs past 30-day TTL: S3 DeleteObject + DB hard-delete
 * - Incomplete uploads past 24-hour TTL: S3 AbortMultipartUpload / DeleteObject + DB hard-delete
 * - Aborted/failed rows: DB hard-delete
 */
export class TtlCleanupService implements OnModuleInit, OnApplicationShutdown {
  private readonly pool: Pool;
  private readonly s3: MediaS3;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(deps: TtlCleanupDeps) {
    this.pool = deps.pool;
    this.s3 = deps.s3;
    this.intervalMs = deps.intervalMs ?? 0;
    this.now = deps.now ?? Date.now;
  }

  onModuleInit(): void {
    if (this.intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.purgeExpired().catch(() => {
        // Never crash the sweep timer.
      });
    }, this.intervalMs);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async purgeExpired(at?: Date): Promise<PurgeResult> {
    const cutoff = at ?? new Date(this.now());
    const { rows } = await this.pool.query<ExpiredRow>(
      `SELECT blob_id, s3_key, upload_mode, upload_state, s3_upload_id
       FROM media.media_blobs
       WHERE expires_at <= $1
       ORDER BY expires_at ASC
       LIMIT 500`,
      [cutoff],
    );

    let completedDeleted = 0;
    let incompleteAborted = 0;
    let totalDeleted = 0;

    for (const row of rows) {
      try {
        const deleted = await this.pool.query(
          `DELETE FROM media.media_blobs WHERE blob_id = $1 AND expires_at <= $2 RETURNING blob_id`,
          [row.blob_id, cutoff],
        );
        if (deleted.rowCount === 0) {
          continue;
        }
        if (row.upload_state === 'uploading') {
          if (row.upload_mode === 'multipart' && row.s3_upload_id) {
            await this.s3.abortMultipartUpload(row.s3_key, row.s3_upload_id);
          } else {
            await this.s3.deleteObject(row.s3_key);
          }
          incompleteAborted += 1;
        } else if (row.upload_state === 'ready') {
          await this.s3.deleteObject(row.s3_key);
          completedDeleted += 1;
        }
        totalDeleted += 1;
      } catch (err) {
        console.error('svc-media ttl-cleanup: failed to purge expired blob', row.blob_id, err);
      }
    }

    const expiredTransfers = await this.pool.query<{ transfer_id: string; s3_key: string }>(
      `SELECT transfer_id, s3_key FROM media.transfer_blobs WHERE expires_at <= $1 ORDER BY expires_at ASC LIMIT 500`,
      [cutoff],
    );
    for (const row of expiredTransfers.rows) {
      try {
        const deleted = await this.pool.query(
          `DELETE FROM media.transfer_blobs WHERE transfer_id = $1 AND expires_at <= $2 RETURNING transfer_id`,
          [row.transfer_id, cutoff],
        );
        if (deleted.rowCount === 0) continue;
        await this.s3.deleteObject(row.s3_key);
        completedDeleted += 1;
        totalDeleted += 1;
      } catch (err) {
        console.error('svc-media ttl-cleanup: failed to purge expired transfer blob', row.transfer_id, err);
      }
    }

    return { completedDeleted, incompleteAborted, totalDeleted };
  }
}
