import {
  CallsApiError,
  type CallEndReason,
  type CallKind,
  type CallParticipantDto,
  type CallsApi,
} from '@wisetalk/client-api';
import type { CallInviteFrame, CallServerFrame, RealtimeClient } from '@wisetalk/client-realtime';
import type { CallEventOutcome, StoredCallEvent } from '@wisetalk/client-store';
import type {
  CallMediaKind,
  CameraFacing,
  LiveKitAdapter,
  LocalTrackInfo,
  RemoteTrackInfo,
  SystemCallMedia,
} from './livekit-adapter';

/** Structural match for `@wisetalk/client-crypto`'s `CallKeyMaterial`. */
export interface CallKeyMaterial {
  epoch: number;
  keyBytes: Uint8Array;
  keyHex: string;
}

export type CallPhase =
  | 'idle'
  | 'outgoing_ringing'
  | 'incoming_ringing'
  | 'connecting'
  | 'active'
  | 'ended';

export type CallDirection = 'outgoing' | 'incoming';

export type CallErrorCode =
  | 'EPOCH_MISMATCH'
  | 'E2EE_REQUIRED'
  | 'CALLEE_BUSY'
  | 'CALLER_BUSY'
  | 'NOT_A_MEMBER'
  | 'FORBIDDEN'
  | 'CALL_NOT_FOUND'
  | 'INVALID_STATE'
  | 'CALL_FULL'
  | 'GROUP_CALL_ALREADY_ACTIVE'
  | 'NETWORK'
  | 'UNKNOWN';

export interface CallParticipantState {
  deviceId: string;
  accountId: string;
  speaking: boolean;
  muted: boolean;
  videoOn: boolean;
}

export interface ActiveGroupCallState {
  callId: string;
  conversationId: string;
  callType: CallMediaKind;
  startedAtMs: number;
  participantCount: number;
  participants: CallParticipantDto[];
}

export interface CallSnapshot {
  phase: CallPhase;
  callId: string | null;
  conversationId: string | null;
  callType: CallMediaKind;
  callKind: CallKind | null;
  direction: CallDirection | null;
  peerAccountId: string | null;
  peerDeviceId: string | null;
  localDeviceId: string | null;
  muted: boolean;
  cameraOff: boolean;
  speakerOn: boolean;
  facing: CameraFacing;
  remoteParticipants: string[];
  remoteTracks: RemoteTrackInfo[];
  localTracks: LocalTrackInfo[];
  participants: CallParticipantState[];
  activeGroupCalls: Record<string, ActiveGroupCallState>;
  currentMlsEpoch: number | null;
  currentKeyIndex: number;
  startedAtMs: number | null;
  connectedAtMs: number | null;
  endedAtMs: number | null;
  endReason: CallEndReason | null;
  errorCode: CallErrorCode | null;
}

export interface CallEventRecord {
  conversationId: string;
  callEvent: StoredCallEvent;
}

export interface CallEngineDeps {
  callsApi: CallsApi;
  realtime: Pick<RealtimeClient, 'addCallListener'>;
  getAccessToken: () => Promise<string>;
  /** Derives the current MLS call key material for `conversationId`. */
  exportCallKey: (conversationId: string) => Promise<CallKeyMaterial>;
  /** Optional single-shot mailbox drain when local MLS epoch is behind. */
  syncMailbox?: () => Promise<void>;
  createAdapter: () => LiveKitAdapter;
  /** How the phone's own call screen takes part in this call, when it shows it. */
  systemCallFor?: (callId: string) => SystemCallMedia | undefined;
  /** Emitted once per call when the call reaches a terminal outcome (completed/missed/declined/cancelled/busy). */
  onCallEvent?: (record: CallEventRecord) => void | Promise<void>;
  /** Current device ID (used to detect self-eviction in group calls). */
  deviceId?: string;
  /** Heartbeat interval while `active` (default 30_000 ms). */
  heartbeatIntervalMs?: number;
  /** Stage-then-switch grace window for non-removal MLS Commits (default 1_500 ms). */
  stageGraceMs?: number;
  now?: () => number;
}

export type CallSnapshotListener = (snapshot: CallSnapshot) => void;

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Thrown by `connectAdapter` when the adapter it connected was torn down meanwhile (cancel, hang-up,
 * remote end, eviction). Whoever tore it down owns the terminal state, so callers return without
 * overwriting it with a connect error.
 */
class ConnectSupersededError extends Error {
  constructor() {
    super('CONNECT_SUPERSEDED');
  }
}
const DEFAULT_STAGE_GRACE_MS = 1_500;
const KEYRING_SIZE = 256;

export function epochToKeyIndex(epoch: number): number {
  return ((epoch % KEYRING_SIZE) + KEYRING_SIZE) % KEYRING_SIZE;
}

function initialSnapshot(
  activeGroupCalls: Record<string, ActiveGroupCallState> = {},
  localDeviceId: string | null = null,
): CallSnapshot {
  return {
    phase: 'idle',
    callId: null,
    conversationId: null,
    callType: 'audio',
    callKind: null,
    direction: null,
    peerAccountId: null,
    peerDeviceId: null,
    localDeviceId,
    muted: false,
    cameraOff: true,
    speakerOn: false,
    facing: 'front',
    remoteParticipants: [],
    remoteTracks: [],
    localTracks: [],
    participants: [],
    activeGroupCalls,
    currentMlsEpoch: null,
    currentKeyIndex: 0,
    startedAtMs: null,
    connectedAtMs: null,
    endedAtMs: null,
    endReason: null,
    errorCode: null,
  };
}

export class CallEngine {
  private readonly callsApi: CallsApi;
  private readonly getAccessToken: () => Promise<string>;
  private readonly exportCallKey: (conversationId: string) => Promise<CallKeyMaterial>;
  private readonly syncMailbox?: () => Promise<void>;
  private readonly createAdapter: () => LiveKitAdapter;
  private readonly systemCallFor?: (callId: string) => SystemCallMedia | undefined;
  private readonly onCallEvent?: (record: CallEventRecord) => void | Promise<void>;
  private readonly deviceId?: string;
  private readonly heartbeatIntervalMs: number;
  private readonly stageGraceMs: number;
  private readonly now: () => number;

