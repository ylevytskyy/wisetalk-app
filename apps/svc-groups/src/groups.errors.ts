export type GroupsErrorCode =
  | 'INVALID_REQUEST'
  | 'GROUP_SIZE_LIMIT'
  | 'GROUP_EXISTS'
  | 'GROUP_NOT_FOUND'
  | 'INVITE_NOT_FOUND'
  | 'NOT_A_MEMBER'
  | 'ADMIN_REQUIRED'
  | 'EPOCH_CONFLICT'
  | 'META_VERSION_CONFLICT'
  | 'GROUP_CLOSED'
  | 'INVITE_REVOKED'
  | 'INVITE_EXPIRED'
  | 'INVITE_EXHAUSTED';

export type GroupRoleString = 'ADMIN' | 'MEMBER';

export const MAX_ID_LENGTH = 128;
export const MAX_GROUP_ACCOUNTS = 256;
export const MAX_GROUP_DEVICES = 1_280;
/** How long a join with an unknown outcome keeps its use of an invite link. Far above the deadline of one call. */
export const INVITE_RESERVATION_TTL_MS = 60_000;
export const MAX_METADATA_BYTES = 64 * 1024;
export const MAX_GROUP_INFO_BYTES = 512 * 1024;
export const MAX_COMMIT_WELCOME_BYTES = 512 * 1024;

export class GroupsError extends Error {
  constructor(public readonly code: GroupsErrorCode) {
    super(code);
    this.name = 'GroupsError';
  }
}

export function assertNonEmptyId(value: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new GroupsError('INVALID_REQUEST');
  }
}

export function assertPayload(buf: Uint8Array | Buffer, maxBytes: number): Buffer {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length === 0 || b.length > maxBytes) {
    throw new GroupsError('INVALID_REQUEST');
  }
  return b;
}
