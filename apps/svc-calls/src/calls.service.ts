import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Valkey } from '@wisetalk/server-kernel';
import {
  ACTIVE_TOKEN_TTL_SECONDS,
  assertNonEmptyId,
  CallsError,
  DEFAULT_ACTIVE_LOCK_TTL_MS,
  DEFAULT_CALL_RING_TIMEOUT_MS,
  GROUP_VOIP_RING_MAX_ACCOUNTS,
  MAX_GROUP_CALL_PARTICIPANTS,
  MAX_VOIP_TOKEN_TTL_SECONDS,
  RING_LOCK_GRACE_MS,
  parseCallEndCause,
  type CallEndCauseString,
  type CallEndReasonString,
  type CallKindString,
  type CallStateString,
  type CallTypeString,
} from './calls.errors';
import type { LiveKitGateway } from './livekit.service';

export interface ConversationMemberInfo {
  deviceId: string;
  accountId: string;
}

export interface ConversationMembersResult {
  members: ConversationMemberInfo[];
  kind: CallKindString;
  currentEpoch: number;
}

export interface MessagingMembersGateway {
  listConversationMembers(
    conversationId: string,
    requesterDeviceId: string,
  ): Promise<ConversationMembersResult | ConversationMemberInfo[]>;
}

export interface VoipPushDispatch {
  deviceId: string;
  kind: 'invite' | 'cancel';
  callId: string;
  conversationId: string;
  callType: CallTypeString;
  roomName?: string;
  livekitUrl?: string;
  livekitToken?: string;
  mlsEpoch?: number;
  expiresAtMs: number;
}

export interface GroupCallAlertPushDispatch {
  deviceId: string;
  callId: string;
  conversationId: string;
  callType: CallTypeString;
  startedAtMs: number;
}

export interface VoipPushGateway {
  sendVoipPush(dispatch: VoipPushDispatch): Promise<void>;
  sendGroupCallAlertPush?(dispatch: GroupCallAlertPushDispatch): Promise<void>;
}

export interface CallsServiceDeps {
  pool: Pool;
  valkey: Valkey;
  messaging: MessagingMembersGateway;
  notifications: VoipPushGateway;
  livekit: LiveKitGateway;
  ringTimeoutMs?: number;
  activeLockTtlMs?: number;
  now?: () => number;
}

export interface CallParticipantInfo {
  accountId: string;
  deviceId: string;
  joinedAtMs: number;
}

export interface StartCallInput {
  conversationId: string;
  callerAccountId: string;
  callerDeviceId: string;
  callType: CallTypeString;
  mlsEpoch: number;
}

export interface StartCallResult {
  callId: string;
  roomName: string;
  livekitUrl: string;
  livekitToken: string;
  expiresAtMs: number;
  state: CallStateString;
  kind: CallKindString;
  participants: CallParticipantInfo[];
}

export interface AcceptCallResult {
  callId: string;
  roomName: string;
  livekitUrl: string;
  livekitToken: string;
  mlsEpoch: number;
}

export interface JoinCallResult {
  callId: string;
  conversationId: string;
  callType: CallTypeString;
  roomName: string;
  livekitUrl: string;
  livekitToken: string;
  mlsEpoch: number;
  participants: CallParticipantInfo[];
}

export interface LeaveCallResult {
  callEnded: boolean;
  remainingParticipants: number;
}

export interface ActiveGroupCallInfo {
  callId: string;
  conversationId: string;
  callType: CallTypeString;
  mlsEpoch: number;
  startedAtMs: number;
  participants: CallParticipantInfo[];
}

export interface EvictParticipantsResult {
  evictedCount: number;
  callEnded: boolean;
}

export interface CallSnapshot {
  callId: string;
  conversationId: string;
  callType: CallTypeString;
  state: CallStateString;
  endReason?: CallEndReasonString;
  mlsEpoch: number;
  startedAtMs: number;
  answeredAtMs?: number;
  endedAtMs?: number;
  kind: CallKindString;
  participants: CallParticipantInfo[];
}

interface CallRow {
  call_id: string;
  conversation_id: string;
  kind: CallKindString;
  caller_account_id: string;
  caller_device_id: string;
  callee_account_id: string | null;
  callee_device_ids: string[];
  accepted_device_id: string | null;
  call_type: CallTypeString;
  mls_epoch: number;
  room_name: string;
  state: CallStateString;
  end_reason: CallEndReasonString | null;
  started_at: Date;
  answered_at: Date | null;
  ended_at: Date | null;
  expires_at: Date;
}

interface CallParticipantRow {
  call_id: string;
  account_id: string;
  device_id: string;
  joined_at: Date;
  last_heartbeat_at: Date;
  left_at: Date | null;
  leave_reason: string | null;
}

const RELEASE_LOCK_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end
`;

const RENEW_LOCK_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
else
  return 0
end
`;

export const busyLockKey = (accountId: string): string => `call:busy:${accountId}`;
export const callSignalChannel = (deviceId: string): string => `call:${deviceId}`;