  private readonly listeners = new Set<CallSnapshotListener>();
  private readonly unsubRealtime: () => void;

  private snapshot: CallSnapshot = initialSnapshot();
  private adapter: LiveKitAdapter | null = null;
  private unsubAdapter: (() => void) | null = null;
  private pendingInvite: CallInviteFrame | null = null;
  private pendingOutgoingMedia: { url: string; token: string; keyHex: string } | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pendingSwitchTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSwitchTargetEpoch: number | null = null;
  private latestRotationEpoch = -1;
  private emittedCallEvents = new Set<string>();
  private disposed = false;
  /** Changes whenever a call starts, ends or is replaced: a late reply for an earlier call must not touch this one. */
  private attempt = 0;

  constructor(deps: CallEngineDeps) {
    this.callsApi = deps.callsApi;
    this.getAccessToken = deps.getAccessToken;
    this.exportCallKey = deps.exportCallKey;
    this.syncMailbox = deps.syncMailbox;
    this.createAdapter = deps.createAdapter;
    this.systemCallFor = deps.systemCallFor;
    this.onCallEvent = deps.onCallEvent;
    this.deviceId = deps.deviceId;
    this.heartbeatIntervalMs = deps.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.stageGraceMs = deps.stageGraceMs ?? DEFAULT_STAGE_GRACE_MS;
    this.now = deps.now ?? Date.now;
    this.snapshot = initialSnapshot({}, deps.deviceId ?? null);

    this.unsubRealtime = deps.realtime.addCallListener((frame) => {
      this.handleRealtimeFrame(frame);
    });
  }

  getSnapshot(): CallSnapshot {
    const activeGroupCallsCopy: Record<string, ActiveGroupCallState> = {};
    for (const [k, v] of Object.entries(this.snapshot.activeGroupCalls)) {
      activeGroupCallsCopy[k] = { ...v, participants: [...v.participants] };
    }
    return {
      ...this.snapshot,
      remoteParticipants: [...this.snapshot.remoteParticipants],
      remoteTracks: [...this.snapshot.remoteTracks],
      localTracks: [...this.snapshot.localTracks],
      participants: this.snapshot.participants.map((p) => ({ ...p })),
      activeGroupCalls: activeGroupCallsCopy,
    };
  }

