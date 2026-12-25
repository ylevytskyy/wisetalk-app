import type {
  CallEventOutcome,
  CallEventType,
  GroupRole,
  GroupSystemEventKind,
  StoredCallEvent,
  StoredGroupSystemEvent,
} from '@wisetalk/client-store';
import { parseMediaPointer, type MediaPointer } from './media/payload';

export interface TextPayload {
  type: 'text';
  messageId: string;
  body: string;
  sentAt: number;
  /** Optional sender Account ID inside the E2EE payload so receivers learn peerAccountId without server metadata. */
  senderAccountId?: string;
  /** Sender's profile name, shared only inside the E2EE payload. */
  senderName?: string;
}

export interface MediaPayload {
  type: 'media';
  messageId: string;
  media: MediaPointer;
  caption?: string;
  sentAt: number;
  /** Optional sender Account ID inside the E2EE payload so receivers learn peerAccountId without server metadata. */
  senderAccountId?: string;
  /** Sender's profile name, shared only inside the E2EE payload. */
  senderName?: string;
}

export interface ReceiptPayload {
  type: 'receipt';
  kind: 'delivered' | 'read';
  messageIds: string[];
}

export interface TypingPayload {
  type: 'typing';
  state: 'typing' | 'stopped';
}

export interface CallEventPayload {
  type: 'call_event';
  messageId: string;
  callEvent: StoredCallEvent;
  sentAt: number;
  senderAccountId?: string;
}

export interface GroupMetaKeyPayload {
  type: 'group_meta_key';
  /** 64-char lowercase hex encoding of the 32-byte `groupMetaKey`. */
  groupMetaKeyHex: string;
  metaVersion: number;
  senderAccountId?: string;
}

export interface GroupSystemPayload {
  type: 'group_system';
  messageId: string;
  systemEvent: StoredGroupSystemEvent;
  sentAt: number;
  senderAccountId?: string;
}

export interface SelfReadSyncPayload {
  type: 'self_read_sync';
  messageIds: string[];
  senderAccountId: string;
}

export interface ProfilePayload {
  type: 'profile';
  senderAccountId: string;
  name: string;
}

export const MAX_PROFILE_NAME_LENGTH = 40;
const CONTROL_CHARS = /\p{Cc}/u;

/** Trimmed profile name when it is 1-40 characters without control characters, else null. */
export function normalizeProfileName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim();
  if (name.length === 0 || [...name].length > MAX_PROFILE_NAME_LENGTH) return null;
  if (CONTROL_CHARS.test(name)) return null;
  return name;
}

function senderNameField(raw: unknown): { senderName?: string } {
  const name = normalizeProfileName(raw);
  return name === null ? {} : { senderName: name };
}

export type ChatPayload =
  | TextPayload
  | MediaPayload
  | ReceiptPayload
  | TypingPayload
  | CallEventPayload
  | GroupMetaKeyPayload
  | GroupSystemPayload
  | SelfReadSyncPayload
  | ProfilePayload;

const CALL_TYPES = new Set<CallEventType>(['audio', 'video']);
const CALL_OUTCOMES = new Set<CallEventOutcome>(['completed', 'missed', 'declined', 'cancelled', 'busy']);
const GROUP_SYSTEM_KINDS = new Set<GroupSystemEventKind>([
  'created',
  'members_added',
  'member_removed',
  'member_left',
  'member_joined_via_invite',
  'role_changed',
  'metadata_updated',
  'invite_revoked',
]);
const GROUP_ROLES = new Set<GroupRole>(['ADMIN', 'MEMBER']);
const HEX_64 = /^[0-9a-f]{64}$/i;

function parseGroupSystemEvent(raw: unknown): StoredGroupSystemEvent | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  if (typeof e['kind'] !== 'string' || !GROUP_SYSTEM_KINDS.has(e['kind'] as GroupSystemEventKind)) {
    return null;
  }
  if (typeof e['actorAccountId'] !== 'string' || e['actorAccountId'].length === 0) {
    return null;
  }
  if (
    e['targetAccountIds'] !== undefined &&
    (!Array.isArray(e['targetAccountIds']) ||
      !e['targetAccountIds'].every((id) => typeof id === 'string' && id.length > 0))
  ) {
    return null;
  }
  if (e['newRole'] !== undefined && (typeof e['newRole'] !== 'string' || !GROUP_ROLES.has(e['newRole'] as GroupRole))) {
    return null;
  }
  if (e['newTitle'] !== undefined && typeof e['newTitle'] !== 'string') {
    return null;
  }
  return {
    kind: e['kind'] as GroupSystemEventKind,
    actorAccountId: e['actorAccountId'],
    ...(Array.isArray(e['targetAccountIds']) ? { targetAccountIds: e['targetAccountIds'] as string[] } : {}),
    ...(typeof e['newRole'] === 'string' ? { newRole: e['newRole'] as GroupRole } : {}),
    ...(typeof e['newTitle'] === 'string' ? { newTitle: e['newTitle'] } : {}),
  };
}

function parseCallEvent(raw: unknown): StoredCallEvent | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  if (typeof e['callId'] !== 'string' || e['callId'].length === 0) return null;
  if (typeof e['callType'] !== 'string' || !CALL_TYPES.has(e['callType'] as CallEventType)) return null;
  if (typeof e['outcome'] !== 'string' || !CALL_OUTCOMES.has(e['outcome'] as CallEventOutcome)) return null;
  if (e['durationMs'] !== undefined && (typeof e['durationMs'] !== 'number' || !Number.isFinite(e['durationMs']) || e['durationMs'] < 0)) {
    return null;
  }
  return {
    callId: e['callId'],
    callType: e['callType'] as CallEventType,
    outcome: e['outcome'] as CallEventOutcome,
    ...(typeof e['durationMs'] === 'number' ? { durationMs: e['durationMs'] } : {}),
  };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeChatPayload(payload: ChatPayload): Uint8Array {
  return encoder.encode(JSON.stringify(payload));
}

