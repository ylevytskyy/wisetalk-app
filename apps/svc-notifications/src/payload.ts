import { NotificationsError, type VoipCallTypeString, type VoipPushKindString } from './notifications.errors';

/**
 * Zero-plaintext VoIP push payload schema (ADR 0012).
 * Carries strictly opaque IDs and short-lived ring-window LiveKit credentials —
 * never caller name, phone number, handle, or notification text.
 */
export interface VoipPushPayload {
  type: 'callInvite' | 'callEnded';
  callId: string;
  conversationId: string;
  callType: VoipCallTypeString;
  roomName?: string;
  livekitUrl?: string;
  livekitToken?: string;
  mlsEpoch?: number;
  expiresAtMs: number;
}

/**
 * Zero-plaintext alert/data push payload for large-group calls (> 8 Accounts, ADR 0014).
 * Carries strictly opaque IDs and call metadata — never group title or member names.
 */
export interface GroupCallAlertPushPayload {
  type: 'groupCallStarted';
  callId: string;
  conversationId: string;
  callType: VoipCallTypeString;
  startedAtMs: number;
}

export type PushPayload = VoipPushPayload | GroupCallAlertPushPayload;

/** What the phone shows until the app is unlocked: names never travel in a push (ADR 0012). */
const GENERIC_CALLER_LABEL = 'WiseTalk Call';

/**
 * The incoming-call event `expo-callkit-telecom` parses on both platforms. Apple gets it under
 * `incomingCall` in the push body, Google as a JSON string in the `incomingCall` data field.
 * Everything the app needs to answer travels in `metadata`, which the library hands over untouched.
 */
export interface IncomingCallPushEvent {
  /** Same for every copy of one call, so a repeated push does not ring twice. */
  eventId: string;
  serverCallId: string;
  hasVideo: boolean;
  caller: { id: string; displayName: string };
  metadata: Omit<VoipPushPayload, 'type'>;
}

export function toIncomingCallPushEvent(payload: VoipPushPayload): IncomingCallPushEvent {
  const { type: _type, ...metadata } = payload;
  return {
    eventId: payload.callId,
    serverCallId: payload.callId,
    hasVideo: payload.callType === 'video',
    caller: { id: payload.conversationId, displayName: GENERIC_CALLER_LABEL },
    metadata,
  };
}

export interface BuildGroupCallAlertPushPayloadInput {
  callId: string;
  conversationId: string;
  callType: VoipCallTypeString;
  startedAtMs: number;
}

export interface BuildVoipPushPayloadInput {
  kind: VoipPushKindString;
  callId: string;
  conversationId: string;
  callType: VoipCallTypeString;
  roomName?: string;
  livekitUrl?: string;
  livekitToken?: string;
  mlsEpoch?: number;
  expiresAtMs: number;
}

/** Lowercased PII / notification-text field names explicitly rejected to prevent accidental leaks. */
const FORBIDDEN_PLAINTEXT_FIELDS = new Set([
  'callername',
  'displayname',
  'name',
  'phone',
  'phonenumber',
  'callerphone',
  'handle',
  'sendername',
  'senderphone',
  'avatar',
  'title',
  'body',
  'alert',
  'message',
  'text',
  'subtitle',
]);

const MAX_ID_LENGTH = 256;
const MAX_TOKEN_LENGTH = 8192;

function isNonEmptyString(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLen;
}

/**
 * Validates and constructs a strictly allowlisted zero-plaintext VoIP push payload.
 * Rejects any forbidden PII keys with `PLAINTEXT_FIELD_REJECTED` and drops any other unknown keys.
 */
export function buildVoipPushPayload(input: BuildVoipPushPayloadInput): VoipPushPayload {
  if (typeof input !== 'object' || input === null) {
    throw new NotificationsError('INVALID_REQUEST');
  }

  for (const key of Object.keys(input as unknown as Record<string, unknown>)) {
    if (FORBIDDEN_PLAINTEXT_FIELDS.has(key.toLowerCase())) {
      throw new NotificationsError('PLAINTEXT_FIELD_REJECTED');
    }
  }

  if (input.kind !== 'invite' && input.kind !== 'cancel') {
    throw new NotificationsError('INVALID_REQUEST');
  }
  if (!isNonEmptyString(input.callId, MAX_ID_LENGTH) || !isNonEmptyString(input.conversationId, MAX_ID_LENGTH)) {
    throw new NotificationsError('INVALID_REQUEST');
  }
  if (input.callType !== 'audio' && input.callType !== 'video') {
    throw new NotificationsError('INVALID_REQUEST');
  }
  if (typeof input.expiresAtMs !== 'number' || !Number.isSafeInteger(input.expiresAtMs) || input.expiresAtMs <= 0) {
    throw new NotificationsError('INVALID_REQUEST');
  }

  const payload: VoipPushPayload = {
    type: input.kind === 'invite' ? 'callInvite' : 'callEnded',
    callId: input.callId,
    conversationId: input.conversationId,
    callType: input.callType,
    expiresAtMs: input.expiresAtMs,
  };

  if (isNonEmptyString(input.roomName, MAX_ID_LENGTH)) {
    payload.roomName = input.roomName;
  }
  if (isNonEmptyString(input.livekitUrl, 2048)) {
    payload.livekitUrl = input.livekitUrl;
  }
  if (isNonEmptyString(input.livekitToken, MAX_TOKEN_LENGTH)) {
    payload.livekitToken = input.livekitToken;
  }
  if (typeof input.mlsEpoch === 'number' && Number.isSafeInteger(input.mlsEpoch) && input.mlsEpoch >= 0) {
    payload.mlsEpoch = input.mlsEpoch;
  }

  return payload;
}

/**
 * Validates and constructs a strictly allowlisted zero-plaintext group-call alert push payload.
 * Rejects any forbidden PII keys with `PLAINTEXT_FIELD_REJECTED` and drops any other unknown keys.
 */
export function buildGroupCallAlertPushPayload(
  input: BuildGroupCallAlertPushPayloadInput,
): GroupCallAlertPushPayload {
  if (typeof input !== 'object' || input === null) {
    throw new NotificationsError('INVALID_REQUEST');
  }

  for (const key of Object.keys(input as unknown as Record<string, unknown>)) {
    if (FORBIDDEN_PLAINTEXT_FIELDS.has(key.toLowerCase())) {
      throw new NotificationsError('PLAINTEXT_FIELD_REJECTED');
    }
  }

  if (!isNonEmptyString(input.callId, MAX_ID_LENGTH) || !isNonEmptyString(input.conversationId, MAX_ID_LENGTH)) {
    throw new NotificationsError('INVALID_REQUEST');
  }
  if (input.callType !== 'audio' && input.callType !== 'video') {
    throw new NotificationsError('INVALID_REQUEST');
  }
  if (typeof input.startedAtMs !== 'number' || !Number.isSafeInteger(input.startedAtMs) || input.startedAtMs <= 0) {
    throw new NotificationsError('INVALID_REQUEST');
  }

  return {
    type: 'groupCallStarted',
    callId: input.callId,
    conversationId: input.conversationId,
    callType: input.callType,
    startedAtMs: input.startedAtMs,
  };
}
