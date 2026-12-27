import { randomUUID } from 'node:crypto';
import { TokenVerifier } from 'livekit-server-sdk';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { CallsError } from './calls.errors';
import { CallsService, type ConversationMemberInfo, type MessagingMembersGateway, type VoipPushDispatch, type VoipPushGateway } from './calls.service';
import { LiveKitService } from './livekit.service';
import { RingTimeoutSweeper } from './ring-timeout-sweeper';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const LK_API_KEY = 'devkey';
const LK_API_SECRET = 'secret-key-for-testing-livekit-tokens-32bytes';
const LK_URL = 'ws://127.0.0.1:4105';

describe('CallsService (Postgres + Valkey Testcontainers)', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let db: ServiceDb;
  let valkey: Valkey;
  let subValkey: Valkey;

  beforeAll(async () => {
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_calls', password: ROLE_PASSWORD });
    db = createServiceDb(pg.urlFor('svc_calls', ROLE_PASSWORD));
    await runMigrations(db.pool, { migrationsFolder, schema: SCHEMA });
    valkey = createValkey(vk.url);
    subValkey = createValkey(vk.url);
  });

  afterAll(async () => {
    await Promise.allSettled([subValkey?.quit(), valkey?.quit(), db?.pool.end()]);
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  beforeEach(async () => {
    await db.pool.query(`TRUNCATE calls.calls CASCADE`);
    await valkey.flushall();
  });

  function createHarness(opts: {
    membersByConv?: Record<string, ConversationMemberInfo[]>;
    ringTimeoutMs?: number;
    activeLockTtlMs?: number;
    now?: () => number;
    sendVoipPush?: (dispatch: VoipPushDispatch) => Promise<void>;
  } = {}) {
    const membersByConv = opts.membersByConv ?? {};
    const pushes: VoipPushDispatch[] = [];
    const deletedRooms: string[] = [];

    const messaging: MessagingMembersGateway = {
      listConversationMembers: async (conversationId, requesterDeviceId) => {
        const list = membersByConv[conversationId];
        if (!list || !list.some((m) => m.deviceId === requesterDeviceId)) {
          throw new CallsError('NOT_A_MEMBER');
        }
        return list;
      },
    };
    const notifications: VoipPushGateway = {
      sendVoipPush: async (dispatch) => {
        pushes.push(dispatch);
        await opts.sendVoipPush?.(dispatch);
      },
    };
    const livekit = new LiveKitService({
      url: LK_URL,
      apiKey: LK_API_KEY,
      apiSecret: LK_API_SECRET,
      roomDeleter: async (roomName) => {
        deletedRooms.push(roomName);
      },
    });
    const service = new CallsService({
      pool: db.pool,
      valkey,
      messaging,
      notifications,
      livekit,
      ringTimeoutMs: opts.ringTimeoutMs ?? 45_000,
      activeLockTtlMs: opts.activeLockTtlMs ?? 120_000,
      now: opts.now,
    });
    const sweeper = new RingTimeoutSweeper({
      calls: service,
      intervalMs: 0,
      now: opts.now,
    });
    return { service, sweeper, pushes, deletedRooms };
  }

  async function subscribeChannel(channel: string): Promise<{ frames: Record<string, unknown>[]; stop: () => Promise<void> }> {
    const frames: Record<string, unknown>[] = [];
    const listener = (ch: string, msg: string) => {
      if (ch === channel) {
        frames.push(JSON.parse(msg) as Record<string, unknown>);
      }
    };
    subValkey.on('message', listener);
    await subValkey.subscribe(channel);
    return {
      frames,
      stop: async () => {
        subValkey.off('message', listener);
        await subValkey.unsubscribe(channel);
      },
    };
  }

  it('rejects non-members with NOT_A_MEMBER and completes full Start -> Ringing -> Accept -> Heartbeat -> End lifecycle with minimal LiveKit grants', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const charlieAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev1 = randomUUID();
    const bobDev2 = randomUUID();
    const charlieDev = randomUUID();
    const convId = randomUUID();

    const { service, pushes, deletedRooms } = createHarness({
      membersByConv: {
        [convId]: [
          { accountId: aliceAcc, deviceId: aliceDev },
          { accountId: bobAcc, deviceId: bobDev1 },
          { accountId: bobAcc, deviceId: bobDev2 },
        ],
      },
    });

    // Charlie outside the conversation cannot start a call.
    await expect(
      service.startCall({
        conversationId: convId,
        callerAccountId: charlieAcc,
        callerDeviceId: charlieDev,
        callType: 'video',
        mlsEpoch: 1,
      }),
    ).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });

    const aliceSub = await subscribeChannel(`call:${aliceDev}`);
    const bob1Sub = await subscribeChannel(`call:${bobDev1}`);
    const bob2Sub = await subscribeChannel(`call:${bobDev2}`);

    try {
      const started = await service.startCall({
        conversationId: convId,
        callerAccountId: aliceAcc,
        callerDeviceId: aliceDev,
        callType: 'video',
        mlsEpoch: 3,
      });

      expect(started.state).toBe('RINGING');
      expect(started.roomName).toBe(`wt-call-${started.callId}`);
      expect(started.livekitUrl).toBe(LK_URL);

      // Verify caller JWT minimal grants.
      const verifier = new TokenVerifier(LK_API_KEY, LK_API_SECRET);
      const callerClaims = await verifier.verify(started.livekitToken);
      expect(callerClaims.sub).toBe(aliceDev);
      expect(callerClaims.video).toMatchObject({
        room: started.roomName,
        roomJoin: true,
        roomCreate: false,
        canPublish: true,
        canSubscribe: true,
      });

      // Verify VoIP INVITE pushes to both Bob devices with ring token TTL <= 60s.
      expect(pushes).toHaveLength(2);
      for (const p of pushes) {
        expect(p.kind).toBe('invite');
        expect(p.callId).toBe(started.callId);
        expect(p.mlsEpoch).toBe(3);
        const pushClaims = await verifier.verify(p.livekitToken!);
        const pushStart = pushClaims.iat ?? pushClaims.nbf!;
        expect(pushClaims.exp! - pushStart).toBeGreaterThan(0);
        expect(pushClaims.exp! - pushStart).toBeLessThanOrEqual(60);
        expect(pushClaims.video).toMatchObject({
          room: started.roomName,
          roomJoin: true,
          roomCreate: false,
          canPublish: true,
          canSubscribe: true,
        });
      }

      // Role guards while RINGING.
      await expect(service.markRinging(started.callId, aliceAcc, aliceDev)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.acceptCall(started.callId, aliceAcc, aliceDev)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.declineCall(started.callId, aliceAcc, aliceDev)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.cancelCall(started.callId, bobAcc, bobDev1)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.getCall(started.callId, charlieAcc, charlieDev)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.endCall(started.callId, charlieAcc, charlieDev)).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // MarkRinging by Bob device 1 notifies Alice.
      await service.markRinging(started.callId, bobAcc, bobDev1);

      // Concurrent AcceptCall race between bobDev1 and bobDev2: exactly one wins.
      const [r1, r2] = await Promise.allSettled([
        service.acceptCall(started.callId, bobAcc, bobDev1),
        service.acceptCall(started.callId, bobAcc, bobDev2),
      ]);
      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'INVALID_STATE' });

      const accepted = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<CallsService['acceptCall']>>>).value;
      const acceptedDev = r1.status === 'fulfilled' ? bobDev1 : bobDev2;
      const otherBobDev = acceptedDev === bobDev1 ? bobDev2 : bobDev1;
      // The device that did not answer stops ringing even when only the push woke it.
      await vi.waitFor(() => {
        expect(pushes.filter((p) => p.kind === 'cancel').map((p) => p.deviceId)).toEqual([otherBobDev]);
      });
      const calleeClaims = await verifier.verify(accepted.livekitToken);
      const calleeStart = calleeClaims.iat ?? calleeClaims.nbf!;
      expect(calleeClaims.sub).toBe(acceptedDev);
      expect(calleeClaims.exp! - calleeStart).toBe(3600);
      expect(calleeClaims.video).toMatchObject({
        room: started.roomName,
        roomJoin: true,
        roomCreate: false,
        canPublish: true,
        canSubscribe: true,
      });

      // Other callee device cannot heartbeat or end the active call.
      await expect(service.heartbeatCall(started.callId, bobAcc, otherBobDev)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.endCall(started.callId, bobAcc, otherBobDev)).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // Accepted callee can heartbeat.
      await service.heartbeatCall(started.callId, bobAcc, acceptedDev);
      expect(await valkey.pttl(`call:busy:${aliceAcc}`)).toBeGreaterThan(60_000);
      expect(await valkey.pttl(`call:busy:${bobAcc}`)).toBeGreaterThan(60_000);

      // EndCall by caller transitions ACTIVE -> ENDED, releases locks, and evicts LiveKit room.
      await service.endCall(started.callId, aliceAcc, aliceDev);
      expect(deletedRooms).toEqual([started.roomName]);
      expect(await valkey.get(`call:busy:${aliceAcc}`)).toBeNull();
      expect(await valkey.get(`call:busy:${bobAcc}`)).toBeNull();

      const finalCall = await service.getCall(started.callId, aliceAcc, aliceDev);
      expect(finalCall.state).toBe('ENDED');
      expect(finalCall.endReason).toBe('completed');
      expect(finalCall.answeredAtMs).toBeGreaterThan(0);
      expect(finalCall.endedAtMs).toBeGreaterThanOrEqual(finalCall.answeredAtMs!);

      // Wait briefly for Valkey pub/sub frames to arrive.
      await vi.waitFor(() => {
        expect(bob1Sub.frames.some((f) => f['type'] === 'call.invite')).toBe(true);
        expect(bob2Sub.frames.some((f) => f['type'] === 'call.invite')).toBe(true);
        expect(aliceSub.frames.some((f) => f['type'] === 'call.ringing')).toBe(true);
        expect(aliceSub.frames.some((f) => f['type'] === 'call.accepted')).toBe(true);
        expect(aliceSub.frames.some((f) => f['type'] === 'call.ended' && f['reason'] === 'completed')).toBe(true);
      });
    } finally {
      await Promise.all([aliceSub.stop(), bob1Sub.stop(), bob2Sub.stop()]);
    }
  });

  it('answers the caller while the push service hangs, and sends the cancel only after the invite', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();
    const sent: string[] = [];
    let releaseInvite = (): void => undefined;
    const { service } = createHarness({
      membersByConv: {
        [convId]: [
          { accountId: aliceAcc, deviceId: aliceDev },
          { accountId: bobAcc, deviceId: bobDev },
        ],
      },
      sendVoipPush: async (dispatch) => {
        sent.push(dispatch.kind);
        if (dispatch.kind === 'invite') {
          await new Promise<void>((_resolve, reject) => {
            releaseInvite = () => reject(new Error('push service timed out'));
          });
        }
      },
    });

    const answeredInTime = async <T>(work: Promise<T>): Promise<T> =>
      Promise.race([
        work,
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('the caller waits for the push')), 1_500)),
      ]);

    const started = await answeredInTime(
      service.startCall({
        conversationId: convId,
        callerAccountId: aliceAcc,
        callerDeviceId: aliceDev,
        callType: 'audio',
        mlsEpoch: 1,
      }),
    );
    expect(started.state).toBe('RINGING');

    await answeredInTime(service.cancelCall(started.callId, aliceAcc, aliceDev));
    expect(sent).toEqual(['invite']);

    releaseInvite();
    await vi.waitFor(() => expect(sent).toEqual(['invite', 'cancel']));
  });

  it('enforces per-Account CALLER_BUSY and CALLEE_BUSY locks and auto-clears when active lock TTL expires', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const carolAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const carolDev = randomUUID();
    const convAB = randomUUID();
    const convCB = randomUUID();

    const { service } = createHarness({
      activeLockTtlMs: 250,
      membersByConv: {
        [convAB]: [
          { accountId: aliceAcc, deviceId: aliceDev },
          { accountId: bobAcc, deviceId: bobDev },
        ],
        [convCB]: [
          { accountId: carolAcc, deviceId: carolDev },
          { accountId: bobAcc, deviceId: bobDev },
        ],
      },
    });

    const first = await service.startCall({
      conversationId: convAB,
      callerAccountId: aliceAcc,
      callerDeviceId: aliceDev,
      callType: 'audio',
      mlsEpoch: 0,
    });

    // Alice cannot start another call while busy.
    await expect(
      service.startCall({
        conversationId: convAB,
        callerAccountId: aliceAcc,
        callerDeviceId: aliceDev,
        callType: 'audio',
        mlsEpoch: 0,
      }),
    ).rejects.toMatchObject({ code: 'CALLER_BUSY' });

    // Carol cannot call Bob while Bob is busy, and Carol's own lock is rolled back cleanly.
    await expect(
      service.startCall({
        conversationId: convCB,
        callerAccountId: carolAcc,
        callerDeviceId: carolDev,
        callType: 'audio',
        mlsEpoch: 0,
      }),
    ).rejects.toMatchObject({ code: 'CALLEE_BUSY' });
    expect(await valkey.get(`call:busy:${carolAcc}`)).toBeNull();

    // Accept call (sets short 250ms active lock TTL) and wait for lock to auto-expire without heartbeat.
    await service.acceptCall(first.callId, bobAcc, bobDev);
    await new Promise((r) => setTimeout(r, 350));

    // Lock expired -> Carol can now start a call to Bob cleanly.
    const second = await service.startCall({
      conversationId: convCB,
      callerAccountId: carolAcc,
      callerDeviceId: carolDev,
      callType: 'audio',
      mlsEpoch: 0,
    });
    expect(second.state).toBe('RINGING');
  });

  it('handles CancelCall, DeclineCall, and DB-backed ring-timeout sweeper with room eviction and VoIP CANCEL push', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();
    let nowMs = 1_700_000_000_000;

    const { service, sweeper, pushes, deletedRooms } = createHarness({
      ringTimeoutMs: 1_500,
      now: () => nowMs,
      membersByConv: {
        [convId]: [
          { accountId: aliceAcc, deviceId: aliceDev },
          { accountId: bobAcc, deviceId: bobDev },
        ],
      },
    });

    // 1. CancelCall
    const c1 = await service.startCall({
      conversationId: convId,
      callerAccountId: aliceAcc,
      callerDeviceId: aliceDev,
      callType: 'audio',
      mlsEpoch: 1,
    });
    await service.cancelCall(c1.callId, aliceAcc, aliceDev);
    expect(deletedRooms).toContain(c1.roomName);
    expect(pushes.some((p) => p.callId === c1.callId && p.kind === 'cancel')).toBe(true);
    expect((await service.getCall(c1.callId, bobAcc, bobDev)).endReason).toBe('cancelled');

    // 2. DeclineCall
    const c2 = await service.startCall({
      conversationId: convId,
      callerAccountId: aliceAcc,
      callerDeviceId: aliceDev,
      callType: 'audio',
      mlsEpoch: 1,
    });
    await service.declineCall(c2.callId, bobAcc, bobDev);
    expect(deletedRooms).toContain(c2.roomName);
    expect((await service.getCall(c2.callId, aliceAcc, aliceDev)).endReason).toBe('declined');

    // 3. Ring-timeout sweeper after 1500ms
    const c3 = await service.startCall({
      conversationId: convId,
      callerAccountId: aliceAcc,
      callerDeviceId: aliceDev,
      callType: 'video',
      mlsEpoch: 2,
    });
    expect(await sweeper.sweepOnce(new Date(nowMs + 1_000))).toBe(0);
    nowMs += 1_600;
    expect(await sweeper.sweepOnce(new Date(nowMs))).toBe(1);
    expect(deletedRooms).toContain(c3.roomName);
    expect(pushes.some((p) => p.callId === c3.callId && p.kind === 'cancel')).toBe(true);
    const missed = await service.getCall(c3.callId, aliceAcc, aliceDev);
    expect(missed.state).toBe('ENDED');
    expect(missed.endReason).toBe('missed');
    expect(await valkey.get(`call:busy:${aliceAcc}`)).toBeNull();
    expect(await valkey.get(`call:busy:${bobAcc}`)).toBeNull();
  });

  it('forwards an e2ee_required end cause to the other party and rejects an unknown cause', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();
    const { service } = createHarness({
      membersByConv: {
        [convId]: [
          { accountId: aliceAcc, deviceId: aliceDev },
          { accountId: bobAcc, deviceId: bobDev },
        ],
      },
    });
    const aliceSub = await subscribeChannel(`call:${aliceDev}`);
    try {
      const started = await service.startCall({
        conversationId: convId,
        callerAccountId: aliceAcc,
        callerDeviceId: aliceDev,
        callType: 'audio',
        mlsEpoch: 1,
      });
      await service.acceptCall(started.callId, bobAcc, bobDev);

      await expect(service.endCall(started.callId, bobAcc, bobDev, 'bogus')).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
      await service.endCall(started.callId, bobAcc, bobDev, 'e2ee_required');

      await vi.waitFor(() => {
        expect(aliceSub.frames.find((f) => f['type'] === 'call.ended')).toMatchObject({
          callId: started.callId,
          reason: 'completed',
          cause: 'e2ee_required',
        });
      });
    } finally {
      await aliceSub.stop();
    }
  });
});
