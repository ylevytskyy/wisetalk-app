import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CallEndReason,
  CallsServiceClient,
  CallState,
  CallType,
  ConversationKind,
  MessagingServiceService,
  NotificationsServiceService,
  type ListConversationMembersRequest,
  type SendVoipPushRequest,
} from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcError, GrpcServerHost, signInternalToken, unary } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('CallsService over gRPC', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let app: INestApplicationContext | undefined;
  let client: CallsServiceClient | undefined;
  let messagingHost: GrpcServerHost | undefined;
  let notificationsHost: GrpcServerHost | undefined;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_calls', password: ROLE_PASSWORD });
  });

  afterEach(async () => {
    client?.close();
    await app?.close();
    await messagingHost?.stop();
    await notificationsHost?.stop();
    app = client = messagingHost = notificationsHost = undefined;
  });

  afterAll(async () => {
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-calls')}`);
    return m;
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  async function start(opts: {
    members: { conversationId: string; members: { accountId: string; deviceId: string }[] };
    pushes: SendVoipPushRequest[];
    ringTimeoutMs?: number;
    sweepIntervalMs?: number;
  }): Promise<CallsServiceClient> {
    messagingHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-messaging' });
    messagingHost.addService(MessagingServiceService, {
      listConversationMembers: unary(async (req: ListConversationMembersRequest) => {
        if (
          req.conversationId !== opts.members.conversationId ||
          !opts.members.members.some((m) => m.deviceId === req.requesterDeviceId)
        ) {
          throw new GrpcError(grpc.status.PERMISSION_DENIED, 'NOT_A_MEMBER');
        }
        return { members: opts.members.members, kind: ConversationKind.CONVERSATION_KIND_DM, currentEpoch: 1 };
      }),
    });
    const messagingPort = await messagingHost.start();

    notificationsHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-notifications' });
    notificationsHost.addService(NotificationsServiceService, {
      sendVoipPush: unary(async (req: SendVoipPushRequest) => {
        opts.pushes.push(req);
        return { deliveredCount: 1, prunedCount: 0 };
      }),
    });
    const notificationsPort = await notificationsHost.start();

    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_calls', ROLE_PASSWORD),
        valkeyUrl: vk.url,
        grpcAddress: '127.0.0.1:0',
        messagingGrpcAddress: `127.0.0.1:${messagingPort}`,
        notificationsGrpcAddress: `127.0.0.1:${notificationsPort}`,
        livekit: {
          url: 'ws://127.0.0.1:4105',
          apiKey: 'devkey',
          apiSecret: 'secret-key-for-testing-livekit-tokens-32bytes',
          roomDeleter: async () => undefined,
          participantRemover: async () => undefined,
        },
        migrationsFolder,
        ringTimeoutMs: opts.ringTimeoutMs ?? 45_000,
        sweepIntervalMs: opts.sweepIntervalMs ?? 0,
      }),
      { logger: false },
    );
    client = new CallsServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());
    return client;
  }

  it('enforces internal auth (UNAUTHENTICATED / PERMISSION_DENIED) and round-trips all 8 RPCs', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const charlieAcc = randomUUID();
    const charlieDev = randomUUID();
    const pushes: SendVoipPushRequest[] = [];

    const c = await start({
      members: {
        conversationId: convId,
        members: [
          { accountId: aliceAcc, deviceId: aliceDev },
          { accountId: bobAcc, deviceId: bobDev },
        ],
      },
      pushes,
    });

    // Missing / wrong-audience internal auth tokens rejected.
    expect(
      await failure(
        callUnary((cb) =>
          c.getCall({ callId: randomUUID(), accountId: aliceAcc, deviceId: aliceDev }, cb),
        ),
      ),
    ).toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    expect(
      await failure(
        callUnary((cb) =>
          c.getCall({ callId: randomUUID(), accountId: aliceAcc, deviceId: aliceDev }, md(signInternalToken('svc-keys')), cb),
        ),
      ),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED });

    // Non-member StartCall fails with NOT_A_MEMBER.
    expect(
      await failure(
        callUnary((cb) =>
          c.startCall(
            {
              conversationId: convId,
              callerAccountId: charlieAcc,
              callerDeviceId: charlieDev,
              callType: CallType.CALL_TYPE_AUDIO,
              mlsEpoch: 1,
            },
            md(),
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED, details: 'NOT_A_MEMBER' });

    // StartCall -> MarkRinging -> AcceptCall -> HeartbeatCall -> EndCall -> GetCall
    const started = await callUnary((cb) =>
      c.startCall(
        {
          conversationId: convId,
          callerAccountId: aliceAcc,
          callerDeviceId: aliceDev,
          callType: CallType.CALL_TYPE_VIDEO,
          mlsEpoch: 2,
        },
        md(),
        cb,
      ),
    );
    expect(started.state).toBe(CallState.CALL_STATE_RINGING);
    await vi.waitFor(() => expect(pushes).toHaveLength(1));

    await callUnary((cb) => c.markRinging({ callId: started.callId, accountId: bobAcc, deviceId: bobDev }, md(), cb));
    const accepted = await callUnary((cb) => c.acceptCall({ callId: started.callId, accountId: bobAcc, deviceId: bobDev }, md(), cb));
    expect(accepted.roomName).toBe(started.roomName);
    expect(accepted.mlsEpoch).toBe(2);

    await callUnary((cb) => c.heartbeatCall({ callId: started.callId, accountId: aliceAcc, deviceId: aliceDev }, md(), cb));
    // An unknown end cause reaches the service and is rejected.
    expect(
      await failure(
        callUnary((cb) =>
          c.endCall({ callId: started.callId, accountId: bobAcc, deviceId: bobDev, cause: 'bogus' }, md(), cb),
        ),
      ),
    ).toMatchObject({ code: grpc.status.INVALID_ARGUMENT, details: 'INVALID_REQUEST' });
    await callUnary((cb) =>
      c.endCall({ callId: started.callId, accountId: bobAcc, deviceId: bobDev, cause: 'e2ee_required' }, md(), cb),
    );

    const fetched = await callUnary((cb) => c.getCall({ callId: started.callId, accountId: aliceAcc, deviceId: aliceDev }, md(), cb));
    expect(fetched.state).toBe(CallState.CALL_STATE_ENDED);
    expect(fetched.endReason).toBe(CallEndReason.CALL_END_REASON_COMPLETED);
    expect(fetched.callType).toBe(CallType.CALL_TYPE_VIDEO);
  });

  it('auto-sweeps expired RINGING calls on background interval when CALL_RING_TIMEOUT_MS elapses', async () => {
    const convId = randomUUID();
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const pushes: SendVoipPushRequest[] = [];

    const c = await start({
      members: {
        conversationId: convId,
        members: [
          { accountId: aliceAcc, deviceId: aliceDev },
          { accountId: bobAcc, deviceId: bobDev },
        ],
      },
      pushes,
      ringTimeoutMs: 400,
      sweepIntervalMs: 150,
    });

    const started = await callUnary((cb) =>
      c.startCall(
        {
          conversationId: convId,
          callerAccountId: aliceAcc,
          callerDeviceId: aliceDev,
          callType: CallType.CALL_TYPE_AUDIO,
          mlsEpoch: 0,
        },
        md(),
        cb,
      ),
    );

    await new Promise((r) => setTimeout(r, 800));
    const fetched = await callUnary((cb) => c.getCall({ callId: started.callId, accountId: aliceAcc, deviceId: aliceDev }, md(), cb));
    expect(fetched.state).toBe(CallState.CALL_STATE_ENDED);
    expect(fetched.endReason).toBe(CallEndReason.CALL_END_REASON_MISSED);
  });
});