export function decodeChatPayload(bytes: Uint8Array): ChatPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const p = parsed as Record<string, unknown>;

  switch (p['type']) {
    case 'text':
      if (
        typeof p['messageId'] !== 'string' ||
        p['messageId'].length === 0 ||
        typeof p['body'] !== 'string' ||
        typeof p['sentAt'] !== 'number' ||
        !Number.isFinite(p['sentAt'])
      ) {
        return null;
      }
      return {
        type: 'text',
        messageId: p['messageId'],
        body: p['body'],
        sentAt: p['sentAt'],
        ...(typeof p['senderAccountId'] === 'string' && p['senderAccountId'].length > 0
          ? { senderAccountId: p['senderAccountId'] }
          : {}),
        ...senderNameField(p['senderName']),
      };

    case 'media': {
      if (
        typeof p['messageId'] !== 'string' ||
        p['messageId'].length === 0 ||
        typeof p['sentAt'] !== 'number' ||
        !Number.isFinite(p['sentAt'])
      ) {
        return null;
      }
      if (p['caption'] !== undefined && typeof p['caption'] !== 'string') {
        return null;
      }
      const media = parseMediaPointer(p['media']);
      if (media === null) return null;
      return {
        type: 'media',
        messageId: p['messageId'],
        media,
        sentAt: p['sentAt'],
        ...(typeof p['caption'] === 'string' && p['caption'].length > 0 ? { caption: p['caption'] } : {}),
        ...(typeof p['senderAccountId'] === 'string' && p['senderAccountId'].length > 0
          ? { senderAccountId: p['senderAccountId'] }
          : {}),
        ...senderNameField(p['senderName']),
      };
    }

    case 'receipt':
      if (
        (p['kind'] !== 'delivered' && p['kind'] !== 'read') ||
        !Array.isArray(p['messageIds']) ||
        p['messageIds'].length === 0 ||
        !p['messageIds'].every((id) => typeof id === 'string' && id.length > 0)
      ) {
        return null;
      }
      return {
        type: 'receipt',
        kind: p['kind'],
        messageIds: p['messageIds'],
      };

    case 'typing':
      if (p['state'] !== 'typing' && p['state'] !== 'stopped') return null;
      return {
        type: 'typing',
        state: p['state'],
      };

    case 'call_event': {
      if (
        typeof p['messageId'] !== 'string' ||
        p['messageId'].length === 0 ||
        typeof p['sentAt'] !== 'number' ||
        !Number.isFinite(p['sentAt'])
      ) {
        return null;
      }
      const callEvent = parseCallEvent(p['callEvent']);
      if (callEvent === null) return null;
      return {
        type: 'call_event',
        messageId: p['messageId'],
        callEvent,
        sentAt: p['sentAt'],
        ...(typeof p['senderAccountId'] === 'string' && p['senderAccountId'].length > 0
          ? { senderAccountId: p['senderAccountId'] }
          : {}),
      };
    }

    case 'group_meta_key': {
      if (
        typeof p['groupMetaKeyHex'] !== 'string' ||
        !HEX_64.test(p['groupMetaKeyHex']) ||
        typeof p['metaVersion'] !== 'number' ||
        !Number.isSafeInteger(p['metaVersion']) ||
        p['metaVersion'] < 1
      ) {
        return null;
      }
      return {
        type: 'group_meta_key',
        groupMetaKeyHex: p['groupMetaKeyHex'].toLowerCase(),
        metaVersion: p['metaVersion'],
        ...(typeof p['senderAccountId'] === 'string' && p['senderAccountId'].length > 0
          ? { senderAccountId: p['senderAccountId'] }
          : {}),
      };
    }

    case 'group_system': {
      if (
        typeof p['messageId'] !== 'string' ||
        p['messageId'].length === 0 ||
        typeof p['sentAt'] !== 'number' ||
        !Number.isFinite(p['sentAt'])
      ) {
        return null;
      }
      const systemEvent = parseGroupSystemEvent(p['systemEvent']);
      if (systemEvent === null) return null;
      return {
        type: 'group_system',
        messageId: p['messageId'],
        systemEvent,
        sentAt: p['sentAt'],
        ...(typeof p['senderAccountId'] === 'string' && p['senderAccountId'].length > 0
          ? { senderAccountId: p['senderAccountId'] }
          : {}),
      };
    }

    case 'self_read_sync': {
      if (
        typeof p['senderAccountId'] !== 'string' ||
        p['senderAccountId'].length === 0 ||
        !Array.isArray(p['messageIds']) ||
        !p['messageIds'].every((id) => typeof id === 'string' && id.length > 0)
      ) {
        return null;
      }
      return {
        type: 'self_read_sync',
        senderAccountId: p['senderAccountId'],
        messageIds: p['messageIds'],
      };
    }

    case 'profile': {
      const name = normalizeProfileName(p['name']);
      if (name === null || typeof p['senderAccountId'] !== 'string' || p['senderAccountId'].length === 0) {
        return null;
      }
      return { type: 'profile', senderAccountId: p['senderAccountId'], name };
    }

    default:
      return null;
  }
}
