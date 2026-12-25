/** Custom WebSocket close code sent by `apps/realtime` when the access JWT is invalid or expired. */
export const WS_CLOSE_UNAUTHORIZED = 4401;

export type RealtimeEnvelopeKind = 'application' | 'commit' | 'welcome';
export type PresenceStatus = 'online' | 'offline' | 'hidden';
export type CallType = 'audio' | 'video';
export type CallEndReason = 'completed' | 'declined' | 'cancelled' | 'missed';
/** Why a participant ended the call, when it was not a plain hang-up. */
export type CallEndCause = 'e2ee_required';

// --- Client -> Server frames (matches apps/realtime/src/ws/gateway.ts) ---

export interface AuthFrame {
  type: 'auth';
  token: string;
}

export interface AuthRefreshFrame {
  type: 'auth.refresh';
  token: string;
}

export interface EnvelopeAckFrame {
  type: 'envelope.ack';
  envelopeIds: string[];
}

export interface TypingSendFrame {
  type: 'typing.send';
  conversationId: string;
  recipientDeviceIds: string[];
  /** Base64-encoded E2EE MLS ciphertext. */
  payload: string;
}

export interface PresenceSubscribeFrame {
  type: 'presence.subscribe';
  accountIds: string[];
}

export type ClientFrame =
  | AuthFrame
  | AuthRefreshFrame
  | EnvelopeAckFrame
  | TypingSendFrame
  | PresenceSubscribeFrame;

// --- Server -> Client frames ---

export interface AuthOkFrame {
  type: 'auth.ok';
  accountId: string;
  deviceId: string;
  /** Access JWT expiration (Unix epoch seconds). */
  expiresAt: number;
}

export interface AuthRevokedFrame {
  type: 'auth.revoked';
  reason: string;
}

export interface DeviceLinkedFrame {
  type: 'device.linked';
  deviceId: string;
  slot: number;
  name: string;
}

export interface DeviceHistoryReadyFrame {
  type: 'device.history_ready';
  sessionId: string;
  primaryDeviceId: string;
}

export interface DeviceRevokedFrame {
  type: 'device.revoked';
  deviceId: string;
}

export type DeviceServerFrame = DeviceLinkedFrame | DeviceHistoryReadyFrame | DeviceRevokedFrame;

export interface EnvelopeDeliverFrame {
  type: 'envelope.deliver';
  seq: number;
  envelopeId: string;
  conversationId: string;
  senderDeviceId: string;
  kind: RealtimeEnvelopeKind;
  /** Base64-encoded MLS ciphertext / Welcome / Commit bytes. */
  payload: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface EnvelopeAckOkFrame {
  type: 'envelope.ack.ok';
  envelopeIds: string[];
  deletedCount: number;
}

export interface TypingDeliverFrame {
  type: 'typing.deliver';
  conversationId: string;
  senderDeviceId: string;
  /** Base64-encoded E2EE MLS ciphertext. */
  payload: string;
  sentAtMs: number;
}

export interface PresenceUpdateFrame {
  type: 'presence.update';
  accountId: string;
  status: PresenceStatus;
  /** Coarse 5-minute floor-bucketed Unix epoch seconds; only set when status is `offline`. */
  lastSeen?: number;
}

export interface ErrorFrame {
  type: 'error';
  code: string;
}

export type CallKind = 'dm' | 'group';

export interface CallInviteFrame {
  type: 'call.invite';
  callId: string;
  conversationId: string;
  callerDeviceId: string;
  callerAccountId: string;
  callType: CallType;
  callKind?: CallKind;
  roomName: string;
  livekitUrl: string;
  livekitToken: string;
  mlsEpoch: number;
  expiresAtMs: number;
}

export interface CallRingingFrame {
  type: 'call.ringing';
  callId: string;
  calleeDeviceId: string;
}

export interface CallAcceptedFrame {
  type: 'call.accepted';
  callId: string;
  calleeDeviceId: string;
  calleeAccountId: string;
}

export interface CallEndedFrame {
  type: 'call.ended';
  callId: string;
  reason: CallEndReason;
  conversationId?: string;
  cause?: CallEndCause;
}

export interface CallStartedFrame {
  type: 'call.started';
  callId: string;
  conversationId: string;
  callType: CallType;
  startedAtMs: number;
  participantCount: number;
}

export interface CallParticipantJoinedFrame {
  type: 'call.participant_joined';
  callId: string;
  conversationId: string;
  accountId: string;
  deviceId: string;
  joinedAtMs: number;
  participantCount: number;
}

export interface CallParticipantLeftFrame {
  type: 'call.participant_left';
  callId: string;
  conversationId: string;
  accountId: string;
  deviceId: string;
  reason?: string;
  participantCount: number;
}

export type CallServerFrame =
  | CallInviteFrame
  | CallRingingFrame
  | CallAcceptedFrame
  | CallEndedFrame
  | CallStartedFrame
  | CallParticipantJoinedFrame
  | CallParticipantLeftFrame;

export type ServerFrame =
  | AuthOkFrame
  | AuthRevokedFrame
  | DeviceServerFrame
  | EnvelopeDeliverFrame
  | EnvelopeAckOkFrame
  | TypingDeliverFrame
  | PresenceUpdateFrame
  | CallServerFrame
  | ErrorFrame;

function isEnvelopeKind(value: unknown): value is RealtimeEnvelopeKind {
  return value === 'application' || value === 'commit' || value === 'welcome';
}

function isPresenceStatus(value: unknown): value is PresenceStatus {
  return value === 'online' || value === 'offline' || value === 'hidden';
}

function isCallKind(value: unknown): value is CallKind {
  return value === 'dm' || value === 'group';
}

function isCallType(value: unknown): value is CallType {
  return value === 'audio' || value === 'video';
}

function isCallEndReason(value: unknown): value is CallEndReason {
  return value === 'completed' || value === 'declined' || value === 'cancelled' || value === 'missed';
}

/** Validates and parses a JSON server frame; returns `null` for malformed or unknown frames. */
export function parseServerFrame(raw: string): ServerFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const f = parsed as Record<string, unknown>;

