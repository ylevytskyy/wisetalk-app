import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import type { MediaS3 } from './media.s3';
import { SCHEMA } from './schema';
import { TRANSFER_BLOB_TTL_MS, TransferService } from './transfer.service';
import { TtlCleanupService } from './ttl-cleanup';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('TransferService & TTL cleanup (M9 S2)', () => {
  let pg: TestPostgres;
  let service: ServiceDb;
  let deletedKeys: string[];
  let mockS3: MediaS3;
  let transfers: TransferService;
  let cleanup: TtlCleanupService;
  let nowMs: number;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_media', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_media', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });

    deletedKeys = [];
    nowMs = Date.now();
    mockS3 = {
      presignPutObject: vi.fn(async (key: string) => `https://s3.local/put/${key}`),
      presignGetObject: vi.fn(async (key: string) => `https://s3.local/get/${key}`),
      deleteObject: vi.fn(async (key: string) => {
        deletedKeys.push(key);
      }),
      abortMultipartUpload: vi.fn(async () => undefined),
    } as unknown as MediaS3;

    transfers = new TransferService({ pool: service.pool, s3: mockS3, now: () => nowMs });
    cleanup = new TtlCleanupService({ pool: service.pool, s3: mockS3, now: () => nowMs });
  }, 60_000);

  afterAll(async () => {
    await service?.pool.end();
    await pg?.stop();
  });

  it('scopes download to targetDeviceId and deletes S3 object + row on AckTransferBlob', async () => {
    const accountId = randomUUID();
    const primaryId = randomUUID();
    const linkedId = randomUUID();
    const otherId = randomUUID();

    const init = await transfers.initTransferUpload({
      accountId,
      ownerDeviceId: primaryId,
      targetDeviceId: linkedId,
      ciphertextSizeBytes: 1024,
    });
    expect(init.uploadUrl).toContain(init.transferId);
    expect(init.expiresAtMs).toBe(nowMs + TRANSFER_BLOB_TTL_MS);

    // Other device is forbidden.
    await expect(
      transfers.getTransferDownloadUrl({ transferId: init.transferId, accountId, requesterDeviceId: otherId }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Target device gets download URL.
    const dl = await transfers.getTransferDownloadUrl({
      transferId: init.transferId,
      accountId,
      requesterDeviceId: linkedId,
    });
    expect(dl.downloadUrl).toContain(init.transferId);
    expect(dl.ciphertextSizeBytes).toBe(1024);

    // Ack deletes row and S3 object immediately.
    await transfers.ackTransferBlob({ transferId: init.transferId, accountId, requesterDeviceId: linkedId });
    expect(deletedKeys).toContain(`transfers/${accountId}/${init.transferId}`);

    await expect(
      transfers.getTransferDownloadUrl({ transferId: init.transferId, accountId, requesterDeviceId: linkedId }),
    ).rejects.toMatchObject({ code: 'BLOB_NOT_FOUND' });
  });

  it('sweeps expired transfer blobs via TtlCleanupService', async () => {
    const accountId = randomUUID();
    const init = await transfers.initTransferUpload({
      accountId,
      ownerDeviceId: randomUUID(),
      targetDeviceId: randomUUID(),
      ciphertextSizeBytes: 2048,
    });

    const res = await cleanup.purgeExpired(new Date(nowMs + TRANSFER_BLOB_TTL_MS + 1000));
    expect(res.totalDeleted).toBeGreaterThanOrEqual(1);
    expect(deletedKeys).toContain(`transfers/${accountId}/${init.transferId}`);
  });
});