  subscribe(listener: CallSnapshotListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Takes a call signal that came another way than the open connection, such as a push. */
  receiveCallFrame(frame: CallServerFrame): void {
    this.handleRealtimeFrame(frame);
  }

  /** Resets an `ended` call back to `idle` while preserving active group call banners. */
  reset(): void {
    if (this.snapshot.phase === 'ended') {
      this.updateSnapshot(initialSnapshot(this.snapshot.activeGroupCalls));
    }
  }

  async startCall(conversationId: string, callType: CallMediaKind): Promise<void> {
    if (this.snapshot.phase !== 'idle' && this.snapshot.phase !== 'ended') {
      throw new Error('CALL_ALREADY_ACTIVE');
    }

    const token = await this.getAccessToken();
    const keyMaterial = await this.exportCallKey(conversationId);

    let started;
    try {
      started = await this.callsApi.startCall(token, {
        conversationId,
        callType,
        mlsEpoch: keyMaterial.epoch,
      });
    } catch (err) {
      const code = this.mapErrorCode(err);
      const syntheticCallId = `busy-${conversationId}-${this.now()}`;
      this.updateSnapshot({
        ...initialSnapshot(this.snapshot.activeGroupCalls),
        phase: 'ended',
        conversationId,
        callType,
        callKind: 'dm',
        direction: 'outgoing',
        endedAtMs: this.now(),
        errorCode: code,
      });
      if (code === 'CALLEE_BUSY') {
        this.emitCallEventOnce(syntheticCallId, conversationId, callType, 'busy');
      }
      throw new Error(code);
    }

    if (started.kind === 'group') {
      await this.enterActiveGroupCall({
        token,
        callId: started.callId,
        conversationId,
        callType,
        livekitUrl: started.livekitUrl,
        livekitToken: started.livekitToken,
        keyMaterial,
        participants: started.participants ?? [],
        direction: 'outgoing',
      });
      return;
    }

    this.pendingOutgoingMedia = {
      url: started.livekitUrl,
      token: started.livekitToken,
      keyHex: keyMaterial.keyHex,
    };

    const keyIndex = 0;
    this.updateSnapshot({
      ...initialSnapshot(this.snapshot.activeGroupCalls),
      phase: 'outgoing_ringing',
      callId: started.callId,
      conversationId,
      callType,
      callKind: 'dm',
      direction: 'outgoing',
      muted: false,
      cameraOff: callType !== 'video',
      currentMlsEpoch: keyMaterial.epoch,
      currentKeyIndex: keyIndex,
      startedAtMs: this.now(),
    });

    const attempt = this.attempt;
    try {
      await this.connectAdapter(started.livekitUrl, started.livekitToken, keyMaterial.keyHex, callType, keyIndex);
    } catch (err) {
      if (err instanceof ConnectSupersededError && !this.disposed) return;
      const code = this.mapErrorCode(err);
      if (this.attempt === attempt) this.pendingOutgoingMedia = null;
      try {
        await this.callsApi.cancelCall(token, started.callId);
      } catch {
        // Best-effort cancel if adapter connect failed after startCall succeeded.
      }
      if (!(await this.failAttempt(attempt, code))) return;
      throw new Error(code);
    }
  }

  /** Starts a Group Call (or joins the active one if `GROUP_CALL_ALREADY_ACTIVE` is returned). */
  async startGroupCall(conversationId: string, callType: CallMediaKind): Promise<void> {
    if (this.snapshot.phase !== 'idle' && this.snapshot.phase !== 'ended') {
      throw new Error('CALL_ALREADY_ACTIVE');
    }

    const token = await this.getAccessToken();
    const keyMaterial = await this.exportCallKey(conversationId);

    let started;
    try {
      started = await this.callsApi.startCall(token, {
        conversationId,
        callType,
        mlsEpoch: keyMaterial.epoch,
      });
    } catch (err) {
      const code = this.mapErrorCode(err);
      this.updateSnapshot({
        ...initialSnapshot(this.snapshot.activeGroupCalls),
        phase: 'ended',
        conversationId,
        callType,
        callKind: 'group',
        direction: 'outgoing',
        endedAtMs: this.now(),
        errorCode: code,
      });
      throw new Error(code);
    }

    await this.enterActiveGroupCall({
      token,
      callId: started.callId,
      conversationId,
      callType,
      livekitUrl: started.livekitUrl,
      livekitToken: started.livekitToken,
      keyMaterial,
      participants: started.participants ?? [],
      direction: 'outgoing',
    });
  }

  /** Joins an active Group Call at the client's current MLS epoch (no stale StartCall epoch check). */
  async joinGroupCall(conversationId: string, callId: string, callType: CallMediaKind): Promise<void> {
    if (
      this.snapshot.phase !== 'idle' &&
      this.snapshot.phase !== 'ended' &&
      this.snapshot.phase !== 'incoming_ringing'
    ) {
      throw new Error('CALL_ALREADY_ACTIVE');
    }
    if (!this.callsApi.joinCall) {
      throw new Error('GROUP_CALLS_UNSUPPORTED');
    }

    this.pendingInvite = null;
    this.updateSnapshot({
      ...initialSnapshot(this.snapshot.activeGroupCalls),
      phase: 'connecting',
      callId,
      conversationId,
      callType,
      callKind: 'group',
      direction: 'incoming',
      startedAtMs: this.now(),
    });

    const attempt = this.attempt;
    let accessToken: string | null = null;
    let joinedOnServer = false;
    let entering = false;
    try {
      accessToken = await this.getAccessToken();
      if (this.attempt !== attempt) return;
      const joined = await this.callsApi.joinCall(accessToken, callId);
      joinedOnServer = true;

      let keyMaterial = await this.exportCallKey(conversationId);
      if (keyMaterial.epoch < joined.mlsEpoch && this.syncMailbox) {
        await this.syncMailbox();
        keyMaterial = await this.exportCallKey(conversationId);
      }

      // Left while the join was on its way: do not enter the room any more.
      if (this.disposed || this.attempt !== attempt) {
        // Unless the user has already joined the same call again.
        if (!this.isLiveIn(callId)) await this.callsApi.leaveCall?.(accessToken, callId).catch(() => undefined);
        return;
      }

      // enterActiveGroupCall owns server leaveCall rollback if LiveKit connect fails.
      joinedOnServer = false;
      entering = true;
      await this.enterActiveGroupCall({
        token: accessToken,
        callId: joined.callId,
        conversationId: joined.conversationId,
        callType: joined.callType,
        livekitUrl: joined.livekitUrl,
        livekitToken: joined.livekitToken,
        keyMaterial,
        participants: joined.participants,
        direction: 'incoming',
      });
    } catch (err) {
      // enterActiveGroupCall has already ended the call.
      if (entering) throw err;
      const code = this.mapErrorCode(err);
      if (joinedOnServer && accessToken !== null && (this.attempt === attempt || !this.isLiveIn(callId))) {
        try {
          await this.callsApi.leaveCall?.(accessToken, callId);
        } catch {
          // Best-effort rollback if adapter connect failed.
        }
      }
      if (await this.failAttempt(attempt, code)) throw new Error(code);
    }
  }

  /** Leaves the active Group Call without terminating it for remaining participants. */
  async leaveGroupCall(): Promise<void> {
    const callId = this.snapshot.callId;
    const conversationId = this.snapshot.conversationId;
    if (!callId || this.snapshot.callKind !== 'group') return;

    const { callType, startedAtMs } = this.snapshot;
    const endedAtMs = this.now();
    this.stopConnecting(endedAtMs);
    const attempt = this.attempt;
    // Leave the LiveKit room before signalling (see endCall): the last leaver's request deletes the room.
    await this.teardownMedia();

    let leaveRes: { callEnded: boolean; remainingParticipants: number } | undefined;
    try {
      const token = await this.getAccessToken();
      leaveRes = await this.callsApi.leaveCall?.(token, callId);
    } catch {
      // Best-effort leave signaling.
    }

    const nextActive = { ...this.snapshot.activeGroupCalls };
    if (conversationId) {
      if (leaveRes?.callEnded) {
        delete nextActive[conversationId];
      } else if (leaveRes !== undefined && leaveRes.remainingParticipants > 0) {
        const existing = nextActive[conversationId];
        nextActive[conversationId] = {
          callId,
          conversationId,
          callType,
          startedAtMs: existing?.startedAtMs ?? startedAtMs ?? endedAtMs,
          participantCount: leaveRes.remainingParticipants,
          participants: existing?.participants ?? [],
        };
      }
    }

    this.updateSnapshot({
      ...this.snapshot,
      ...(this.attempt === attempt ? { phase: 'ended', endReason: 'completed', endedAtMs } : {}),
      activeGroupCalls: nextActive,
    });
  }

  /** Hydrates the active group call banner state for `conversationId` from `edge`. */
  async refreshActiveGroupCall(conversationId: string): Promise<ActiveGroupCallState | null> {
    if (!this.callsApi.getActiveGroupCall) return null;
    const token = await this.getAccessToken();
    const res = await this.callsApi.getActiveGroupCall(token, conversationId);
    const nextActive = { ...this.snapshot.activeGroupCalls };
    if (res.activeCall === null) {
      delete nextActive[conversationId];
      this.updateSnapshot({ ...this.snapshot, activeGroupCalls: nextActive });
      return null;
    }
    const state: ActiveGroupCallState = {
      callId: res.activeCall.callId,
      conversationId: res.activeCall.conversationId,
      callType: res.activeCall.callType,
      startedAtMs: res.activeCall.startedAtMs,
      participantCount: res.activeCall.participants.length,
      participants: res.activeCall.participants,
    };
    nextActive[conversationId] = state;
    this.updateSnapshot({ ...this.snapshot, activeGroupCalls: nextActive });
    return state;
  }

  /**
   * Rotates LiveKit E2EE keys when the Group's MLS epoch advances during an active call (ADR 0014):
   * - `removedSelf`: disconnects locally immediately.
   * - `isRemoval`: stages and switches immediately (hybrid immediate switch for forward secrecy).
   * - non-removal (Add / External Commit / Self-Update): stages immediately and switches after
   *   `stageGraceMs` (superseding any earlier pending switch timer cleanly).
   */
  async handleMlsEpochAdvanced(event: {
    conversationId: string;
    newEpoch: number;
    isRemoval: boolean;
    removedSelf?: boolean;
  }): Promise<void> {
    if (this.disposed) return;
    if (this.snapshot.callKind !== 'group' || this.snapshot.conversationId !== event.conversationId) {
      return;
    }
    if (this.snapshot.phase !== 'active' && this.snapshot.phase !== 'connecting') {
      return;
    }

    if (event.removedSelf) {
      await this.leaveGroupCall();
      return;
    }

    if (this.snapshot.currentMlsEpoch !== null && event.newEpoch <= this.snapshot.currentMlsEpoch) {
      return;
    }

    const callIdAtStart = this.snapshot.callId;
    const keyMaterial = await this.exportCallKey(event.conversationId);
    if (
      this.disposed ||
      this.snapshot.callId !== callIdAtStart ||
      (this.snapshot.phase !== 'active' && this.snapshot.phase !== 'connecting')
    ) {
      return;
    }

    const targetEpoch = Math.max(event.newEpoch, keyMaterial.epoch);
    if (
      targetEpoch <= this.latestRotationEpoch ||
      (this.snapshot.currentMlsEpoch !== null && targetEpoch <= this.snapshot.currentMlsEpoch)
    ) {
      return;
    }
    const nextKeyIndex = epochToKeyIndex(targetEpoch);

    await this.adapter?.stageCallKey(nextKeyIndex, keyMaterial.keyHex);
    if (
      this.disposed ||
      this.snapshot.callId !== callIdAtStart ||
      (this.snapshot.phase !== 'active' && this.snapshot.phase !== 'connecting') ||
      targetEpoch <= this.latestRotationEpoch ||
      (this.snapshot.currentMlsEpoch !== null && targetEpoch <= this.snapshot.currentMlsEpoch)
    ) {
      return;
    }

    this.latestRotationEpoch = targetEpoch;
    this.clearPendingSwitchTimer();

    if (event.isRemoval || this.stageGraceMs <= 0) {
      await this.adapter?.switchCallKey(nextKeyIndex);
      if (this.disposed || this.snapshot.callId !== callIdAtStart || targetEpoch < this.latestRotationEpoch) {
        return;
      }
      this.updateSnapshot({
        ...this.snapshot,
        currentMlsEpoch: targetEpoch,
        currentKeyIndex: nextKeyIndex,
      });
      return;
    }

    this.pendingSwitchTargetEpoch = targetEpoch;
    this.updateSnapshot({ ...this.snapshot, currentMlsEpoch: targetEpoch });
    this.pendingSwitchTimer = setTimeout(() => {
      this.pendingSwitchTimer = null;
      if (this.disposed || this.pendingSwitchTargetEpoch !== targetEpoch) return;
      if (this.snapshot.phase !== 'active' || this.snapshot.conversationId !== event.conversationId) return;
      void this.adapter
        ?.switchCallKey(nextKeyIndex)
        .then(() => {
          if (!this.disposed && this.pendingSwitchTargetEpoch === targetEpoch) {
            this.updateSnapshot({ ...this.snapshot, currentKeyIndex: nextKeyIndex });
          }
        })
        .catch(() => undefined);
    }, this.stageGraceMs);
  }

  async acceptCall(): Promise<void> {
    if (this.snapshot.phase !== 'incoming_ringing' || !this.pendingInvite) {
      throw new Error('NO_INCOMING_CALL');
    }

    const invite = this.pendingInvite;
    if (invite.callKind === 'group') {
      await this.joinGroupCall(invite.conversationId, invite.callId, invite.callType);
      return;
    }

    this.updateSnapshot({ ...this.snapshot, phase: 'connecting' });
    const attempt = this.attempt;

    let acceptedOnServer = false;
    let accessToken: string | null = null;
    try {
      let keyMaterial = await this.exportCallKey(invite.conversationId);
      if (keyMaterial.epoch < invite.mlsEpoch && this.syncMailbox) {
        await this.syncMailbox();
        keyMaterial = await this.exportCallKey(invite.conversationId);
      }
      if (keyMaterial.epoch !== invite.mlsEpoch) {
        throw new Error('EPOCH_MISMATCH');
      }

      accessToken = await this.getAccessToken();
      if (this.disposed || this.attempt !== attempt) {
        // Hung up before the answer was sent: the server only takes a decline from us then.
        await this.callsApi.declineCall(accessToken, invite.callId).catch(() => undefined);
        return;
      }
      const accepted = await this.callsApi.acceptCall(accessToken, invite.callId);
      acceptedOnServer = true;
      // Hung up while the answer was on its way: do not enter the room any more.
      if (this.disposed || this.attempt !== attempt) {
        await this.callsApi.endCall(accessToken, invite.callId).catch(() => undefined);
        return;
      }

      const keyIndex = 0;
      await this.connectAdapter(
        accepted.livekitUrl,
        accepted.livekitToken,
        keyMaterial.keyHex,
        invite.callType,
        keyIndex,
      );
      this.updateSnapshot({
        ...this.snapshot,
        currentMlsEpoch: keyMaterial.epoch,
        currentKeyIndex: keyIndex,
      });
    } catch (err) {
      if (err instanceof ConnectSupersededError && !this.disposed) return;
      const code = this.mapErrorCode(err);
      if (this.attempt === attempt) {
        this.pendingInvite = null;
        await this.teardownMedia();
      }
      if (acceptedOnServer && accessToken !== null) {
        try {
          await this.callsApi.endCall(accessToken, invite.callId);
        } catch {
          // Best-effort end if adapter connect failed after acceptCall succeeded.
        }
      }
      if (await this.failAttempt(attempt, code)) throw new Error(code);
      return;
    }

    this.pendingInvite = null;
    this.updateSnapshot({
      ...this.snapshot,
      phase: 'active',
      connectedAtMs: this.now(),
      cameraOff: invite.callType !== 'video',
    });
    this.startHeartbeat();
  }

  async declineCall(): Promise<void> {
    const callId = this.snapshot.callId;
    if (this.snapshot.phase !== 'incoming_ringing' || !callId) return;

    const attempt = this.attempt;
    const isGroup = this.snapshot.callKind === 'group' || this.pendingInvite?.callKind === 'group';
    this.pendingInvite = null;

    // For group calls, declining only dismisses the local ring overlay; it never ends the call for peers.
    if (!isGroup) {
      try {
        const token = await this.getAccessToken();
        await this.callsApi.declineCall(token, callId);
      } catch {
        // Best-effort decline signaling.
      }
    }

    if (this.attempt !== attempt) return;
    await this.teardownMedia();
    if (this.attempt !== attempt) return;
    this.updateSnapshot({
      ...this.snapshot,
      phase: 'ended',
      endReason: 'declined',
      endedAtMs: this.now(),
    });
  }

  async cancelCall(): Promise<void> {
    const callId = this.snapshot.callId;
    const conversationId = this.snapshot.conversationId;
    const callType = this.snapshot.callType;
    if (this.snapshot.phase !== 'outgoing_ringing' || !callId) return;
    const attempt = this.attempt;

    this.pendingOutgoingMedia = null;
    try {
      const token = await this.getAccessToken();
      await this.callsApi.cancelCall(token, callId);
    } catch {
      // Best-effort cancel signaling.
    }
    if (this.attempt === attempt) await this.teardownMedia();
    if (this.attempt === attempt) {
      this.updateSnapshot({
        ...this.snapshot,
        phase: 'ended',
        endReason: 'cancelled',
        endedAtMs: this.now(),
      });
    }
    if (conversationId) {
      this.emitCallEventOnce(callId, conversationId, callType, 'cancelled');
    }
  }

  async endCall(): Promise<void> {
    if (this.snapshot.callKind === 'group') {
      await this.leaveGroupCall();
      return;
    }

    const callId = this.snapshot.callId;
    if (!callId || this.snapshot.phase === 'idle' || this.snapshot.phase === 'ended') return;

    const conversationId = this.snapshot.conversationId;
    const callType = this.snapshot.callType;
    const connectedAtMs = this.snapshot.connectedAtMs;
    const endedAtMs = this.now();
    this.stopConnecting(endedAtMs);
    const attempt = this.attempt;

    // Leave the LiveKit room before signalling: the server deletes the room on end, and a deletion that
    // reaches a still-connected client makes LiveKit tear its data channels down as an unexpected close.
    await this.teardownMedia();

    try {
      const token = await this.getAccessToken();
      await this.callsApi.endCall(token, callId);
    } catch {
      // Best-effort hang-up signaling.
    }
    if (this.attempt === attempt) {
      this.updateSnapshot({
        ...this.snapshot,
        phase: 'ended',
        endReason: 'completed',
        endedAtMs,
      });
    }

    if (conversationId && connectedAtMs !== null) {
      const durationMs = Math.max(1, endedAtMs - connectedAtMs);
      this.emitCallEventOnce(callId, conversationId, callType, 'completed', durationMs);
    }
  }

  async toggleMute(): Promise<boolean> {
    const nextMuted = !this.snapshot.muted;
    await this.adapter?.setMicrophoneEnabled(!nextMuted);
    this.updateSnapshot({ ...this.snapshot, muted: nextMuted });
    return nextMuted;
  }

  async toggleSpeaker(): Promise<boolean> {
    const nextSpeaker = !this.snapshot.speakerOn;
    await this.adapter?.setSpeakerEnabled(nextSpeaker);
    this.updateSnapshot({ ...this.snapshot, speakerOn: nextSpeaker });
    return nextSpeaker;
  }

  async toggleCamera(): Promise<boolean> {
    const nextCameraOff = !this.snapshot.cameraOff;
    await this.adapter?.setCameraEnabled(!nextCameraOff, this.snapshot.facing);
    this.updateSnapshot({ ...this.snapshot, cameraOff: nextCameraOff });
    return nextCameraOff;
  }

  async flipCamera(): Promise<CameraFacing> {
    const nextFacing = this.adapter
      ? await this.adapter.flipCamera()
      : this.snapshot.facing === 'front'
        ? 'back'
        : 'front';
    this.updateSnapshot({ ...this.snapshot, facing: nextFacing });
    return nextFacing;
  }

  async upgradeToVideo(): Promise<void> {
    if (this.snapshot.phase !== 'active') return;
    await this.adapter?.setCameraEnabled(true, this.snapshot.facing);
    this.updateSnapshot({ ...this.snapshot, callType: 'video', cameraOff: false });
  }

  async stageCallKey(index: number, keyHex: string): Promise<void> {
    await this.adapter?.stageCallKey(index, keyHex);
  }

  async switchCallKey(index: number): Promise<void> {
    await this.adapter?.switchCallKey(index);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubRealtime();
    this.stopHeartbeat();
    this.clearPendingSwitchTimer();
    void this.teardownMedia();
    this.listeners.clear();
  }

  private async enterActiveGroupCall(params: {
    token: string;
    callId: string;
    conversationId: string;
    callType: CallMediaKind;
    livekitUrl: string;
    livekitToken: string;
    keyMaterial: CallKeyMaterial;
    participants: CallParticipantDto[];
    direction: CallDirection;
  }): Promise<void> {
    const keyIndex = epochToKeyIndex(params.keyMaterial.epoch);
    const nowMs = this.now();
    const nextActive = {
      ...this.snapshot.activeGroupCalls,
      [params.conversationId]: {
        callId: params.callId,
        conversationId: params.conversationId,
        callType: params.callType,
        startedAtMs: this.snapshot.activeGroupCalls[params.conversationId]?.startedAtMs ?? nowMs,
        participantCount: Math.max(1, params.participants.length),
        participants: params.participants,
      },
    };

    const participantStates: CallParticipantState[] = params.participants.map((p) => ({
      deviceId: p.deviceId,
      accountId: p.accountId,
      speaking: false,
      muted: false,
      videoOn: params.callType === 'video',
    }));

    this.updateSnapshot({
      ...initialSnapshot(nextActive),
      phase: 'connecting',
      callId: params.callId,
      conversationId: params.conversationId,
      callType: params.callType,
      callKind: 'group',
      direction: params.direction,
      muted: this.snapshot.callId === params.callId && this.snapshot.muted,
      cameraOff: params.callType !== 'video',
      participants: participantStates,
      currentMlsEpoch: params.keyMaterial.epoch,
      currentKeyIndex: keyIndex,
      startedAtMs: nowMs,
    });
    const attempt = this.attempt;

    try {
      await this.connectAdapter(
        params.livekitUrl,
        params.livekitToken,
        params.keyMaterial.keyHex,
        params.callType,
        keyIndex,
      );
    } catch (err) {
      if (err instanceof ConnectSupersededError && !this.disposed) return;
      const code = this.mapErrorCode(err);
      try {
        await this.callsApi.leaveCall?.(params.token, params.callId);
      } catch {
        // Best-effort leave if LiveKit connect failed after StartCall/JoinCall succeeded.
      }
      if (!(await this.failAttempt(attempt, code))) return;
      throw new Error(code);
    }

    this.updateSnapshot({
      ...this.snapshot,
      phase: 'active',
      connectedAtMs: this.now(),
    });
    this.startHeartbeat();
  }

  private handleRealtimeFrame(frame: CallServerFrame): void {
    if (this.disposed) return;

    switch (frame.type) {
      case 'call.invite': {
        const isGroup = frame.callKind === 'group';
        const nextActive = { ...this.snapshot.activeGroupCalls };
        if (isGroup) {
          nextActive[frame.conversationId] = {
            callId: frame.callId,
            conversationId: frame.conversationId,
            callType: frame.callType,
            startedAtMs: nextActive[frame.conversationId]?.startedAtMs ?? this.now(),
            participantCount: nextActive[frame.conversationId]?.participantCount ?? 1,
            participants: nextActive[frame.conversationId]?.participants ?? [
              ...(frame.callerDeviceId
                ? [{ accountId: frame.callerAccountId, deviceId: frame.callerDeviceId, joinedAtMs: this.now() }]
                : []),
            ],
          };
        }

        if (this.snapshot.phase !== 'idle' && this.snapshot.phase !== 'ended') {
          // The same call can arrive by push first, and a push does not say who calls.
          const namesCaller =
            this.snapshot.callId === frame.callId && this.snapshot.peerDeviceId === null && frame.callerDeviceId !== '';
          if (isGroup || namesCaller) {
            this.updateSnapshot({
              ...this.snapshot,
              ...(namesCaller ? { peerAccountId: frame.callerAccountId, peerDeviceId: frame.callerDeviceId } : {}),
              activeGroupCalls: nextActive,
            });
          }
          return;
        }
        this.pendingInvite = frame;
        this.updateSnapshot({
          ...initialSnapshot(nextActive),
          phase: 'incoming_ringing',
          callId: frame.callId,
          conversationId: frame.conversationId,
          callType: frame.callType,
          callKind: isGroup ? 'group' : 'dm',
          direction: 'incoming',
          peerAccountId: frame.callerAccountId || null,
          peerDeviceId: frame.callerDeviceId || null,
          cameraOff: frame.callType !== 'video',
          startedAtMs: this.now(),
        });
        // Group calls start ACTIVE on the server; skip 1:1 markRinging.
        if (!isGroup) {
          void this.sendMarkRinging(frame.callId);
        }
        return;
      }

      case 'call.ringing': {
        if (this.snapshot.callId !== frame.callId) return;
        this.updateSnapshot({ ...this.snapshot, peerDeviceId: frame.calleeDeviceId });
        return;
      }

      case 'call.accepted': {
        if (this.snapshot.callId !== frame.callId) return;
        if (this.snapshot.phase !== 'outgoing_ringing' && this.snapshot.phase !== 'connecting') {
          return;
        }
        this.pendingOutgoingMedia = null;
        this.updateSnapshot({
          ...this.snapshot,
          phase: 'active',
          peerAccountId: frame.calleeAccountId,
          peerDeviceId: frame.calleeDeviceId,
          connectedAtMs: this.now(),
        });
        this.startHeartbeat();
        return;
      }

      case 'call.started': {
        const nextActive = {
          ...this.snapshot.activeGroupCalls,
          [frame.conversationId]: {
            callId: frame.callId,
            conversationId: frame.conversationId,
            callType: frame.callType,
            startedAtMs: frame.startedAtMs,
            participantCount: frame.participantCount,
            participants: this.snapshot.activeGroupCalls[frame.conversationId]?.participants ?? [],
          },
        };
        this.updateSnapshot({ ...this.snapshot, activeGroupCalls: nextActive });
        return;
      }

      case 'call.participant_joined': {
        const existing = this.snapshot.activeGroupCalls[frame.conversationId];
        const nextDtoList = [
          ...(existing?.participants.filter((p) => p.deviceId !== frame.deviceId) ?? []),
          { accountId: frame.accountId, deviceId: frame.deviceId, joinedAtMs: frame.joinedAtMs },
        ];
        const nextActive = {
          ...this.snapshot.activeGroupCalls,
          [frame.conversationId]: {
            callId: frame.callId,
            conversationId: frame.conversationId,
            callType: existing?.callType ?? this.snapshot.callType,
            startedAtMs: existing?.startedAtMs ?? frame.joinedAtMs,
            participantCount: frame.participantCount,
            participants: nextDtoList,
          },
        };

        let nextParticipants = this.snapshot.participants;
        if (this.snapshot.callId === frame.callId) {
          const existingIdx = nextParticipants.findIndex((p) => p.deviceId === frame.deviceId);
          if (existingIdx === -1) {
            nextParticipants = [
              ...nextParticipants,
              {
                deviceId: frame.deviceId,
                accountId: frame.accountId,
                speaking: false,
                muted: false,
                videoOn: false,
              },
            ];
          } else if (!nextParticipants[existingIdx]!.accountId && frame.accountId) {
            nextParticipants = nextParticipants.map((p, idx) =>
              idx === existingIdx ? { ...p, accountId: frame.accountId } : p,
            );
          }
        }
        this.updateSnapshot({
          ...this.snapshot,
          activeGroupCalls: nextActive,
          participants: nextParticipants,
        });
        return;
      }

      case 'call.participant_left': {
        const existing = this.snapshot.activeGroupCalls[frame.conversationId];
        const nextActive = { ...this.snapshot.activeGroupCalls };
        if (frame.participantCount <= 0) {
          delete nextActive[frame.conversationId];
        } else if (existing) {
          nextActive[frame.conversationId] = {
            ...existing,
            participantCount: frame.participantCount,
            participants: existing.participants.filter((p) => p.deviceId !== frame.deviceId),
          };
        }

        if (
          this.snapshot.callId === frame.callId &&
          this.deviceId !== undefined &&
          frame.deviceId === this.deviceId &&
          (frame.reason === 'evicted' || frame.reason === 'removed' || frame.reason === 'left_group')
        ) {
          void this.teardownMedia();
          this.updateSnapshot({
            ...this.snapshot,
            phase: 'ended',
            endReason: 'completed',
            endedAtMs: this.now(),
            activeGroupCalls: nextActive,
          });
          return;
        }

        const nextParticipants =
          this.snapshot.callId === frame.callId
            ? this.snapshot.participants.filter((p) => p.deviceId !== frame.deviceId)
            : this.snapshot.participants;
        this.updateSnapshot({
          ...this.snapshot,
          activeGroupCalls: nextActive,
          participants: nextParticipants,
        });
        return;
      }

      case 'call.ended': {
        const nextActive = { ...this.snapshot.activeGroupCalls };
        if (frame.conversationId !== undefined) {
          delete nextActive[frame.conversationId];
        } else {
          for (const [convId, summary] of Object.entries(nextActive)) {
            if (summary.callId === frame.callId) delete nextActive[convId];
          }
        }

        if (this.snapshot.callId !== frame.callId) {
          this.updateSnapshot({ ...this.snapshot, activeGroupCalls: nextActive });
          return;
        }

        const conversationId = this.snapshot.conversationId;
        const callType = this.snapshot.callType;
        const callKind = this.snapshot.callKind;
        const direction = this.snapshot.direction;
        const connectedAtMs = this.snapshot.connectedAtMs;
        const endedAtMs = this.now();

        this.pendingInvite = null;
        this.pendingOutgoingMedia = null;
        void this.teardownMedia();

        this.updateSnapshot({
          ...this.snapshot,
          phase: 'ended',
          endReason: frame.reason,
          endedAtMs,
          activeGroupCalls: nextActive,
          ...(frame.cause === 'e2ee_required' ? { errorCode: 'E2EE_REQUIRED' as const } : {}),
        });

        // Caller-authoritative call-event emission on remote termination for 1:1 DMs.
        if (conversationId && callKind !== 'group' && direction === 'outgoing') {
          const durationMs =
            frame.reason === 'completed' && connectedAtMs !== null
              ? Math.max(1, endedAtMs - connectedAtMs)
              : undefined;
          this.emitCallEventOnce(frame.callId, conversationId, callType, frame.reason, durationMs);
        }
        return;
      }
    }
  }

  private async sendMarkRinging(callId: string): Promise<void> {
    try {
      const token = await this.getAccessToken();
      await this.callsApi.markRinging(token, callId);
    } catch {
      // Best-effort ringing receipt.
    }
  }

  /** A hang-up has to be visible at once to an answer that is still on its way, or it would enter the room. */
  private stopConnecting(endedAtMs: number): void {
    if (this.snapshot.phase !== 'connecting') return;
    this.updateSnapshot({ ...this.snapshot, phase: 'ended', endReason: 'completed', endedAtMs });
  }

  private isLiveIn(callId: string): boolean {
    return this.snapshot.callId === callId && this.snapshot.phase !== 'idle' && this.snapshot.phase !== 'ended';
  }

  /** Ends a call that could not be connected. False, and nothing touched, when it was over already. */
  private async failAttempt(attempt: number, code: CallErrorCode): Promise<boolean> {
    if (this.attempt !== attempt) return false;
    await this.teardownMedia();
    if (this.attempt !== attempt) return false;
    this.updateSnapshot({ ...this.snapshot, phase: 'ended', endedAtMs: this.now(), errorCode: code });
    return true;
  }

  private async connectAdapter(
    url: string,
    token: string,
    keyHex: string,
    callType: CallMediaKind,
    keyIndex = 0,
  ): Promise<void> {
    const attempt = this.attempt;
    await this.teardownMedia();
    if (this.attempt !== attempt) throw new ConnectSupersededError();
    const adapter = this.createAdapter();
    this.adapter = adapter;

    this.unsubAdapter = adapter.on({
      onRemoteTrack: (info) => {
        const filtered = this.snapshot.remoteTracks.filter((t) => t.trackSid !== info.trackSid);
        const nextParticipants = this.upsertParticipantMedia(this.snapshot.participants, info.participantIdentity, {
          ...(info.kind === 'video' ? { videoOn: true } : {}),
        });
        this.updateSnapshot({
          ...this.snapshot,
          remoteTracks: [...filtered, info],
          participants: nextParticipants,
        });
      },
      onRemoteTrackRemoved: ({ participantIdentity, trackSid, kind }) => {
        const nextTracks = this.snapshot.remoteTracks.filter((t) => t.trackSid !== trackSid);
        const hasVideo = nextTracks.some((t) => t.participantIdentity === participantIdentity && t.kind === 'video');
        const nextParticipants =
          kind === 'video'
            ? this.upsertParticipantMedia(this.snapshot.participants, participantIdentity, { videoOn: hasVideo })
            : this.snapshot.participants;
        this.updateSnapshot({
          ...this.snapshot,
          remoteTracks: nextTracks,
          participants: nextParticipants,
        });
      },
      onLocalTrack: (info) => {
        const filtered = this.snapshot.localTracks.filter((t) => t.kind !== info.kind);
        this.updateSnapshot({ ...this.snapshot, localTracks: [...filtered, info] });
      },
      onParticipantConnected: (identity) => {
        const nextRemotes = this.snapshot.remoteParticipants.includes(identity)
          ? this.snapshot.remoteParticipants
          : [...this.snapshot.remoteParticipants, identity];
        const nextParticipants = this.upsertParticipantMedia(this.snapshot.participants, identity, {});
        this.updateSnapshot({
          ...this.snapshot,
          remoteParticipants: nextRemotes,
          participants: nextParticipants,
        });
      },
      onParticipantDisconnected: (identity) => {
        this.updateSnapshot({
          ...this.snapshot,
          remoteParticipants: this.snapshot.remoteParticipants.filter((id) => id !== identity),
          participants: this.snapshot.participants.filter((p) => p.deviceId !== identity),
        });
      },
      onActiveSpeakersChanged: (identities) => {
        const speakerSet = new Set(identities);
        const nextParticipants = this.snapshot.participants.map((p) => ({
          ...p,
          speaking: speakerSet.has(p.deviceId),
        }));
        this.updateSnapshot({ ...this.snapshot, participants: nextParticipants });
      },
      onTrackMutedChanged: ({ participantIdentity, kind, muted }) => {
        const patch = kind === 'audio' ? { muted } : { videoOn: !muted };
        const nextParticipants = this.upsertParticipantMedia(this.snapshot.participants, participantIdentity, patch);
        this.updateSnapshot({ ...this.snapshot, participants: nextParticipants });
      },
      onE2eeViolation: (code) => {
        void this.handleE2eeViolation(code);
      },
    });

    try {
      const systemCall = this.snapshot.callId === null ? undefined : this.systemCallFor?.(this.snapshot.callId);
      await adapter.connect({
        url,
        token,
        keyHex,
        callType,
        keyIndex,
        isMuted: () => this.snapshot.muted,
        ...(systemCall ? { systemCall } : {}),
      });
    } catch (err) {
      if (this.adapter !== adapter) throw new ConnectSupersededError();
      throw err;
    }
    if (this.adapter !== adapter) throw new ConnectSupersededError();
  }

  private upsertParticipantMedia(
    list: CallParticipantState[],
    deviceId: string,
    patch: Partial<Pick<CallParticipantState, 'speaking' | 'muted' | 'videoOn'>>,
  ): CallParticipantState[] {
    if (!deviceId) return list;
    const idx = list.findIndex((p) => p.deviceId === deviceId);
    if (idx === -1) {
      return [
        ...list,
        {
          deviceId,
          accountId: '',
          speaking: patch.speaking ?? false,
          muted: patch.muted ?? false,
          videoOn: patch.videoOn ?? false,
        },
      ];
    }
    return list.map((p, i) => (i === idx ? { ...p, ...patch } : p));
  }

  private async handleE2eeViolation(code: 'E2EE_REQUIRED'): Promise<void> {
    const callId = this.snapshot.callId;
    const isGroup = this.snapshot.callKind === 'group';
    const attempt = this.attempt;
    this.stopHeartbeat();
    await this.teardownMedia();
    if (callId) {
      try {
        const token = await this.getAccessToken();
        if (isGroup) {
          await this.callsApi.leaveCall?.(token, callId);
        } else {
          await this.callsApi.endCall(token, callId, { cause: 'e2ee_required' });
        }
      } catch {
        // Best-effort cleanup after E2EE violation.
      }
    }
    if (this.attempt !== attempt) return;
    this.updateSnapshot({
      ...this.snapshot,
      phase: 'ended',
      errorCode: code,
      endedAtMs: this.now(),
    });
  }

  private clearPendingSwitchTimer(): void {
    if (this.pendingSwitchTimer !== null) {
      clearTimeout(this.pendingSwitchTimer);
      this.pendingSwitchTimer = null;
    }
    this.pendingSwitchTargetEpoch = null;
  }

  private async teardownMedia(): Promise<void> {
    this.stopHeartbeat();
    this.clearPendingSwitchTimer();
    this.latestRotationEpoch = -1;
    this.unsubAdapter?.();
    this.unsubAdapter = null;
    const active = this.adapter;
    this.adapter = null;
    if (active) {
      try {
        await active.disconnect();
      } catch {
        // Ignore disconnect errors on teardown.
      }
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const callId = this.snapshot.callId;
    if (!callId) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.disposed || this.snapshot.phase !== 'active' || this.snapshot.callId !== callId) {
        this.stopHeartbeat();
        return;
      }
      void (async () => {
        try {
          const token = await this.getAccessToken();
          await this.callsApi.heartbeatCall(token, callId);
        } catch {
          // Heartbeat retries on next interval; server TTL cleans up if permanently unreachable.
        }
      })();
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private emitCallEventOnce(
    callId: string,
    conversationId: string,
    callType: CallMediaKind,
    outcome: CallEventOutcome,
    durationMs?: number,
  ): void {
    if (this.emittedCallEvents.has(callId)) return;
    this.emittedCallEvents.add(callId);
    const callEvent: StoredCallEvent =
      durationMs !== undefined
        ? { callId, callType, outcome, durationMs }
        : { callId, callType, outcome };
    void this.onCallEvent?.({ conversationId, callEvent });
  }

  private mapErrorCode(err: unknown): CallErrorCode {
    if (err instanceof CallsApiError) {
      switch (err.code) {
        case 'CALLEE_BUSY':
        case 'CALLER_BUSY':
        case 'NOT_A_MEMBER':
        case 'FORBIDDEN':
        case 'CALL_NOT_FOUND':
        case 'INVALID_STATE':
        case 'CALL_FULL':
        case 'GROUP_CALL_ALREADY_ACTIVE':
        case 'NETWORK':
          return err.code;
        default:
          return 'UNKNOWN';
      }
    }
    if (err instanceof Error) {
      switch (err.message) {
        case 'EPOCH_MISMATCH':
        case 'E2EE_REQUIRED':
          return err.message;
        default:
          break;
      }
    }
    return 'UNKNOWN';
  }

  private updateSnapshot(next: CallSnapshot): void {
    const isLive = (phase: CallSnapshot['phase']) => phase !== 'idle' && phase !== 'ended';
    if (isLive(next.phase) !== isLive(this.snapshot.phase) || next.callId !== this.snapshot.callId) this.attempt += 1;
    this.snapshot = { ...next, localDeviceId: this.deviceId ?? null };
    const copy = this.getSnapshot();
    for (const listener of [...this.listeners]) {
      listener(copy);
    }
  }
}