  switch (f['type']) {
    case 'auth.ok':
      if (typeof f['accountId'] !== 'string' || typeof f['deviceId'] !== 'string' || typeof f['expiresAt'] !== 'number') {
        return null;
      }
      return { type: 'auth.ok', accountId: f['accountId'], deviceId: f['deviceId'], expiresAt: f['expiresAt'] };

    case 'auth.revoked':
      if (typeof f['reason'] !== 'string' || f['reason'].length === 0) return null;
      return { type: 'auth.revoked', reason: f['reason'] };

    case 'device.linked':
      if (typeof f['deviceId'] !== 'string' || typeof f['slot'] !== 'number' || typeof f['name'] !== 'string') {
        return null;
      }
      return { type: 'device.linked', deviceId: f['deviceId'], slot: f['slot'], name: f['name'] };

    case 'device.history_ready':
      if (typeof f['sessionId'] !== 'string' || typeof f['primaryDeviceId'] !== 'string') return null;
      return { type: 'device.history_ready', sessionId: f['sessionId'], primaryDeviceId: f['primaryDeviceId'] };

    case 'device.revoked':
      if (typeof f['deviceId'] !== 'string') return null;
      return { type: 'device.revoked', deviceId: f['deviceId'] };

    case 'envelope.deliver':
      if (
        typeof f['seq'] !== 'number' ||
        typeof f['envelopeId'] !== 'string' ||
        typeof f['conversationId'] !== 'string' ||
        typeof f['senderDeviceId'] !== 'string' ||
        !isEnvelopeKind(f['kind']) ||
        typeof f['payload'] !== 'string' ||
        typeof f['createdAtMs'] !== 'number' ||
        typeof f['expiresAtMs'] !== 'number'
      ) {
        return null;
      }
      return {
        type: 'envelope.deliver',
        seq: f['seq'],
        envelopeId: f['envelopeId'],
        conversationId: f['conversationId'],
        senderDeviceId: f['senderDeviceId'],
        kind: f['kind'],
        payload: f['payload'],
        createdAtMs: f['createdAtMs'],
        expiresAtMs: f['expiresAtMs'],
      };

    case 'envelope.ack.ok':
      if (
        !Array.isArray(f['envelopeIds']) ||
        !f['envelopeIds'].every((id) => typeof id === 'string') ||
        typeof f['deletedCount'] !== 'number'
      ) {
        return null;
      }
      return {
        type: 'envelope.ack.ok',
        envelopeIds: f['envelopeIds'],
        deletedCount: f['deletedCount'],
      };

    case 'typing.deliver':
      if (
        typeof f['conversationId'] !== 'string' ||
        typeof f['senderDeviceId'] !== 'string' ||
        typeof f['payload'] !== 'string' ||
        typeof f['sentAtMs'] !== 'number'
      ) {
        return null;
      }
      return {
        type: 'typing.deliver',
        conversationId: f['conversationId'],
        senderDeviceId: f['senderDeviceId'],
        payload: f['payload'],
        sentAtMs: f['sentAtMs'],
      };

    case 'presence.update': {
      if (typeof f['accountId'] !== 'string' || !isPresenceStatus(f['status'])) return null;
      const lastSeen = typeof f['lastSeen'] === 'number' ? f['lastSeen'] : undefined;
      return lastSeen === undefined
        ? { type: 'presence.update', accountId: f['accountId'], status: f['status'] }
        : { type: 'presence.update', accountId: f['accountId'], status: f['status'], lastSeen };
    }

    case 'call.invite': {
      if (
        typeof f['callId'] !== 'string' ||
        typeof f['conversationId'] !== 'string' ||
        typeof f['callerDeviceId'] !== 'string' ||
        typeof f['callerAccountId'] !== 'string' ||
        !isCallType(f['callType']) ||
        typeof f['roomName'] !== 'string' ||
        typeof f['livekitUrl'] !== 'string' ||
        typeof f['livekitToken'] !== 'string' ||
        typeof f['mlsEpoch'] !== 'number' ||
        typeof f['expiresAtMs'] !== 'number'
      ) {
        return null;
      }
      const callKind = isCallKind(f['callKind']) ? f['callKind'] : undefined;
      return {
        type: 'call.invite',
        callId: f['callId'],
        conversationId: f['conversationId'],
        callerDeviceId: f['callerDeviceId'],
        callerAccountId: f['callerAccountId'],
        callType: f['callType'],
        ...(callKind === undefined ? {} : { callKind }),
        roomName: f['roomName'],
        livekitUrl: f['livekitUrl'],
        livekitToken: f['livekitToken'],
        mlsEpoch: f['mlsEpoch'],
        expiresAtMs: f['expiresAtMs'],
      };
    }

    case 'call.ringing':
      if (typeof f['callId'] !== 'string' || typeof f['calleeDeviceId'] !== 'string') return null;
      return { type: 'call.ringing', callId: f['callId'], calleeDeviceId: f['calleeDeviceId'] };

    case 'call.accepted':
      if (
        typeof f['callId'] !== 'string' ||
        typeof f['calleeDeviceId'] !== 'string' ||
        typeof f['calleeAccountId'] !== 'string'
      ) {
        return null;
      }
      return {
        type: 'call.accepted',
        callId: f['callId'],
        calleeDeviceId: f['calleeDeviceId'],
        calleeAccountId: f['calleeAccountId'],
      };

    case 'call.ended': {
      if (typeof f['callId'] !== 'string' || !isCallEndReason(f['reason'])) return null;
      const conversationId = typeof f['conversationId'] === 'string' ? f['conversationId'] : undefined;
      const cause: CallEndCause | undefined = f['cause'] === 'e2ee_required' ? 'e2ee_required' : undefined;
      return {
        type: 'call.ended',
        callId: f['callId'],
        reason: f['reason'],
        ...(conversationId === undefined ? {} : { conversationId }),
        ...(cause === undefined ? {} : { cause }),
      };
    }

    case 'call.started':
      if (
        typeof f['callId'] !== 'string' ||
        typeof f['conversationId'] !== 'string' ||
        !isCallType(f['callType']) ||
        typeof f['startedAtMs'] !== 'number' ||
        typeof f['participantCount'] !== 'number'
      ) {
        return null;
      }
      return {
        type: 'call.started',
        callId: f['callId'],
        conversationId: f['conversationId'],
        callType: f['callType'],
        startedAtMs: f['startedAtMs'],
        participantCount: f['participantCount'],
      };

    case 'call.participant_joined':
      if (
        typeof f['callId'] !== 'string' ||
        typeof f['conversationId'] !== 'string' ||
        typeof f['accountId'] !== 'string' ||
        typeof f['deviceId'] !== 'string' ||
        typeof f['joinedAtMs'] !== 'number' ||
        typeof f['participantCount'] !== 'number'
      ) {
        return null;
      }
      return {
        type: 'call.participant_joined',
        callId: f['callId'],
        conversationId: f['conversationId'],
        accountId: f['accountId'],
        deviceId: f['deviceId'],
        joinedAtMs: f['joinedAtMs'],
        participantCount: f['participantCount'],
      };

    case 'call.participant_left': {
      if (
        typeof f['callId'] !== 'string' ||
        typeof f['conversationId'] !== 'string' ||
        typeof f['accountId'] !== 'string' ||
        typeof f['deviceId'] !== 'string' ||
        typeof f['participantCount'] !== 'number'
      ) {
        return null;
      }
      const reason = typeof f['reason'] === 'string' ? f['reason'] : undefined;
      return {
        type: 'call.participant_left',
        callId: f['callId'],
        conversationId: f['conversationId'],
        accountId: f['accountId'],
        deviceId: f['deviceId'],
        ...(reason === undefined ? {} : { reason }),
        participantCount: f['participantCount'],
      };
    }

    case 'error':
      if (typeof f['code'] !== 'string') return null;
      return { type: 'error', code: f['code'] };

    default:
      return null;
  }
}