function normalizeMembersResult(res: ConversationMembersResult | ConversationMemberInfo[]): ConversationMembersResult {
  if (Array.isArray(res)) {
    return { members: res, kind: 'dm', currentEpoch: 0 };
  }
  return res;
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

function toParticipantInfo(row: Pick<CallParticipantRow, 'account_id' | 'device_id' | 'joined_at'>): CallParticipantInfo {
  return {
    accountId: row.account_id,
    deviceId: row.device_id,
    joinedAtMs: row.joined_at.getTime(),
  };
}

/**
 * Server authority for 1:1 and Group E2EE call state, per-Account busy locks in Valkey,
 * minimal-grant LiveKit room tokens, realtime WS fan-out, and zero-plaintext VoIP/alert push.
 */
export class CallsService {
  private readonly pool: Pool;
  private readonly valkey: Valkey;
  private readonly messaging: MessagingMembersGateway;
  private readonly notifications: VoipPushGateway;
  private readonly livekit: LiveKitGateway;
  private readonly ringTimeoutMs: number;
  private readonly activeLockTtlMs: number;
  private readonly now: () => number;
  /** Pushes still being sent, one chain per call and device. */
  private readonly pushes = new Map<string, Promise<void>>();

  constructor(deps: CallsServiceDeps) {
    this.pool = deps.pool;
    this.valkey = deps.valkey;
    this.messaging = deps.messaging;
    this.notifications = deps.notifications;
    this.livekit = deps.livekit;
    this.ringTimeoutMs = deps.ringTimeoutMs ?? DEFAULT_CALL_RING_TIMEOUT_MS;
    this.activeLockTtlMs = deps.activeLockTtlMs ?? DEFAULT_ACTIVE_LOCK_TTL_MS;
    this.now = deps.now ?? Date.now;
  }

  private ringTokenTtlSeconds(): number {
    return Math.min(MAX_VOIP_TOKEN_TTL_SECONDS, Math.max(1, Math.ceil(this.ringTimeoutMs / 1000)));
  }

  private async releaseBusyLock(callId: string, accountId: string): Promise<void> {
    await this.valkey.eval(RELEASE_LOCK_LUA, 1, busyLockKey(accountId), callId);
  }

  private async releaseBusyLocks(callId: string, callerAccountId: string, calleeAccountId: string | null): Promise<void> {
    const ops: Promise<unknown>[] = [this.releaseBusyLock(callId, callerAccountId)];
    if (calleeAccountId !== null) {
      ops.push(this.releaseBusyLock(callId, calleeAccountId));
    }
    await Promise.allSettled(ops);
  }

  private async setActiveBusyLocks(callId: string, callerAccountId: string, calleeAccountId: string): Promise<void> {
    await Promise.all([
      this.valkey.set(busyLockKey(callerAccountId), callId, 'PX', this.activeLockTtlMs),
      this.valkey.set(busyLockKey(calleeAccountId), callId, 'PX', this.activeLockTtlMs),
    ]);
  }

  private async renewActiveBusyLocks(callId: string, callerAccountId: string, calleeAccountId: string): Promise<void> {
    const ttl = String(this.activeLockTtlMs);
    await Promise.all([
      this.valkey.eval(RENEW_LOCK_LUA, 1, busyLockKey(callerAccountId), callId, ttl),
      this.valkey.eval(RENEW_LOCK_LUA, 1, busyLockKey(calleeAccountId), callId, ttl),
    ]);
  }

  private async renewSingleBusyLock(callId: string, accountId: string): Promise<void> {
    await this.valkey.eval(RENEW_LOCK_LUA, 1, busyLockKey(accountId), callId, String(this.activeLockTtlMs));
  }

  private async publishSignal(deviceId: string, frame: Record<string, unknown>): Promise<void> {
    await this.valkey.publish(callSignalChannel(deviceId), JSON.stringify(frame));
  }

  /**
   * Sends a push without making anyone wait for it: Apple or Google may answer after the caller's
   * request has timed out. A failed push never affects the call. Pushes about one call reach a
   * device in the order they were sent, so a cancel can not overtake the invite.
   */
  private dispatchPush(deviceId: string, callId: string, send: () => Promise<void>): void {
    const key = `${callId}:${deviceId}`;
    const attempt = async (): Promise<void> => {
      try {
        await send();
      } catch {
        // The call goes on over the open connection.
      }
    };
    const previous = this.pushes.get(key);
    const current = (previous === undefined ? attempt() : previous.then(attempt)).then(() => {
      if (this.pushes.get(key) === current) this.pushes.delete(key);
    });
    this.pushes.set(key, current);
  }

  private async loadCall(callId: string): Promise<CallRow> {
    assertNonEmptyId(callId);
    const { rows } = await this.pool.query<CallRow>(`SELECT * FROM calls.calls WHERE call_id = $1`, [callId]);
    const row = rows[0];
    if (row === undefined) throw new CallsError('CALL_NOT_FOUND');
    return row;
  }

  private async listActiveParticipants(callId: string, client?: PoolClient): Promise<CallParticipantInfo[]> {
    const db = client ?? this.pool;
    const { rows } = await db.query<Pick<CallParticipantRow, 'account_id' | 'device_id' | 'joined_at'>>(
      `SELECT account_id, device_id, joined_at
       FROM calls.call_participants
       WHERE call_id = $1 AND left_at IS NULL
       ORDER BY joined_at ASC, device_id ASC`,
      [callId],
    );
    return rows.map(toParticipantInfo);
  }

  async startCall(input: StartCallInput): Promise<StartCallResult> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.callerAccountId);
    assertNonEmptyId(input.callerDeviceId);
    if (input.callType !== 'audio' && input.callType !== 'video') {
      throw new CallsError('INVALID_REQUEST');
    }
    if (!Number.isSafeInteger(input.mlsEpoch) || input.mlsEpoch < 0) {
      throw new CallsError('INVALID_REQUEST');
    }

    const conv = normalizeMembersResult(
      await this.messaging.listConversationMembers(input.conversationId, input.callerDeviceId),
    );
    if (conv.kind === 'group') {
      return this.startGroupCall(input, conv);
    }

    const calleeMembers = conv.members.filter((m) => m.accountId !== input.callerAccountId);
    const calleeAccountIds = [...new Set(calleeMembers.map((m) => m.accountId))];
    if (calleeAccountIds.length !== 1) {
      throw new CallsError('INVALID_REQUEST');
    }
    const calleeAccountId = calleeAccountIds[0]!;
    const calleeDeviceIds = [...new Set(calleeMembers.map((m) => m.deviceId))];
    if (calleeDeviceIds.length === 0) {
      throw new CallsError('INVALID_REQUEST');
    }

    const callId = randomUUID();
    const roomName = `wt-call-${callId}`;
    const ringLockTtlMs = this.ringTimeoutMs + RING_LOCK_GRACE_MS;

    const callerLock = await this.valkey.set(busyLockKey(input.callerAccountId), callId, 'PX', ringLockTtlMs, 'NX');
    if (callerLock !== 'OK') {
      throw new CallsError('CALLER_BUSY');
    }

    const calleeLock = await this.valkey.set(busyLockKey(calleeAccountId), callId, 'PX', ringLockTtlMs, 'NX');
    if (calleeLock !== 'OK') {
      await this.releaseBusyLock(callId, input.callerAccountId);
      throw new CallsError('CALLEE_BUSY');
    }

    const startedAtMs = this.now();
    const expiresAtMs = startedAtMs + this.ringTimeoutMs;

    try {
      await this.pool.query(
        `INSERT INTO calls.calls (
           call_id, conversation_id, kind, caller_account_id, caller_device_id,
           callee_account_id, callee_device_ids, call_type, mls_epoch,
           room_name, state, started_at, expires_at
         ) VALUES ($1, $2, 'dm', $3, $4, $5, $6::text[], $7, $8, $9, 'RINGING', $10, $11)`,
        [
          callId,
          input.conversationId,
          input.callerAccountId,
          input.callerDeviceId,
          calleeAccountId,
          calleeDeviceIds,
          input.callType,
          input.mlsEpoch,
          roomName,
          new Date(startedAtMs),
          new Date(expiresAtMs),
        ],
      );
    } catch (err) {
      await this.releaseBusyLocks(callId, input.callerAccountId, calleeAccountId);
      throw err;
    }

    const callerToken = await this.livekit.mintToken({
      roomName,
      identity: input.callerDeviceId,
      ttlSeconds: ACTIVE_TOKEN_TTL_SECONDS,
    });

    const ringTtlSec = this.ringTokenTtlSeconds();
    await Promise.allSettled(
      calleeDeviceIds.map(async (calleeDeviceId) => {
        const ringToken = await this.livekit.mintToken({
          roomName,
          identity: calleeDeviceId,
          ttlSeconds: ringTtlSec,
        });
        const signalled = this.publishSignal(calleeDeviceId, {
          type: 'call.invite',
          callId,
          conversationId: input.conversationId,
          callerDeviceId: input.callerDeviceId,
          callerAccountId: input.callerAccountId,
          callType: input.callType,
          callKind: 'dm',
          roomName,
          livekitUrl: this.livekit.livekitUrl,
          livekitToken: ringToken,
          mlsEpoch: input.mlsEpoch,
          expiresAtMs,
        });
        this.dispatchPush(calleeDeviceId, callId, () =>
          this.notifications.sendVoipPush({
            deviceId: calleeDeviceId,
            kind: 'invite',
            callId,
            conversationId: input.conversationId,
            callType: input.callType,
            roomName,
            livekitUrl: this.livekit.livekitUrl,
            livekitToken: ringToken,
            mlsEpoch: input.mlsEpoch,
            expiresAtMs,
          }),
        );
        await signalled;
      }),
    );

    return {
      callId,
      roomName,
      livekitUrl: this.livekit.livekitUrl,
      livekitToken: callerToken,
      expiresAtMs,
      state: 'RINGING',
      kind: 'dm',
      participants: [],
    };
  }

  private async startGroupCall(input: StartCallInput, conv: ConversationMembersResult): Promise<StartCallResult> {
    const callId = randomUUID();
    const roomName = `wt-call-${callId}`;
    const startedAtMs = this.now();
    const startedAt = new Date(startedAtMs);
    const expiresAtMs = startedAtMs + this.ringTimeoutMs;
    const effectiveEpoch = conv.currentEpoch > 0 ? conv.currentEpoch : input.mlsEpoch;

    const callerLock = await this.valkey.set(busyLockKey(input.callerAccountId), callId, 'PX', this.activeLockTtlMs, 'NX');
    if (callerLock !== 'OK') {
      throw new CallsError('CALLER_BUSY');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO calls.calls (
           call_id, conversation_id, kind, caller_account_id, caller_device_id,
           callee_account_id, callee_device_ids, call_type, mls_epoch,
           room_name, state, started_at, answered_at, expires_at
         ) VALUES ($1, $2, 'group', $3, $4, NULL, '{}'::text[], $5, $6, $7, 'ACTIVE', $8, $8, $9)`,
        [
          callId,
          input.conversationId,
          input.callerAccountId,
          input.callerDeviceId,
          input.callType,
          effectiveEpoch,
          roomName,
          startedAt,
          new Date(expiresAtMs),
        ],
      );
      await client.query(
        `INSERT INTO calls.call_participants (call_id, account_id, device_id, joined_at, last_heartbeat_at)
         VALUES ($1, $2, $3, $4, $4)`,
        [callId, input.callerAccountId, input.callerDeviceId, startedAt],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      await this.releaseBusyLock(callId, input.callerAccountId);
      if (isPgUniqueViolation(err)) {
        throw new CallsError('GROUP_CALL_ALREADY_ACTIVE');
      }
      throw err;
    } finally {
      client.release();
    }

    const callerToken = await this.livekit.mintToken({
      roomName,
      identity: input.callerDeviceId,
      ttlSeconds: ACTIVE_TOKEN_TTL_SECONDS,
    });

    const uniqueAccountIds = new Set(conv.members.map((m) => m.accountId));
    const peerMembers = conv.members.filter((m) => m.deviceId !== input.callerDeviceId);
    const shouldVoipRing = uniqueAccountIds.size <= GROUP_VOIP_RING_MAX_ACCOUNTS;

    const startedFrame = {
      type: 'call.started',
      callId,
      conversationId: input.conversationId,
      callType: input.callType,
      startedAtMs,
      participantCount: 1,
    };

    if (peerMembers.length > 0) {
      if (shouldVoipRing) {
        const peerAccountIds = [...new Set(peerMembers.map((m) => m.accountId))];
        const lockValues =
          peerAccountIds.length > 0 ? await this.valkey.mget(...peerAccountIds.map((acc) => busyLockKey(acc))) : [];
        const busyAccounts = new Set<string>();
        peerAccountIds.forEach((acc, i) => {
          if (lockValues[i] !== null && lockValues[i] !== undefined) {
            busyAccounts.add(acc);
          }
        });

        const ringTtlSec = this.ringTokenTtlSeconds();
        await Promise.allSettled(
          peerMembers.map(async (peer) => {
            const tasks: Promise<unknown>[] = [this.publishSignal(peer.deviceId, startedFrame)];
            if (!busyAccounts.has(peer.accountId)) {
              const ringToken = await this.livekit.mintToken({
                roomName,
                identity: peer.deviceId,
                ttlSeconds: ringTtlSec,
              });
              tasks.push(
                this.publishSignal(peer.deviceId, {
                  type: 'call.invite',
                  callId,
                  conversationId: input.conversationId,
                  callerDeviceId: input.callerDeviceId,
                  callerAccountId: input.callerAccountId,
                  callType: input.callType,
                  callKind: 'group',
                  roomName,
                  livekitUrl: this.livekit.livekitUrl,
                  livekitToken: ringToken,
                  mlsEpoch: effectiveEpoch,
                  expiresAtMs,
                }),
              );
              this.dispatchPush(peer.deviceId, callId, () =>
                this.notifications.sendVoipPush({
                  deviceId: peer.deviceId,
                  kind: 'invite',
                  callId,
                  conversationId: input.conversationId,
                  callType: input.callType,
                  roomName,
                  livekitUrl: this.livekit.livekitUrl,
                  livekitToken: ringToken,
                  mlsEpoch: effectiveEpoch,
                  expiresAtMs,
                }),
              );
            }
            await Promise.allSettled(tasks);
          }),
        );
      } else {
        await Promise.allSettled(
          peerMembers.map(async (peer) => {
            this.dispatchPush(peer.deviceId, callId, async () => {
              await this.notifications.sendGroupCallAlertPush?.({
                deviceId: peer.deviceId,
                callId,
                conversationId: input.conversationId,
                callType: input.callType,
                startedAtMs,
              });
            });
            await this.publishSignal(peer.deviceId, startedFrame);
          }),
        );
      }
    }

    return {
      callId,
      roomName,
      livekitUrl: this.livekit.livekitUrl,
      livekitToken: callerToken,
      expiresAtMs,
      state: 'ACTIVE',
      kind: 'group',
      participants: [{ accountId: input.callerAccountId, deviceId: input.callerDeviceId, joinedAtMs: startedAtMs }],
    };
  }

  async joinCall(callId: string, accountId: string, deviceId: string): Promise<JoinCallResult> {
    assertNonEmptyId(callId);
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);

    const call = await this.loadCall(callId);
    if (call.kind !== 'group' || call.state !== 'ACTIVE') {
      throw new CallsError('INVALID_STATE');
    }

    const conv = normalizeMembersResult(await this.messaging.listConversationMembers(call.conversation_id, deviceId));
    const currentLock = await this.valkey.get(busyLockKey(accountId));
    let acquiredNewLock = false;
    if (currentLock !== callId) {
      const lockRes = await this.valkey.set(busyLockKey(accountId), callId, 'PX', this.activeLockTtlMs, 'NX');
      if (lockRes !== 'OK') {
        throw new CallsError('CALLER_BUSY');
      }
      acquiredNewLock = true;
    } else {
      await this.renewSingleBusyLock(callId, accountId);
    }

    const joinedAtMs = this.now();
    const joinedAt = new Date(joinedAtMs);
    let participants: CallParticipantInfo[] = [];

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockedCall = await client.query<CallRow>(
        `SELECT * FROM calls.calls WHERE call_id = $1 FOR UPDATE`,
        [callId],
      );
      const row = lockedCall.rows[0];
      if (row === undefined || row.kind !== 'group' || row.state !== 'ACTIVE') {
        throw new CallsError('INVALID_STATE');
      }

      const active = await this.listActiveParticipants(callId, client);
      if (active.some((p) => p.accountId === accountId && p.deviceId !== deviceId)) {
        throw new CallsError('CALLER_BUSY');
      }
      const alreadyActive = active.some((p) => p.deviceId === deviceId);
      if (!alreadyActive && active.length >= MAX_GROUP_CALL_PARTICIPANTS) {
        throw new CallsError('CALL_FULL');
      }

      await client.query(
        `INSERT INTO calls.call_participants (call_id, account_id, device_id, joined_at, last_heartbeat_at, left_at, leave_reason)
         VALUES ($1, $2, $3, $4, $4, NULL, NULL)
         ON CONFLICT (call_id, device_id)
         DO UPDATE SET
           account_id = EXCLUDED.account_id,
           joined_at = EXCLUDED.joined_at,
           last_heartbeat_at = EXCLUDED.last_heartbeat_at,
           left_at = NULL,
           leave_reason = NULL`,
        [callId, accountId, deviceId, joinedAt],
      );

      participants = await this.listActiveParticipants(callId, client);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      if (acquiredNewLock) {
        await this.releaseBusyLock(callId, accountId);
      }
      throw err;
    } finally {
      client.release();
    }

    const token = await this.livekit.mintToken({
      roomName: call.room_name,
      identity: deviceId,
      ttlSeconds: ACTIVE_TOKEN_TTL_SECONDS,
    });

    const joinedFrame = {
      type: 'call.participant_joined',
      callId: call.call_id,
      conversationId: call.conversation_id,
      accountId,
      deviceId,
      joinedAtMs,
      participantCount: participants.length,
    };
    const targets = new Set<string>(conv.members.map((m) => m.deviceId));
    targets.delete(deviceId);
    await Promise.allSettled([...targets].map((targetDev) => this.publishSignal(targetDev, joinedFrame)));

    return {
      callId: call.call_id,
      conversationId: call.conversation_id,
      callType: call.call_type,
      roomName: call.room_name,
      livekitUrl: this.livekit.livekitUrl,
      livekitToken: token,
      mlsEpoch: conv.currentEpoch > 0 ? conv.currentEpoch : call.mls_epoch,
      participants,
    };
  }

  async leaveCall(callId: string, accountId: string, deviceId: string): Promise<LeaveCallResult> {
    assertNonEmptyId(callId);
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);

    const call = await this.loadCall(callId);
    if (call.kind !== 'group') {
      throw new CallsError('INVALID_STATE');
    }

    const leftAt = new Date(this.now());
    let callEnded = false;
    let wasActive = false;
    let rowStateEnded = false;
    let remaining: CallParticipantInfo[] = [];
    let allHistoricalDevices: string[] = [];

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query<CallRow>(`SELECT * FROM calls.calls WHERE call_id = $1 FOR UPDATE`, [callId]);
      const row = locked.rows[0];
      if (row === undefined) throw new CallsError('CALL_NOT_FOUND');
      rowStateEnded = row.state === 'ENDED';

      const upd = await client.query(
        `UPDATE calls.call_participants
         SET left_at = $3, leave_reason = 'left'
         WHERE call_id = $1 AND device_id = $2 AND account_id = $4 AND left_at IS NULL`,
        [callId, deviceId, leftAt, accountId],
      );
      wasActive = (upd.rowCount ?? 0) > 0;

      if (!wasActive) {
        const prior = await client.query<{ device_id: string }>(
          `SELECT device_id FROM calls.call_participants
           WHERE call_id = $1 AND device_id = $2 AND account_id = $3
           LIMIT 1`,
          [callId, deviceId, accountId],
        );
        if (prior.rows.length === 0) {
          throw new CallsError('FORBIDDEN');
        }
        remaining = await this.listActiveParticipants(callId, client);
        await client.query('COMMIT');
      } else {
        remaining = await this.listActiveParticipants(callId, client);
        if (remaining.length === 0 && row.state === 'ACTIVE') {
          await client.query(
            `UPDATE calls.calls
             SET state = 'ENDED', end_reason = 'completed', ended_at = $2
             WHERE call_id = $1 AND state = 'ACTIVE'`,
            [callId, leftAt],
          );
          callEnded = true;
        }

        const hist = await client.query<{ device_id: string }>(
          `SELECT device_id FROM calls.call_participants WHERE call_id = $1`,
          [callId],
        );
        allHistoricalDevices = hist.rows.map((r) => r.device_id);
        await client.query('COMMIT');
      }
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (!wasActive) {
      return { callEnded: rowStateEnded, remainingParticipants: remaining.length };
    }

    await this.releaseBusyLock(callId, accountId);

    let fanoutDevices = new Set<string>([...remaining.map((p) => p.deviceId), ...allHistoricalDevices]);
    try {
      const conv = normalizeMembersResult(await this.messaging.listConversationMembers(call.conversation_id, deviceId));
      for (const m of conv.members) fanoutDevices.add(m.deviceId);
    } catch {
      // Best-effort member lookup (caller may already have been removed from the group).
    }

    if (callEnded) {
      await this.livekit.deleteRoom(call.room_name);
      const endedFrame = {
        type: 'call.ended',
        callId: call.call_id,
        conversationId: call.conversation_id,
        reason: 'completed',
      };
      await Promise.allSettled([...fanoutDevices].map((d) => this.publishSignal(d, endedFrame)));
    } else {
      const leftFrame = {
        type: 'call.participant_left',
        callId: call.call_id,
        conversationId: call.conversation_id,
        accountId,
        deviceId,
        reason: 'left',
        participantCount: remaining.length,
      };
      fanoutDevices.delete(deviceId);
      await Promise.allSettled([...fanoutDevices].map((d) => this.publishSignal(d, leftFrame)));
    }

    return { callEnded, remainingParticipants: remaining.length };
  }

  async getActiveGroupCall(
    conversationId: string,
    accountId: string,
    deviceId: string,
  ): Promise<ActiveGroupCallInfo | undefined> {
    assertNonEmptyId(conversationId);
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);

    const conv = normalizeMembersResult(await this.messaging.listConversationMembers(conversationId, deviceId));
    const { rows } = await this.pool.query<CallRow>(
      `SELECT *
       FROM calls.calls
       WHERE conversation_id = $1 AND kind = 'group' AND state = 'ACTIVE'
       LIMIT 1`,
      [conversationId],
    );
    const call = rows[0];
    if (call === undefined) return undefined;

    const participants = await this.listActiveParticipants(call.call_id);
    return {
      callId: call.call_id,
      conversationId: call.conversation_id,
      callType: call.call_type,
      mlsEpoch: conv.currentEpoch > 0 ? conv.currentEpoch : call.mls_epoch,
      startedAtMs: call.started_at.getTime(),
      participants,
    };
  }

  async evictParticipants(
    conversationId: string,
    deviceIds: string[],
    reason = 'evicted',
  ): Promise<EvictParticipantsResult> {
    assertNonEmptyId(conversationId);
    const uniqueDevices = [...new Set(deviceIds.filter((d) => typeof d === 'string' && d.length > 0))];
    if (uniqueDevices.length === 0) {
      return { evictedCount: 0, callEnded: false };
    }

    const nowDate = new Date(this.now());
    let callRow: CallRow | undefined;
    let evicted: Array<{ account_id: string; device_id: string }> = [];
    let remaining: CallParticipantInfo[] = [];
    let callEnded = false;
    let allHistoricalDevices: string[] = [];

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query<CallRow>(
        `SELECT *
         FROM calls.calls
         WHERE conversation_id = $1 AND kind = 'group' AND state = 'ACTIVE'
         FOR UPDATE`,
        [conversationId],
      );
      callRow = found.rows[0];
      if (callRow === undefined) {
        await client.query('COMMIT');
        return { evictedCount: 0, callEnded: false };
      }

      const upd = await client.query<{ account_id: string; device_id: string }>(
        `UPDATE calls.call_participants
         SET left_at = $3, leave_reason = $4
         WHERE call_id = $1 AND device_id = ANY($2::text[]) AND left_at IS NULL
         RETURNING account_id, device_id`,
        [callRow.call_id, uniqueDevices, nowDate, reason || 'evicted'],
      );
      evicted = upd.rows;

      remaining = await this.listActiveParticipants(callRow.call_id, client);
      if (remaining.length === 0 && evicted.length > 0) {
        await client.query(
          `UPDATE calls.calls
           SET state = 'ENDED', end_reason = 'completed', ended_at = $2
           WHERE call_id = $1 AND state = 'ACTIVE'`,
          [callRow.call_id, nowDate],
        );
        callEnded = true;
      }

      const hist = await client.query<{ device_id: string }>(
        `SELECT device_id FROM calls.call_participants WHERE call_id = $1`,
        [callRow.call_id],
      );
      allHistoricalDevices = hist.rows.map((r) => r.device_id);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (callRow === undefined || evicted.length === 0) {
      return { evictedCount: 0, callEnded: false };
    }

    const activeCall = callRow;
    const evictedAccounts = [...new Set(evicted.map((e) => e.account_id))];
    await Promise.allSettled([
      ...evictedAccounts.map((acc) => this.releaseBusyLock(activeCall.call_id, acc)),
      ...evicted.map((e) => this.livekit.removeParticipant(activeCall.room_name, e.device_id)),
    ]);

    const notifyTargets = new Set<string>([
      ...remaining.map((p) => p.deviceId),
      ...evicted.map((e) => e.device_id),
      ...allHistoricalDevices,
    ]);
    const evictedDeviceSet = new Set(evicted.map((e) => e.device_id));
    const memberLookupRequester =
      remaining[0]?.deviceId ?? allHistoricalDevices.find((d) => !evictedDeviceSet.has(d));
    if (memberLookupRequester !== undefined) {
      try {
        const conv = normalizeMembersResult(
          await this.messaging.listConversationMembers(activeCall.conversation_id, memberLookupRequester),
        );
        for (const m of conv.members) notifyTargets.add(m.deviceId);
      } catch {
        // Best-effort member fan-out.
      }
    }

    if (callEnded) {
      await this.livekit.deleteRoom(activeCall.room_name);
      const endedFrame = {
        type: 'call.ended',
        callId: activeCall.call_id,
        conversationId: activeCall.conversation_id,
        reason: 'completed',
      };
      await Promise.allSettled([...notifyTargets].map((d) => this.publishSignal(d, endedFrame)));
    } else {
      const tasks: Promise<unknown>[] = [];
      for (const e of evicted) {
        const leftFrame = {
          type: 'call.participant_left',
          callId: activeCall.call_id,
          conversationId: activeCall.conversation_id,
          accountId: e.account_id,
          deviceId: e.device_id,
          reason: reason || 'evicted',
          participantCount: remaining.length,
        };
        for (const target of notifyTargets) {
          tasks.push(this.publishSignal(target, leftFrame));
        }
      }
      await Promise.allSettled(tasks);
    }

    return { evictedCount: evicted.length, callEnded };
  }

  async markRinging(callId: string, accountId: string, deviceId: string): Promise<void> {
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);
    const call = await this.loadCall(callId);
    if (call.kind === 'group') {
      throw new CallsError('INVALID_STATE');
    }
    if (accountId !== call.callee_account_id || !call.callee_device_ids.includes(deviceId)) {
      throw new CallsError('FORBIDDEN');
    }
    if (call.state !== 'RINGING') {
      throw new CallsError('INVALID_STATE');
    }
    await this.publishSignal(call.caller_device_id, {
      type: 'call.ringing',
      callId: call.call_id,
      calleeDeviceId: deviceId,
    });
  }

  async acceptCall(callId: string, accountId: string, deviceId: string): Promise<AcceptCallResult> {
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);
    const call = await this.loadCall(callId);
    if (call.kind === 'group') {
      throw new CallsError('INVALID_STATE');
    }
    if (accountId !== call.callee_account_id || !call.callee_device_ids.includes(deviceId)) {
      throw new CallsError('FORBIDDEN');
    }

    const answeredAt = new Date(this.now());
    const { rows } = await this.pool.query<CallRow>(
      `UPDATE calls.calls
       SET state = 'ACTIVE', accepted_device_id = $2, answered_at = $3
       WHERE call_id = $1 AND state = 'RINGING' AND expires_at > $3
       RETURNING *`,
      [callId, deviceId, answeredAt],
    );
    const updated = rows[0];
    if (updated === undefined || updated.callee_account_id === null) {
      throw new CallsError('INVALID_STATE');
    }

    await this.setActiveBusyLocks(updated.call_id, updated.caller_account_id, updated.callee_account_id);

    const activeToken = await this.livekit.mintToken({
      roomName: updated.room_name,
      identity: deviceId,
      ttlSeconds: ACTIVE_TOKEN_TTL_SECONDS,
    });

    const otherCalleeDevices = updated.callee_device_ids.filter((d) => d !== deviceId);
    // A device woken only by the push has no open connection, so it would keep ringing.
    for (const otherDev of otherCalleeDevices) {
      this.dispatchPush(otherDev, updated.call_id, () =>
        this.notifications.sendVoipPush({
          deviceId: otherDev,
          kind: 'cancel',
          callId: updated.call_id,
          conversationId: updated.conversation_id,
          callType: updated.call_type,
          expiresAtMs: updated.expires_at.getTime(),
        }),
      );
    }
    await Promise.allSettled([
      this.publishSignal(updated.caller_device_id, {
        type: 'call.accepted',
        callId: updated.call_id,
        calleeDeviceId: deviceId,
        calleeAccountId: updated.callee_account_id,
      }),
      ...otherCalleeDevices.map((otherDev) =>
        this.publishSignal(otherDev, {
          type: 'call.ended',
          callId: updated.call_id,
          conversationId: updated.conversation_id,
          reason: 'completed',
        }),
      ),
    ]);

    return {
      callId: updated.call_id,
      roomName: updated.room_name,
      livekitUrl: this.livekit.livekitUrl,
      livekitToken: activeToken,
      mlsEpoch: updated.mls_epoch,
    };
  }

  async declineCall(callId: string, accountId: string, deviceId: string): Promise<void> {
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);
    const call = await this.loadCall(callId);
    if (call.kind === 'group') {
      throw new CallsError('INVALID_STATE');
    }
    if (accountId !== call.callee_account_id || !call.callee_device_ids.includes(deviceId)) {
      throw new CallsError('FORBIDDEN');
    }

    const endedAt = new Date(this.now());
    const { rows } = await this.pool.query<CallRow>(
      `UPDATE calls.calls
       SET state = 'ENDED', end_reason = 'declined', ended_at = $2
       WHERE call_id = $1 AND state = 'RINGING'
       RETURNING *`,
      [callId, endedAt],
    );
    const updated = rows[0];
    if (updated === undefined) {
      throw new CallsError('INVALID_STATE');
    }

    await this.finalizeEndedCall(updated, 'declined', true);
  }

  async cancelCall(callId: string, accountId: string, deviceId: string): Promise<void> {
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);
    const call = await this.loadCall(callId);
    if (call.kind === 'group') {
      throw new CallsError('INVALID_STATE');
    }
    if (accountId !== call.caller_account_id || deviceId !== call.caller_device_id) {
      throw new CallsError('FORBIDDEN');
    }

    const endedAt = new Date(this.now());
    const { rows } = await this.pool.query<CallRow>(
      `UPDATE calls.calls
       SET state = 'ENDED', end_reason = 'cancelled', ended_at = $2
       WHERE call_id = $1 AND state = 'RINGING'
       RETURNING *`,
      [callId, endedAt],
    );
    const updated = rows[0];
    if (updated === undefined) {
      throw new CallsError('INVALID_STATE');
    }

    await this.finalizeEndedCall(updated, 'cancelled', true);
  }

  async endCall(callId: string, accountId: string, deviceId: string, cause?: string): Promise<void> {
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);
    const endCause = parseCallEndCause(cause);
    const call = await this.loadCall(callId);
    if (call.kind === 'group') {
      throw new CallsError('INVALID_STATE');
    }
    const isCaller = accountId === call.caller_account_id && deviceId === call.caller_device_id;
    const isAcceptedCallee = accountId === call.callee_account_id && call.accepted_device_id === deviceId;
    if (!isCaller && !isAcceptedCallee) {
      throw new CallsError('FORBIDDEN');
    }

    const endedAt = new Date(this.now());
    const { rows } = await this.pool.query<CallRow>(
      `UPDATE calls.calls
       SET state = 'ENDED', end_reason = 'completed', ended_at = $2
       WHERE call_id = $1 AND state = 'ACTIVE'
       RETURNING *`,
      [callId, endedAt],
    );
    const updated = rows[0];
    if (updated === undefined) {
      throw new CallsError('INVALID_STATE');
    }

    await this.finalizeEndedCall(updated, 'completed', false, endCause);
  }

  async heartbeatCall(callId: string, accountId: string, deviceId: string): Promise<void> {
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);
    const call = await this.loadCall(callId);
    if (call.state !== 'ACTIVE') {
      throw new CallsError('INVALID_STATE');
    }

    if (call.kind === 'group') {
      const heartbeatAt = new Date(this.now());
      const { rowCount } = await this.pool.query(
        `UPDATE calls.call_participants
         SET last_heartbeat_at = $4
         WHERE call_id = $1 AND account_id = $2 AND device_id = $3 AND left_at IS NULL`,
        [callId, accountId, deviceId, heartbeatAt],
      );
      if ((rowCount ?? 0) === 0) {
        throw new CallsError('FORBIDDEN');
      }
      await this.renewSingleBusyLock(call.call_id, accountId);
      return;
    }

    const isCaller = accountId === call.caller_account_id && deviceId === call.caller_device_id;
    const isAcceptedCallee = accountId === call.callee_account_id && call.accepted_device_id === deviceId;
    if (!isCaller && !isAcceptedCallee) {
      throw new CallsError('FORBIDDEN');
    }
    if (call.callee_account_id !== null) {
      await this.renewActiveBusyLocks(call.call_id, call.caller_account_id, call.callee_account_id);
    }
  }

  async getCall(callId: string, accountId: string, deviceId: string): Promise<CallSnapshot> {
    assertNonEmptyId(accountId);
    assertNonEmptyId(deviceId);
    const call = await this.loadCall(callId);

    let participants: CallParticipantInfo[] = [];
    if (call.kind === 'group') {
      await this.messaging.listConversationMembers(call.conversation_id, deviceId);
      participants = await this.listActiveParticipants(call.call_id);
    } else {
      const isCaller = accountId === call.caller_account_id && deviceId === call.caller_device_id;
      const isCallee = accountId === call.callee_account_id && call.callee_device_ids.includes(deviceId);
      if (!isCaller && !isCallee) {
        throw new CallsError('FORBIDDEN');
      }
    }

    return {
      callId: call.call_id,
      conversationId: call.conversation_id,
      callType: call.call_type,
      state: call.state,
      endReason: call.end_reason ?? undefined,
      mlsEpoch: call.mls_epoch,
      startedAtMs: call.started_at.getTime(),
      answeredAtMs: call.answered_at ? call.answered_at.getTime() : undefined,
      endedAtMs: call.ended_at ? call.ended_at.getTime() : undefined,
      kind: call.kind,
      participants,
    };
  }

  /**
   * Atomically sweeps expired `RINGING` calls using `FOR UPDATE SKIP LOCKED`,
   * transitions them to `ENDED` (`missed`), releases busy locks, evicts LiveKit rooms,
   * and notifies caller + callee devices (WS + VoIP CANCEL push).
   */
  async sweepExpiredRingingCalls(at?: Date): Promise<number> {
    const cutoff = at ?? new Date(this.now());
    const client = await this.pool.connect();
    const expired: CallRow[] = [];
    try {
      await client.query('BEGIN');
      const selected = await client.query<CallRow>(
        `SELECT *
         FROM calls.calls
         WHERE state = 'RINGING' AND expires_at <= $1
         ORDER BY expires_at ASC
         LIMIT 100
         FOR UPDATE SKIP LOCKED`,
        [cutoff],
      );
      for (const row of selected.rows) {
        const updated = await client.query<CallRow>(
          `UPDATE calls.calls
           SET state = 'ENDED', end_reason = 'missed', ended_at = $2
           WHERE call_id = $1 AND state = 'RINGING'
           RETURNING *`,
          [row.call_id, cutoff],
        );
        if (updated.rows[0] !== undefined) {
          expired.push(updated.rows[0]);
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    for (const row of expired) {
      await this.finalizeEndedCall(row, 'missed', true);
    }
    return expired.length;
  }

  /**
   * Sweeps stale active Group Call participants (`last_heartbeat_at <= at - activeLockTtlMs`),
   * releases their busy locks, notifies remaining peers, and ends any Group Call with 0 active
   * participants (+ `deleteRoom` + `call.ended` fan-out).
   */
  async sweepAbandonedGroupParticipants(at?: Date): Promise<number> {
    const nowDate = at ?? new Date(this.now());
    const staleBefore = new Date(nowDate.getTime() - this.activeLockTtlMs);
    const client = await this.pool.connect();
    const endedCalls: Array<{
      row: CallRow;
      notifyDevices: string[];
      timedOutAccounts: string[];
    }> = [];
    const timedOut: Array<{
      callId: string;
      conversationId: string;
      roomName: string;
      accountId: string;
      deviceId: string;
      remainingDevices: string[];
    }> = [];

    try {
      await client.query('BEGIN');
      // Select candidate call_ids without row locks first so we always lock calls.calls
      // BEFORE calls.call_participants (matching joinCall/leaveCall/evictParticipants lock order).
      const candidateCalls = await client.query<{ call_id: string }>(
        `SELECT DISTINCT cp.call_id
         FROM calls.call_participants cp
         JOIN calls.calls c ON c.call_id = cp.call_id
         WHERE c.kind = 'group' AND c.state = 'ACTIVE'
           AND cp.left_at IS NULL AND cp.last_heartbeat_at <= $1
         ORDER BY cp.call_id
         LIMIT 200`,
        [staleBefore],
      );

      for (const { call_id: callId } of candidateCalls.rows) {
        const callRes = await client.query<CallRow>(
          `SELECT * FROM calls.calls WHERE call_id = $1 FOR UPDATE SKIP LOCKED`,
          [callId],
        );
        const row = callRes.rows[0];
        if (row === undefined || row.state !== 'ACTIVE') continue;

        const upd = await client.query<{ account_id: string; device_id: string }>(
          `UPDATE calls.call_participants
           SET left_at = $2, leave_reason = 'timeout'
           WHERE call_id = $1 AND left_at IS NULL AND last_heartbeat_at <= $3
           RETURNING account_id, device_id`,
          [callId, nowDate, staleBefore],
        );
        if (upd.rows.length === 0) continue;

        const remaining = await this.listActiveParticipants(callId, client);
        if (remaining.length === 0) {
          await client.query(
            `UPDATE calls.calls
             SET state = 'ENDED', end_reason = 'completed', ended_at = $2
             WHERE call_id = $1 AND state = 'ACTIVE'`,
            [callId, nowDate],
          );
          const hist = await client.query<{ device_id: string }>(
            `SELECT device_id FROM calls.call_participants WHERE call_id = $1`,
            [callId],
          );
          endedCalls.push({
            row,
            notifyDevices: hist.rows.map((r) => r.device_id),
            timedOutAccounts: [...new Set(upd.rows.map((r) => r.account_id))],
          });
        } else {
          for (const s of upd.rows) {
            timedOut.push({
              callId,
              conversationId: row.conversation_id,
              roomName: row.room_name,
              accountId: s.account_id,
              deviceId: s.device_id,
              remainingDevices: remaining.map((p) => p.deviceId),
            });
          }
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    for (const item of timedOut) {
      await Promise.allSettled([
        this.releaseBusyLock(item.callId, item.accountId),
        this.livekit.removeParticipant(item.roomName, item.deviceId),
      ]);
      const fanout = new Set<string>(item.remainingDevices);
      if (item.remainingDevices[0] !== undefined) {
        try {
          const conv = normalizeMembersResult(
            await this.messaging.listConversationMembers(item.conversationId, item.remainingDevices[0]),
          );
          for (const m of conv.members) fanout.add(m.deviceId);
        } catch {
          // Best-effort member fan-out.
        }
      }
      fanout.delete(item.deviceId);
      const leftFrame = {
        type: 'call.participant_left',
        callId: item.callId,
        conversationId: item.conversationId,
        accountId: item.accountId,
        deviceId: item.deviceId,
        reason: 'timeout',
        participantCount: item.remainingDevices.length,
      };
      await Promise.allSettled([...fanout].map((d) => this.publishSignal(d, leftFrame)));
    }

    for (const ended of endedCalls) {
      await Promise.allSettled([
        ...ended.timedOutAccounts.map((acc) => this.releaseBusyLock(ended.row.call_id, acc)),
        this.livekit.deleteRoom(ended.row.room_name),
      ]);
      const fanout = new Set<string>(ended.notifyDevices);
      if (ended.notifyDevices[0] !== undefined) {
        try {
          const conv = normalizeMembersResult(
            await this.messaging.listConversationMembers(ended.row.conversation_id, ended.notifyDevices[0]),
          );
          for (const m of conv.members) fanout.add(m.deviceId);
        } catch {
          // Best-effort member fan-out.
        }
      }
      const endedFrame = {
        type: 'call.ended',
        callId: ended.row.call_id,
        conversationId: ended.row.conversation_id,
        reason: 'completed',
      };
      await Promise.allSettled([...fanout].map((d) => this.publishSignal(d, endedFrame)));
    }

    return timedOut.length + endedCalls.length;
  }

  private async finalizeEndedCall(
    row: CallRow,
    reason: CallEndReasonString,
    sendVoipCancel: boolean,
    cause?: CallEndCauseString,
  ): Promise<void> {
    await this.releaseBusyLocks(row.call_id, row.caller_account_id, row.callee_account_id);
    await this.livekit.deleteRoom(row.room_name);

    const targets = new Set<string>([row.caller_device_id]);
    if (reason === 'completed' && row.accepted_device_id !== null) {
      targets.add(row.accepted_device_id);
    } else {
      for (const d of row.callee_device_ids) targets.add(d);
    }

    const endedFrame = {
      type: 'call.ended',
      callId: row.call_id,
      conversationId: row.conversation_id,
      reason,
      ...(cause === undefined ? {} : { cause }),
    };
    const tasks: Promise<unknown>[] = [...targets].map((deviceId) => this.publishSignal(deviceId, endedFrame));

    if (sendVoipCancel) {
      for (const calleeDeviceId of row.callee_device_ids) {
        this.dispatchPush(calleeDeviceId, row.call_id, () =>
          this.notifications.sendVoipPush({
            deviceId: calleeDeviceId,
            kind: 'cancel',
            callId: row.call_id,
            conversationId: row.conversation_id,
            callType: row.call_type,
            expiresAtMs: row.expires_at.getTime(),
          }),
        );
      }
    }

    await Promise.allSettled(tasks);
  }
}
