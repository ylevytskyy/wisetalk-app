import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createServiceDb,
  createValkey,
  provisionServiceSchema,
  runMigrations,
  type ServiceDb,
  type Valkey,
} from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { CallsError, MAX_GROUP_CALL_PARTICIPANTS } from './calls.errors';
import {
  busyLockKey,
  callSignalChannel,
  CallsService,
  type ConversationMemberInfo,
  type GroupCallAlertPushDispatch,
  type MessagingMembersGateway,
  type VoipPushDispatch,
  type VoipPushGateway,
} from './calls.service';
import { LiveKitService } from './livekit.service';
import { RingTimeoutSweeper } from './ring-timeout-sweeper';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const LK_API_KEY = 'devkey';
const LK_API_SECRET = 'secret-key-for-testing-livekit-tokens-32bytes';
const LK_URL = 'ws://127.0.0.1:4105';

describe('CallsService — Group Calls (Postgres + Valkey Testcontainers)', () => {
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

  function createHarness(
    opts: {
      groups?: Record<string, { members: ConversationMemberInfo[]; currentEpoch?: number }>;
      activeLockTtlMs?: number;
      now?: () => number;
    } = {},
  ) {
    const groups = opts.groups ?? {};
    const voipPushes: VoipPushDispatch[] = [];
    const alertPushes: GroupCallAlertPushDispatch[] = [];
    const deletedRooms: string[] = [];
    const removedParticipants: Array<{ roomName: string; identity: string }> = [];

    const messaging: MessagingMembersGateway = {
      listConversationMembers: async (conversationId, requesterDeviceId) => {
        const g = groups[conversationId];
        if (!g || !g.members.some((m) => m.deviceId === requesterDeviceId)) {
          throw new CallsError('NOT_A_MEMBER');
        }
        return { members: g.members, kind: 'group', currentEpoch: g.currentEpoch ?? 2 };
      },
    };
    const notifications: VoipPushGateway = {
      sendVoipPush: async (dispatch) => {
        voipPushes.push(dispatch);
      },
      sendGroupCallAlertPush: async (dispatch) => {
        alertPushes.push(dispatch);
      },
    };
    const livekit = new LiveKitService({
      url: LK_URL,
      apiKey: LK_API_KEY,
      apiSecret: LK_API_SECRET,
      roomDeleter: async (roomName) => {
        deletedRooms.push(roomName);
      },
      participantRemover: async (roomName, identity) => {
        removedParticipants.push({ roomName, identity });
      },
    });
    const service = new CallsService({
      pool: db.pool,
      valkey,
      messaging,
      notifications,
      livekit,
      activeLockTtlMs: opts.activeLockTtlMs,
      now: opts.now,
    });
    return { service, voipPushes, alertPushes, deletedRooms, removedParticipants };
  }

  it('starts a <= 8 Account group call immediately as ACTIVE, skips VoIP for busy peers, and blocks duplicate active calls', async () => {
    const convId = randomUUID();
    const members = [
      { accountId: 'acc-alice', deviceId: 'dev-alice' },
      { accountId: 'acc-bob', deviceId: 'dev-bob' },
      { accountId: 'acc-charlie', deviceId: 'dev-charlie' },
      { accountId: 'acc-dave', deviceId: 'dev-dave' },
    ];
    // Bob is busy on another call — must NOT block Alice from starting the group call.
    await valkey.set(busyLockKey('acc-bob'), 'other-call-id', 'PX', 60_000);

    const { service, voipPushes, alertPushes } = createHarness({
      groups: { [convId]: { members, currentEpoch: 3 } },
    });

    const started = await service.startCall({
      conversationId: convId,
      callerAccountId: 'acc-alice',
      callerDeviceId: 'dev-alice',
      callType: 'video',
      mlsEpoch: 3,
    });

    expect(started.kind).toBe('group');
    expect(started.state).toBe('ACTIVE');
    expect(started.participants).toHaveLength(1);
    expect(started.participants[0]!.deviceId).toBe('dev-alice');

    // VoIP invite sent only to non-busy Charlie & Dave (not Bob, not Alice); zero alert pushes.
    expect(voipPushes.map((p) => p.deviceId).sort()).toEqual(['dev-charlie', 'dev-dave']);
    expect(alertPushes).toHaveLength(0);

    // Concurrent StartCall on the same group fails with GROUP_CALL_ALREADY_ACTIVE.
    await expect(
      service.startCall({
        conversationId: convId,
        callerAccountId: 'acc-charlie',
        callerDeviceId: 'dev-charlie',
        callType: 'video',
        mlsEpoch: 3,
      }),
    ).rejects.toMatchObject({ code: 'GROUP_CALL_ALREADY_ACTIVE' });

    // 1:1 DM-only RPCs are rejected on group calls.
    await expect(service.declineCall(started.callId, 'acc-charlie', 'dev-charlie')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    await expect(service.endCall(started.callId, 'acc-alice', 'dev-alice')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });

  it('sends zero VoIP pushes and dispatches SendGroupCallAlertPush for > 8 Account groups', async () => {
    const convId = randomUUID();
    const members: ConversationMemberInfo[] = Array.from({ length: 9 }, (_, i) => ({
      accountId: `acc-${i}`,
      deviceId: `dev-${i}`,
    }));
    const { service, voipPushes, alertPushes } = createHarness({
      groups: { [convId]: { members, currentEpoch: 5 } },
    });

    await service.startCall({
      conversationId: convId,
      callerAccountId: 'acc-0',
      callerDeviceId: 'dev-0',
      callType: 'audio',
      mlsEpoch: 5,
    });

    expect(voipPushes).toHaveLength(0);
    expect(alertPushes).toHaveLength(8);
    expect(alertPushes.every((p) => p.conversationId === convId && p.callType === 'audio')).toBe(true);
  });

  it('keeps call alive when starter leaves, ends and deletes LiveKit room when last leaves, and notifies group members', async () => {
    const convId = randomUUID();
    const members = [
      { accountId: 'acc-alice', deviceId: 'dev-alice' },
      { accountId: 'acc-bob', deviceId: 'dev-bob' },
      { accountId: 'acc-charlie', deviceId: 'dev-charlie' },
    ];
    const { service, deletedRooms } = createHarness({
      groups: { [convId]: { members, currentEpoch: 4 } },
    });

    const charlieFrames: Record<string, unknown>[] = [];
    await subValkey.subscribe(callSignalChannel('dev-charlie'));
    subValkey.on('message', (_ch, msg) => {
      charlieFrames.push(JSON.parse(msg) as Record<string, unknown>);
    });

    const started = await service.startCall({
      conversationId: convId,
      callerAccountId: 'acc-alice',
      callerDeviceId: 'dev-alice',
      callType: 'video',
      mlsEpoch: 4,
    });

    const joined = await service.joinCall(started.callId, 'acc-bob', 'dev-bob');
    expect(joined.participants).toHaveLength(2);

    // Active group call lookup works for non-participating member Charlie.
    const active = await service.getActiveGroupCall(convId, 'acc-charlie', 'dev-charlie');
    expect(active?.callId).toBe(started.callId);
    expect(active?.participants).toHaveLength(2);

    // Starter Alice leaves -> call stays ACTIVE for Bob.
    const aliceLeft = await service.leaveCall(started.callId, 'acc-alice', 'dev-alice');
    expect(aliceLeft).toEqual({ callEnded: false, remainingParticipants: 1 });
    expect(deletedRooms).toHaveLength(0);
    expect(await valkey.get(busyLockKey('acc-alice'))).toBeNull();

    // Last participant Bob leaves -> call ENDED + LiveKit room deleted + call.ended sent to Charlie.
    const bobLeft = await service.leaveCall(started.callId, 'acc-bob', 'dev-bob');
    expect(bobLeft).toEqual({ callEnded: true, remainingParticipants: 0 });
    expect(deletedRooms).toEqual([started.roomName]);

    await new Promise((r) => setTimeout(r, 50));
    expect(
      charlieFrames.some((f) => f['type'] === 'call.ended' && f['conversationId'] === convId && f['callId'] === started.callId),
    ).toBe(true);
    await subValkey.unsubscribe(callSignalChannel('dev-charlie'));
  });

  it('evicts removed member via EvictParticipants (+ LiveKit removeParticipant) and blocks rejoin with NOT_A_MEMBER', async () => {
    const convId = randomUUID();
    const groupState = {
      members: [
        { accountId: 'acc-alice', deviceId: 'dev-alice' },
        { accountId: 'acc-charlie', deviceId: 'dev-charlie' },
      ],
      currentEpoch: 4,
    };
    const { service, removedParticipants } = createHarness({
      groups: { [convId]: groupState },
    });

    const started = await service.startCall({
      conversationId: convId,
      callerAccountId: 'acc-alice',
      callerDeviceId: 'dev-alice',
      callType: 'video',
      mlsEpoch: 4,
    });
    await service.joinCall(started.callId, 'acc-charlie', 'dev-charlie');

    // Simulate svc-groups removing Charlie from membership, then calling EvictParticipants.
    groupState.members = [{ accountId: 'acc-alice', deviceId: 'dev-alice' }];
    groupState.currentEpoch = 5;

    const evicted = await service.evictParticipants(convId, ['dev-charlie'], 'removed');
    expect(evicted).toEqual({ evictedCount: 1, callEnded: false });
    expect(removedParticipants).toEqual([{ roomName: started.roomName, identity: 'dev-charlie' }]);
    expect(await valkey.get(busyLockKey('acc-charlie'))).toBeNull();

    await expect(service.joinCall(started.callId, 'acc-charlie', 'dev-charlie')).rejects.toMatchObject({
      code: 'NOT_A_MEMBER',
    });
  });

  it('enforces the 32-participant cap (CALL_FULL) and sweeps abandoned participants after > 120s', async () => {
    const convId = randomUUID();
    const members: ConversationMemberInfo[] = Array.from({ length: MAX_GROUP_CALL_PARTICIPANTS + 1 }, (_, i) => ({
      accountId: `acc-${i}`,
      deviceId: `dev-${i}`,
    }));
    let nowMs = 1_790_000_000_000;
    const { service, deletedRooms } = createHarness({
      groups: { [convId]: { members, currentEpoch: 1 } },
      activeLockTtlMs: 120_000,
      now: () => nowMs,
    });

    const started = await service.startCall({
      conversationId: convId,
      callerAccountId: 'acc-0',
      callerDeviceId: 'dev-0',
      callType: 'audio',
      mlsEpoch: 1,
    });

    for (let i = 1; i < MAX_GROUP_CALL_PARTICIPANTS; i += 1) {
      await service.joinCall(started.callId, `acc-${i}`, `dev-${i}`);
    }

    // 33rd participant is rejected with CALL_FULL.
    await expect(service.joinCall(started.callId, 'acc-32', 'dev-32')).rejects.toMatchObject({
      code: 'CALL_FULL',
    });

    // Advance past 120s with no heartbeats -> sweeper drains all participants and deletes room.
    nowMs += 125_000;
    const sweeper = new RingTimeoutSweeper({ calls: service, intervalMs: 0, now: () => nowMs });
    const swept = await sweeper.sweepOnce();
    expect(swept).toBeGreaterThanOrEqual(1);
    expect(deletedRooms).toEqual([started.roomName]);

    const after = await service.getCall(started.callId, 'acc-0', 'dev-0');
    expect(after.state).toBe('ENDED');
    // Busy locks for drained participants are released by the sweeper.
    expect(await valkey.get(busyLockKey('acc-0'))).toBeNull();
  });

  it('rejects non-participant leaveCall with FORBIDDEN, keeps repeat leave idempotent, and blocks 2nd device of same Account with CALLER_BUSY', async () => {
    const convId = randomUUID();
    const members = [
      { accountId: 'acc-alice', deviceId: 'dev-alice-1' },
      { accountId: 'acc-alice', deviceId: 'dev-alice-2' },
      { accountId: 'acc-bob', deviceId: 'dev-bob' },
    ];
    const { service } = createHarness({
      groups: { [convId]: { members, currentEpoch: 2 } },
    });

    const bobFrames: Record<string, unknown>[] = [];
    await subValkey.subscribe(callSignalChannel('dev-bob'));
    subValkey.on('message', (_ch, msg) => {
      bobFrames.push(JSON.parse(msg) as Record<string, unknown>);
    });

    const started = await service.startCall({
      conversationId: convId,
      callerAccountId: 'acc-alice',
      callerDeviceId: 'dev-alice-1',
      callType: 'audio',
      mlsEpoch: 2,
    });
    await service.joinCall(started.callId, 'acc-bob', 'dev-bob');

    // 2nd device of acc-alice is rejected with CALLER_BUSY and does NOT release acc-alice's busy lock.
    await expect(service.joinCall(started.callId, 'acc-alice', 'dev-alice-2')).rejects.toMatchObject({
      code: 'CALLER_BUSY',
    });
    expect(await valkey.get(busyLockKey('acc-alice'))).toBe(started.callId);

    // Non-participant cannot leaveCall.
    await expect(service.leaveCall(started.callId, 'acc-intruder', 'dev-intruder')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    // First leave broadcasts call.participant_left once; second leave is idempotent and silent.
    const first = await service.leaveCall(started.callId, 'acc-alice', 'dev-alice-1');
    expect(first).toEqual({ callEnded: false, remainingParticipants: 1 });
    const second = await service.leaveCall(started.callId, 'acc-alice', 'dev-alice-1');
    expect(second).toEqual({ callEnded: false, remainingParticipants: 1 });

    await new Promise((r) => setTimeout(r, 50));
    const leftFrames = bobFrames.filter((f) => f['type'] === 'call.participant_left');
    expect(leftFrames).toHaveLength(1);
    await subValkey.unsubscribe(callSignalChannel('dev-bob'));
  });

  it('sweeper removes a single stale participant from LiveKit and releases their busy lock while keeping active peer in call', async () => {
    const convId = randomUUID();
    const members = [
      { accountId: 'acc-alice', deviceId: 'dev-alice' },
      { accountId: 'acc-bob', deviceId: 'dev-bob' },
    ];
    let nowMs = 1_790_000_000_000;
    const { service, removedParticipants, deletedRooms } = createHarness({
      groups: { [convId]: { members, currentEpoch: 2 } },
      activeLockTtlMs: 120_000,
      now: () => nowMs,
    });

    const started = await service.startCall({
      conversationId: convId,
      callerAccountId: 'acc-alice',
      callerDeviceId: 'dev-alice',
      callType: 'audio',
      mlsEpoch: 2,
    });
    await service.joinCall(started.callId, 'acc-bob', 'dev-bob');

    // Alice keeps heartbeating at t+100s; Bob stops heartbeating.
    nowMs += 100_000;
    await service.heartbeatCall(started.callId, 'acc-alice', 'dev-alice');

    // At t+125s, Bob is stale (>120s), Alice is fresh (25s ago).
    nowMs += 25_000;
    const swept = await service.sweepAbandonedGroupParticipants(new Date(nowMs));
    expect(swept).toBe(1);
    expect(deletedRooms).toHaveLength(0);
    expect(removedParticipants).toEqual([{ roomName: started.roomName, identity: 'dev-bob' }]);
    expect(await valkey.get(busyLockKey('acc-bob'))).toBeNull();
    expect(await valkey.get(busyLockKey('acc-alice'))).toBe(started.callId);
  });
});
