import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  MediaClass,
  MediaServiceClient,
  MessagingServiceService,
  UploadMode,
  UploadState,
  type CheckMembershipRequest,
} from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcServerHost, signInternalToken, unary } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { SCHEMA } from './schema';
import { startSeaweedFs, type TestSeaweedFs } from './test-seaweedfs';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('MediaService over gRPC', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let s3Container: TestSeaweedFs;
  let app: INestApplicationContext | undefined;
  let client: MediaServiceClient | undefined;
  let messagingHost: GrpcServerHost | undefined;
  const members = new Set<string>();

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    [pg, vk, s3Container] = await Promise.all([startPostgres(), startValkey(), startSeaweedFs()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_media', password: ROLE_PASSWORD });
  });

  afterEach(async () => {
    client?.close();
    await app?.close();
    await messagingHost?.stop();
    app = client = messagingHost = undefined;
    members.clear();
  });

  afterAll(async () => {
    await Promise.all([pg?.stop(), vk?.stop(), s3Container?.stop()]);
  });

  async function start(): Promise<MediaServiceClient> {
    messagingHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-messaging' });
    messagingHost.addService(MessagingServiceService, {
      checkMembership: unary(async (req: CheckMembershipRequest) => ({
        isMember: members.has(`${req.conversationId}:${req.deviceId}`),
      })),
    });
    const messagingPort = await messagingHost.start();

    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_media', ROLE_PASSWORD),
        valkeyUrl: vk.url,
        grpcAddress: '127.0.0.1:0',
        messagingGrpcAddress: `127.0.0.1:${messagingPort}`,
        s3: {
          endpoint: s3Container.endpoint,
          region: s3Container.region,
          accessKeyId: s3Container.accessKeyId,
          secretAccessKey: s3Container.secretAccessKey,
          bucket: 'wisetalk-media-grpc-test',
        },
        migrationsFolder,
        cleanupIntervalMs: 0,
      }),
      { logger: false },
    );
    client = new MediaServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());
    return client;
  }

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-media')}`);
    return m;
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  it('answers UNAUTHENTICATED with no token and PERMISSION_DENIED for wrong audience', async () => {
    const c = await start();
    expect(
      await failure(
        callUnary((cb) =>
          c.initUpload(
            {
              conversationId: randomUUID(),
              ownerAccountId: randomUUID(),
              ownerDeviceId: randomUUID(),
              ciphertextSizeBytes: 1024,
              mediaClass: MediaClass.MEDIA_CLASS_SMALL,
            },
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.UNAUTHENTICATED });

    expect(
      await failure(
        callUnary((cb) =>
          c.initUpload(
            {
              conversationId: randomUUID(),
              ownerAccountId: randomUUID(),
              ownerDeviceId: randomUUID(),
              ciphertextSizeBytes: 1024,
              mediaClass: MediaClass.MEDIA_CLASS_SMALL,
            },
            md(signInternalToken('svc-keys')),
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  it('round-trips InitUpload, GetUploadStatus, CompleteUpload, and GetDownloadUrl over internal-auth gRPC with CheckMembership', async () => {
    const c = await start();
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const charlieDev = randomUUID();
    members.add(`${convId}:${aliceDev}`);
    members.add(`${convId}:${bobDev}`);

    const payload = randomBytes(4096);
    const init = await callUnary((cb) =>
      c.initUpload(
        {
          conversationId: convId,
          ownerAccountId: aliceAcc,
          ownerDeviceId: aliceDev,
          ciphertextSizeBytes: payload.byteLength,
          mediaClass: MediaClass.MEDIA_CLASS_SMALL,
        },
        md(),
        cb,
      ),
    );
    expect(init.uploadMode).toBe(UploadMode.UPLOAD_MODE_SINGLE);
    expect(init.uploadUrl).toBeTruthy();

    const statusBefore = await callUnary((cb) =>
      c.getUploadStatus({ blobId: init.blobId, requesterDeviceId: aliceDev }, md(), cb),
    );
    expect(statusBefore.uploadState).toBe(UploadState.UPLOAD_STATE_UPLOADING);

    const putRes = await fetch(init.uploadUrl, { method: 'PUT', body: payload });
    expect(putRes.ok).toBe(true);

    const completed = await callUnary((cb) =>
      c.completeUpload({ blobId: init.blobId, requesterDeviceId: aliceDev, parts: [] }, md(), cb),
    );
    expect(completed.blobId).toBe(init.blobId);

    // Non-member Charlie is rejected with PERMISSION_DENIED / NOT_A_MEMBER
    expect(
      await failure(callUnary((cb) => c.getDownloadUrl({ blobId: init.blobId, requesterDeviceId: charlieDev }, md(), cb))),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED, details: 'NOT_A_MEMBER' });

    // Member Bob gets working presigned download URL
    const dl = await callUnary((cb) => c.getDownloadUrl({ blobId: init.blobId, requesterDeviceId: bobDev }, md(), cb));
    expect(dl.ciphertextSizeBytes).toBe(payload.byteLength);
    const getRes = await fetch(dl.downloadUrl);
    expect(getRes.ok).toBe(true);
    expect(Buffer.from(await getRes.arrayBuffer()).equals(payload)).toBe(true);
  });
});
