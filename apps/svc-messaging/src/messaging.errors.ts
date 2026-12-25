export type MessagingErrorCode =
  | 'INVALID_REQUEST'
  | 'PAYLOAD_TOO_LARGE'
  | 'CONVERSATION_EXISTS'
  | 'CONVERSATION_NOT_FOUND'
  | 'NOT_A_MEMBER'
  | 'USE_GROUPS_API'
  | 'EPOCH_CONFLICT'
  | 'MAILBOX_FULL';

export class MessagingError extends Error {
  constructor(readonly code: MessagingErrorCode) {
    super(code);
  }
}

export type EnvelopeKindString = 'application' | 'commit' | 'welcome';
export type ConversationKindString = 'dm' | 'group';

export const MAX_ID_LENGTH = 128;
/** Upper bound on a single opaque MLS application envelope payload (64 KiB). */
export const MAX_APPLICATION_PAYLOAD_BYTES = 64 * 1024;
/** Backwards-compatible alias for application payload cap (64 KiB). */
export const MAX_PAYLOAD_BYTES = MAX_APPLICATION_PAYLOAD_BYTES;
/** Upper bound on MLS Commit / Welcome payloads (512 KiB, embedded ratchet trees up to 1,280 devices). */
export const MAX_COMMIT_WELCOME_BYTES = 512 * 1024;
/** Maximum number of recipient or member Device entries per call (256 Accounts × 4 Devices + headroom). */
export const MAX_MEMBERS_PER_CALL = 1_280;

export function assertNonEmptyId(value: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new MessagingError('INVALID_REQUEST');
  }
}

export function assertPayload(payload: Buffer, maxBytes: number = MAX_APPLICATION_PAYLOAD_BYTES): void {
  if (!Buffer.isBuffer(payload) || payload.length === 0) {
    throw new MessagingError('INVALID_REQUEST');
  }
  if (payload.length > maxBytes) {
    throw new MessagingError('PAYLOAD_TOO_LARGE');
  }
}
