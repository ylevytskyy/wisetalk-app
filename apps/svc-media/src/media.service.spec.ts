import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import {
  COMPLETED_BLOB_TTL_MS,
  INCOMPLETE_UPLOAD_TTL_MS,
  LARGE_BLOB_MAX_BYTES,
  MULTIPART_PART_SIZE_BYTES,
  SMALL_BLOB_MAX_BYTES,
} from './media.errors';
import { MediaS3 } from './media.s3';
import { MediaService, type MembershipChecker } from './media.service';
import { SCHEMA } from './schema';
import { startSeaweedFs, type TestSeaweedFs } from './test-seaweedfs';
import { TtlCleanupService } from './ttl-cleanup';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const BUCKET = 'wisetalk-media-test';

describe('svc-media services (Postgres + Valkey + SeaweedFS Testcontainers)', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let s3Container: TestSeaweedFs;
  let db: ServiceDb;
  let valkey: Valkey;
  let s3: MediaS3;
  let clockMs: number;
  let members: Set<string>;
  let membership: MembershipChecker;
  let service: MediaService;
  let cleanup: TtlCleanupService;

  const memberKey = (convId: string, deviceId: string) => `${convId}:${deviceId}`;

  beforeAll(async () => {
    [pg, vk, s3Container] = await Promise.all([startPostgres(), startValkey(), startSeaweedFs()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_media', password: ROLE_PASSWORD });
    db = createServiceDb(pg.urlFor('svc_media', ROLE_PASSWORD));
    await runMigrations(db.pool, { migrationsFolder, schema: SCHEMA });
    valkey = createValkey(vk.url);
    s3 = new MediaS3({
      endpoint: s3Container.endpoint,
      region: s3Container.region,
      accessKeyId: s3Container.accessKeyId,
      secretAccessKey: s3Container.secretAccessKey,
      bucket: BUCKET,
    });
    await s3.ensureBucket();
  });

  beforeEach(async () => {
    clockMs = Date.now();
    members = new Set();
    membership = {
      async checkMembership(conversationId: string, deviceId: string): Promise<boolean> {
        return members.has(memberKey(conversationId, deviceId));
      },
    };
    await db.pool.query('TRUNCATE media.media_blobs RESTART IDENTITY CASCADE');
    await valkey.flushdb();
    service = new MediaService({
      pool: db.pool,
      valkey,
      s3,
      membership,
      dailyQuotaBytes: 32 * 1024 * 1024, // 32 MiB for fast quota tests
      now: () => clockMs,
    });
    cleanup = new TtlCleanupService({ pool: db.pool, s3, now: () => clockMs });
  });

  afterAll(async () => {
    s3?.close();
    valkey?.disconnect();
    await db?.pool.end();
    await Promise.all([pg?.stop(), vk?.stop(), s3Container?.stop()]);
  });

  it('configures CORS on the SeaweedFS bucket with PUT/GET/HEAD and ExposeHeaders: ETag', async () => {
    const cors = await s3.getBucketCors();
    expect(cors.length).toBeGreaterThanOrEqual(1);
    expect(cors[0]!.AllowedMethods).toEqual(expect.arrayContaining(['PUT', 'GET', 'HEAD']));
    expect(cors[0]!.ExposeHeaders).toContain('ETag');

    const preflight = await fetch(`${s3Container.endpoint}/${BUCKET}/cors-probe`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:8081',
        'Access-Control-Request-Method': 'PUT',
      },
    });
    expect(preflight.status).toBeLessThan(400);
    const expose = preflight.headers.get('access-control-expose-headers') ?? '';
    expect(expose.toLowerCase()).toContain('etag');
  });

  it('round-trips a single-PUT upload (<= 5 MiB) and presigned download returns exact bytes', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    members.add(memberKey(convId, aliceDev));
    members.add(memberKey(convId, bobDev));

    const payload = randomBytes(128 * 1024);
    const init = await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: payload.byteLength,
      mediaClass: 'small',
    });

    expect(init.uploadMode).toBe('single');
    expect(init.uploadUrl).toBeTruthy();

    const putRes = await fetch(init.uploadUrl!, {
      method: 'PUT',
      body: payload,
    });
    expect(putRes.ok).toBe(true);

    const completed = await service.completeUpload({
      blobId: init.blobId,
      requesterDeviceId: aliceDev,
    });
    expect(completed.blobId).toBe(init.blobId);
    expect(completed.expiresAtMs).toBeGreaterThanOrEqual(clockMs + COMPLETED_BLOB_TTL_MS - 1000);

    const dl = await service.getDownloadUrl({ blobId: init.blobId, requesterDeviceId: bobDev });
    expect(dl.ciphertextSizeBytes).toBe(payload.byteLength);
    const getRes = await fetch(dl.downloadUrl);
    expect(getRes.ok).toBe(true);
    const downloaded = Buffer.from(await getRes.arrayBuffer());
    expect(downloaded.equals(payload)).toBe(true);
  });

  it('round-trips a 2-part Multipart upload (> 5 MiB) with GetUploadStatus resume and returns exact concatenated bytes', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    members.add(memberKey(convId, aliceDev));
    members.add(memberKey(convId, bobDev));

    const part1 = randomBytes(MULTIPART_PART_SIZE_BYTES);
    const part2 = randomBytes(100 * 1024);
    const totalSize = part1.byteLength + part2.byteLength;

    const init = await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: totalSize,
      mediaClass: 'large',
    });

    expect(init.uploadMode).toBe('multipart');
    expect(init.partSizeBytes).toBe(MULTIPART_PART_SIZE_BYTES);
    expect(init.partCount).toBe(2);

    // Upload part 1 only
    const urls1 = await service.getUploadPartUrls({
      blobId: init.blobId,
      requesterDeviceId: aliceDev,
      partNumbers: [1],
    });
    expect(urls1.urls).toHaveLength(1);
    const put1 = await fetch(urls1.urls[0]!.url, { method: 'PUT', body: part1 });
    expect(put1.ok).toBe(true);
    const etag1 = put1.headers.get('etag');
    expect(etag1).toBeTruthy();

    // Query GetUploadStatus to prove resume sees part 1
    const status = await service.getUploadStatus({ blobId: init.blobId, requesterDeviceId: aliceDev });
    expect(status.uploadState).toBe('uploading');
    expect(status.uploadMode).toBe('multipart');
    expect(status.uploadedParts).toHaveLength(1);
    expect(status.uploadedParts[0]!.partNumber).toBe(1);
    expect(status.uploadedParts[0]!.sizeBytes).toBe(part1.byteLength);

    // Resume: request part 2 URL, upload part 2, complete
    const urls2 = await service.getUploadPartUrls({
      blobId: init.blobId,
      requesterDeviceId: aliceDev,
      partNumbers: [2],
    });
    const put2 = await fetch(urls2.urls[0]!.url, { method: 'PUT', body: part2 });
    expect(put2.ok).toBe(true);
    const etag2 = put2.headers.get('etag');
    expect(etag2).toBeTruthy();

    const completed = await service.completeUpload({
      blobId: init.blobId,
      requesterDeviceId: aliceDev,
      parts: [
        { partNumber: 1, etag: etag1! },
        { partNumber: 2, etag: etag2! },
      ],
    });
    expect(completed.blobId).toBe(init.blobId);

    const dl = await service.getDownloadUrl({ blobId: init.blobId, requesterDeviceId: bobDev });
    expect(dl.ciphertextSizeBytes).toBe(totalSize);
    const getRes = await fetch(dl.downloadUrl);
    expect(getRes.ok).toBe(true);
    const downloaded = Buffer.from(await getRes.arrayBuffer());
    expect(downloaded.equals(Buffer.concat([part1, part2]))).toBe(true);
  });

  it('aborts an in-progress multipart upload and cleans up S3 parts', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    members.add(memberKey(convId, aliceDev));

    const part1 = randomBytes(MULTIPART_PART_SIZE_BYTES);
    const init = await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: MULTIPART_PART_SIZE_BYTES + 1024,
      mediaClass: 'large',
    });

    const { urls } = await service.getUploadPartUrls({
      blobId: init.blobId,
      requesterDeviceId: aliceDev,
      partNumbers: [1],
    });
    const put1 = await fetch(urls[0]!.url, { method: 'PUT', body: part1 });
    expect(put1.ok).toBe(true);

    const { rows } = await db.pool.query<{ s3_key: string; s3_upload_id: string }>(
      'SELECT s3_key, s3_upload_id FROM media.media_blobs WHERE blob_id = $1',
      [init.blobId],
    );
    const { s3_key: s3Key, s3_upload_id: s3UploadId } = rows[0]!;

    await service.abortUpload({ blobId: init.blobId, requesterDeviceId: aliceDev });

    // S3 multipart upload is gone
    await expect(s3.listParts(s3Key, s3UploadId)).rejects.toThrow();
    // Completing an aborted upload fails with INVALID_STATE
    await expect(service.completeUpload({ blobId: init.blobId, requesterDeviceId: aliceDev })).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });

  it('enforces NOT_A_MEMBER on InitUpload/GetDownloadUrl and FORBIDDEN on non-owner upload mutations', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const charlieAcc = randomUUID();
    const charlieDev = randomUUID();
    members.add(memberKey(convId, aliceDev));
    members.add(memberKey(convId, bobDev));

    // Charlie (non-member) cannot init upload
    await expect(
      service.initUpload({
        conversationId: convId,
        ownerAccountId: charlieAcc,
        ownerDeviceId: charlieDev,
        ciphertextSizeBytes: 1024,
        mediaClass: 'small',
      }),
    ).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });

    const payload = randomBytes(1024);
    const init = await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: payload.byteLength,
      mediaClass: 'small',
    });

    // Bob (member, but not owner) cannot query status, complete, or abort Alice's upload
    await expect(service.getUploadStatus({ blobId: init.blobId, requesterDeviceId: bobDev })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(service.completeUpload({ blobId: init.blobId, requesterDeviceId: bobDev })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(service.abortUpload({ blobId: init.blobId, requesterDeviceId: bobDev })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    // Alice completes upload
    const put = await fetch(init.uploadUrl!, { method: 'PUT', body: payload });
    expect(put.ok).toBe(true);
    await service.completeUpload({ blobId: init.blobId, requesterDeviceId: aliceDev });

    // Charlie (non-member) cannot download
    await expect(service.getDownloadUrl({ blobId: init.blobId, requesterDeviceId: charlieDev })).rejects.toMatchObject({
      code: 'NOT_A_MEMBER',
    });
  });

  it('rejects blobs exceeding size caps (BLOB_TOO_LARGE) and Account daily quota (QUOTA_EXCEEDED) before creating S3 objects', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    members.add(memberKey(convId, aliceDev));

    await expect(
      service.initUpload({
        conversationId: convId,
        ownerAccountId: aliceAcc,
        ownerDeviceId: aliceDev,
        ciphertextSizeBytes: SMALL_BLOB_MAX_BYTES + 1,
        mediaClass: 'small',
      }),
    ).rejects.toMatchObject({ code: 'BLOB_TOO_LARGE' });

    await expect(
      service.initUpload({
        conversationId: convId,
        ownerAccountId: aliceAcc,
        ownerDeviceId: aliceDev,
        ciphertextSizeBytes: LARGE_BLOB_MAX_BYTES + 1,
        mediaClass: 'large',
      }),
    ).rejects.toMatchObject({ code: 'BLOB_TOO_LARGE' });

    // Daily quota in test is 32 MiB; two 16 MiB uploads succeed, third exceeds quota
    await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: 16 * 1024 * 1024,
      mediaClass: 'large',
    });
    await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: 16 * 1024 * 1024,
      mediaClass: 'large',
    });
    await expect(
      service.initUpload({
        conversationId: convId,
        ownerAccountId: aliceAcc,
        ownerDeviceId: aliceDev,
        ciphertextSizeBytes: 1024,
        mediaClass: 'small',
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    const { rows } = await db.pool.query('SELECT blob_id FROM media.media_blobs');
    expect(rows).toHaveLength(2);
  });

  it('rejects tampered/oversized uploads on CompleteUpload with SIZE_MISMATCH and deletes the S3 object', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    members.add(memberKey(convId, aliceDev));

    // Multipart upload declaring 6 MiB:
    // 1. Attempting to upload an oversized part 2 (2 MiB instead of signed 1 MiB ContentLength) is rejected by S3 itself.
    const init = await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: 6 * 1024 * 1024,
      mediaClass: 'large',
    });

    const { urls } = await service.getUploadPartUrls({
      blobId: init.blobId,
      requesterDeviceId: aliceDev,
      partNumbers: [1, 2],
    });
    const put1 = await fetch(urls[0]!.url, { method: 'PUT', body: randomBytes(5 * 1024 * 1024) });
    const put2Oversized = await fetch(urls[1]!.url, { method: 'PUT', body: randomBytes(2 * 1024 * 1024) });
    expect(put1.ok).toBe(true);
    expect(put2Oversized.ok).toBe(false);

    // 2. Completing with missing/mismatched total size (only 5 MiB uploaded vs 6 MiB declared) rejects with SIZE_MISMATCH and aborts on S3.
    const { rows } = await db.pool.query<{ s3_key: string; s3_upload_id: string }>(
      'SELECT s3_key, s3_upload_id FROM media.media_blobs WHERE blob_id = $1',
      [init.blobId],
    );

    await expect(
      service.completeUpload({
        blobId: init.blobId,
        requesterDeviceId: aliceDev,
        parts: [{ partNumber: 1, etag: put1.headers.get('etag')! }],
      }),
    ).rejects.toMatchObject({ code: 'SIZE_MISMATCH' });

    // Multipart upload was aborted on S3
    await expect(s3.listParts(rows[0]!.s3_key, rows[0]!.s3_upload_id)).rejects.toThrow();
  });

  it('purges expired completed blobs (30 d) and aborts expired incomplete multipart uploads (24 h)', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    members.add(memberKey(convId, aliceDev));

    // 1. Completed single-PUT blob
    const payload = randomBytes(2048);
    const single = await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: payload.byteLength,
      mediaClass: 'small',
    });
    await fetch(single.uploadUrl!, { method: 'PUT', body: payload });
    await service.completeUpload({ blobId: single.blobId, requesterDeviceId: aliceDev });

    // 2. Incomplete multipart upload
    const multi = await service.initUpload({
      conversationId: convId,
      ownerAccountId: aliceAcc,
      ownerDeviceId: aliceDev,
      ciphertextSizeBytes: MULTIPART_PART_SIZE_BYTES + 1024,
      mediaClass: 'large',
    });
    const { urls } = await service.getUploadPartUrls({
      blobId: multi.blobId,
      requesterDeviceId: aliceDev,
      partNumbers: [1],
    });
    await fetch(urls[0]!.url, { method: 'PUT', body: randomBytes(MULTIPART_PART_SIZE_BYTES) });

    const { rows: beforeRows } = await db.pool.query<{ blob_id: string; s3_key: string; s3_upload_id: string | null }>(
      'SELECT blob_id, s3_key, s3_upload_id FROM media.media_blobs',
    );
    const singleRow = beforeRows.find((r) => r.blob_id === single.blobId)!;
    const multiRow = beforeRows.find((r) => r.blob_id === multi.blobId)!;

    // Advance clock past 24 hours: incomplete multipart expires, completed blob survives
    clockMs += INCOMPLETE_UPLOAD_TTL_MS + 1000;
    const sweep1 = await cleanup.purgeExpired();
    expect(sweep1.incompleteAborted).toBe(1);
    expect(sweep1.completedDeleted).toBe(0);
    await expect(s3.listParts(multiRow.s3_key, multiRow.s3_upload_id!)).rejects.toThrow();
    expect(await s3.headObject(singleRow.s3_key)).not.toBeNull();

    // Advance clock past 30 days: completed blob expires and is deleted from S3 + DB
    clockMs += COMPLETED_BLOB_TTL_MS + 1000;
    const sweep2 = await cleanup.purgeExpired();
    expect(sweep2.completedDeleted).toBe(1);
    expect(await s3.headObject(singleRow.s3_key)).toBeNull();
    const { rows: afterRows } = await db.pool.query('SELECT blob_id FROM media.media_blobs');
    expect(afterRows).toHaveLength(0);
  });
});
