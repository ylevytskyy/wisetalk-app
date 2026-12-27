import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ConversationKind, EnvelopeKind, MessagingServiceClient } from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcServerHost, signInternalToken } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('MessagingService over gRPC', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let app: INestApplicationContext | undefined;
  let client: MessagingServiceClient | undefined;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_messaging', password: ROLE_PASSWORD });
  });

  afterEach(async () => {
    client?.close();
    await app?.close();
    app = client = undefined;
  });

  afterAll(async () => {
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  async function start(): Promise<MessagingServiceClient> {
    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_messaging', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
        valkeyUrl: vk.url,
        cleanupIntervalMs: 0,
      }),
      { logger: false },
    );
    client = new MessagingServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());
    return client;
  }

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-messaging')}`);
    return m;
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  it('answers UNAUTHENTICATED with no token and PERMISSION_DENIED for wrong audience', async () => {
    const c = await start();

    expect(await failure(callUnary((cb) => c.fetchMailbox({ deviceId: randomUUID(), limit: 10, afterSeq: 0 }, cb)))).toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });
    expect(
      await failure(
        callUnary((cb) => c.fetchMailbox({ deviceId: randomUUID(), limit: 10, afterSeq: 0 }, md(signInternalToken('svc-keys')), cb)),
      ),
    ).toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
  });

  it('round-trips CreateConversation, SubmitCommit (with EPOCH_CONFLICT), SendEnvelope, FetchMailbox, AckEnvelopes, and ListConversationPeers', async () => {
    const c = await start();
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();
    const welcomeId = randomUUID();
    const commitId = randomUUID();
    const msgId = randomUUID();

    const created = await callUnary((cb) =>
      c.createConversation(
        {
          conversationId: convId,
          creatorAccountId: aliceAcc,
          creatorDeviceId: aliceDev,
          members: [
            { accountId: aliceAcc, deviceId: aliceDev },
            { accountId: bobAcc, deviceId: bobDev },
          ],
          welcomes: [{ envelopeId: welcomeId, recipientDeviceId: bobDev, payload: randomBytes(64) }],
        },
        md(),
        cb,
      ),
    );
    expect(created).toEqual({ conversationId: convId, epoch: 0 });

    const commitRes = await callUnary((cb) =>
      c.submitCommit(
        {
          conversationId: convId,
          senderDeviceId: aliceDev,
          expectedEpoch: 0,
          envelopeId: commitId,
          commitPayload: randomBytes(64),
          welcomes: [],
          addMembers: [],
          removeDeviceIds: [],
        },
        md(),
        cb,
      ),
    );
    expect(commitRes).toEqual({ conversationId: convId, epoch: 1, deliveredCount: 1 });

    // Stale expectedEpoch returns FAILED_PRECONDITION / EPOCH_CONFLICT
    expect(
      await failure(
        callUnary((cb) =>
          c.submitCommit(
            {
              conversationId: convId,
              senderDeviceId: bobDev,
              expectedEpoch: 0,
              envelopeId: randomUUID(),
              commitPayload: randomBytes(64),
              welcomes: [],
              addMembers: [],
              removeDeviceIds: [],
            },
            md(),
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, details: 'EPOCH_CONFLICT' });

    // SendEnvelope
    const sent = await callUnary((cb) =>
      c.sendEnvelope(
        {
          conversationId: convId,
          senderDeviceId: aliceDev,
          envelopeId: msgId,
          kind: EnvelopeKind.ENVELOPE_KIND_APPLICATION,
          payload: randomBytes(48),
          recipientDeviceIds: [],
        },
        md(),
        cb,
      ),
    );
    expect(sent).toEqual({ envelopeId: msgId, deliveredCount: 1 });

    // FetchMailbox returns welcome, commit, application in arrival order
    const fetched = await callUnary((cb) => c.fetchMailbox({ deviceId: bobDev, limit: 50, afterSeq: 0 }, md(), cb));
    expect(fetched.envelopes.map((e) => e.envelopeId)).toEqual([welcomeId, commitId, msgId]);
    expect(fetched.envelopes.map((e) => e.kind)).toEqual([
      EnvelopeKind.ENVELOPE_KIND_WELCOME,
      EnvelopeKind.ENVELOPE_KIND_COMMIT,
      EnvelopeKind.ENVELOPE_KIND_APPLICATION,
    ]);
    expect(fetched.hasMore).toBe(false);

    // AckEnvelopes hard-deletes
    const acked = await callUnary((cb) => c.ackEnvelopes({ deviceId: bobDev, envelopeIds: [welcomeId, commitId, msgId] }, md(), cb));
    expect(acked).toEqual({ deletedCount: 3 });
    expect((await callUnary((cb) => c.fetchMailbox({ deviceId: bobDev, limit: 50, afterSeq: 0 }, md(), cb))).envelopes).toHaveLength(0);

    // ListConversationPeers
    const peers = await callUnary((cb) => c.listConversationPeers({ accountId: aliceAcc }, md(), cb));
    expect(peers).toEqual({
      peerAccountIds: [bobAcc],
      peerDevices: [{ accountId: bobAcc, deviceId: bobDev }],
    });

    // CheckMembership
    const isMember = await callUnary((cb) => c.checkMembership({ conversationId: convId, deviceId: bobDev }, md(), cb));
    expect(isMember).toEqual({ isMember: true });
    const notMember = await callUnary((cb) => c.checkMembership({ conversationId: convId, deviceId: randomUUID() }, md(), cb));
    expect(notMember).toEqual({ isMember: false });
    const unknownConv = await callUnary((cb) => c.checkMembership({ conversationId: randomUUID(), deviceId: aliceDev }, md(), cb));
    expect(unknownConv).toEqual({ isMember: false });

    // ListConversationMembers
    const membersRes = await callUnary((cb) =>
      c.listConversationMembers({ conversationId: convId, requesterDeviceId: aliceDev }, md(), cb),
    );
    expect(membersRes.members).toEqual(
      expect.arrayContaining([
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ]),
    );
    expect(membersRes.members).toHaveLength(2);
    expect(membersRes.kind).toBe(ConversationKind.CONVERSATION_KIND_DM);
    expect(membersRes.currentEpoch).toBe(1);
    expect(
      await failure(
        callUnary((cb) => c.listConversationMembers({ conversationId: convId, requesterDeviceId: randomUUID() }, md(), cb)),
      ),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED, details: 'NOT_A_MEMBER' });
  });

  it('enforces group kind, initialEpoch, 512 KiB Welcome/Commit cap, 64 KiB application cap, and USE_GROUPS_API over gRPC', async () => {
    const c = await start();
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const charlieAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const charlieDev = randomUUID();
    const convId = randomUUID();

    const created = await callUnary((cb) =>
      c.createConversation(
        {
          conversationId: convId,
          creatorAccountId: aliceAcc,
          creatorDeviceId: aliceDev,
          kind: ConversationKind.CONVERSATION_KIND_GROUP,
          initialEpoch: 1,
          members: [
            { accountId: aliceAcc, deviceId: aliceDev },
            { accountId: bobAcc, deviceId: bobDev },
          ],
          welcomes: [{ envelopeId: randomUUID(), recipientDeviceId: bobDev, payload: randomBytes(256 * 1024) }],
        },
        md(),
        cb,
      ),
    );
    expect(created).toEqual({ conversationId: convId, epoch: 1 });

    // Direct edge-style SubmitCommit (no callerService) on kind='group' -> PERMISSION_DENIED / USE_GROUPS_API
    expect(
      await failure(
        callUnary((cb) =>
          c.submitCommit(
            {
              conversationId: convId,
              senderDeviceId: aliceDev,
              expectedEpoch: 1,
              envelopeId: randomUUID(),
              commitPayload: randomBytes(64),
              welcomes: [],
              addMembers: [],
              removeDeviceIds: [],
            },
            md(),
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED, details: 'USE_GROUPS_API' });

    // Authorized svc-groups SubmitCommit with 256 KiB Welcome succeeds and advances epoch 1 -> 2
    const request = {
      conversationId: convId,
      senderDeviceId: aliceDev,
      expectedEpoch: 1,
      envelopeId: randomUUID(),
      commitPayload: randomBytes(128 * 1024),
      welcomes: [{ envelopeId: randomUUID(), recipientDeviceId: charlieDev, payload: randomBytes(256 * 1024) }],
      addMembers: [{ accountId: charlieAcc, deviceId: charlieDev }],
      removeDeviceIds: [],
      callerService: 'svc-groups',
      requestDigest: randomBytes(32),
    };
    const { envelopeId, requestDigest } = request;
    const key = { conversationId: convId, senderDeviceId: aliceDev, envelopeId, requestDigest };
    const submit = () => callUnary((cb) => c.submitCommit(request, md(), cb));
    const find = (digest: Buffer) => callUnary((cb) => c.findAcceptedCommit({ ...key, requestDigest: digest }, md(), cb));

    expect(await find(requestDigest)).toMatchObject({ accepted: false });
    expect(await submit()).toEqual({ conversationId: convId, epoch: 2, deliveredCount: 2 });

    // The same request again gets the first result; FindAcceptedCommit knows it by its digest only
    expect(await submit()).toEqual({ conversationId: convId, epoch: 2, deliveredCount: 0 });
    const found = await find(requestDigest);
    expect(found).toMatchObject({ accepted: true, epoch: 2, joinedLaterDeviceIds: [] });
    expect(found.members).toHaveLength(3);
    expect(await find(randomBytes(32))).toMatchObject({ accepted: false, members: [] });
    expect(await failure(find(randomBytes(8)))).toMatchObject({ code: grpc.status.INVALID_ARGUMENT, details: 'INVALID_REQUEST' });

    // ListConversationMembers returns kind=GROUP and currentEpoch=2
    const groupMembersRes = await callUnary((cb) =>
      c.listConversationMembers({ conversationId: convId, requesterDeviceId: aliceDev }, md(), cb),
    );
    expect(groupMembersRes.kind).toBe(ConversationKind.CONVERSATION_KIND_GROUP);
    expect(groupMembersRes.currentEpoch).toBe(2);
    expect(groupMembersRes.members).toHaveLength(3);

    // Application Envelope > 64 KiB rejected with INVALID_ARGUMENT / PAYLOAD_TOO_LARGE
    expect(
      await failure(
        callUnary((cb) =>
          c.sendEnvelope(
            {
              conversationId: convId,
              senderDeviceId: aliceDev,
              envelopeId: randomUUID(),
              kind: EnvelopeKind.ENVELOPE_KIND_APPLICATION,
              payload: randomBytes(64 * 1024 + 1),
              recipientDeviceIds: [],
            },
            md(),
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.INVALID_ARGUMENT, details: 'PAYLOAD_TOO_LARGE' });
  });
});
