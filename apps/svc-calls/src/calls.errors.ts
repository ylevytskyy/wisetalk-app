export type CallsErrorCode =
  | 'INVALID_REQUEST'
  | 'NOT_A_MEMBER'
  | 'FORBIDDEN'
  | 'CALL_NOT_FOUND'
  | 'CALLER_BUSY'
  | 'CALLEE_BUSY'
  | 'INVALID_STATE'
  | 'CALL_FULL'
  | 'GROUP_CALL_ALREADY_ACTIVE';

export type CallKindString = 'dm' | 'group';
export type CallTypeString = 'audio' | 'video';
export type CallStateString = 'RINGING' | 'ACTIVE' | 'ENDED';
export type CallEndReasonString = 'completed' | 'declined' | 'cancelled' | 'missed';
/** Why a participant hung up, when it was not a plain hang-up; forwarded on `call.ended`. */
export type CallEndCauseString = 'e2ee_required';

export const DEFAULT_CALL_RING_TIMEOUT_MS = 45_000;
export const DEFAULT_CALL_SWEEP_INTERVAL_MS = 2_000;
export const RING_LOCK_GRACE_MS = 15_000;
export const DEFAULT_ACTIVE_LOCK_TTL_MS = 120_000;
export const MAX_VOIP_TOKEN_TTL_SECONDS = 60;
export const ACTIVE_TOKEN_TTL_SECONDS = 3_600;
export const MAX_GROUP_CALL_PARTICIPANTS = 32;
export const GROUP_VOIP_RING_MAX_ACCOUNTS = 8;
export const MAX_ID_LEN = 128;

export class CallsError extends Error {
  constructor(readonly code: CallsErrorCode) {
    super(code);
    this.name = 'CallsError';
  }
}

export function parseCallEndCause(value: string | undefined): CallEndCauseString | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === 'e2ee_required') return value;
  throw new CallsError('INVALID_REQUEST');
}

export function assertNonEmptyId(value: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LEN) {
    throw new CallsError('INVALID_REQUEST');
  }
}
