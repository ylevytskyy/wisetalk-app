/**
 * Codes the edge REST routes answer in `{ statusCode, code }` (apps/edge/src/auth), plus two the client adds:
 * NETWORK (no answer) and UNKNOWN (anything it does not recognise). The server never sends text, so
 * what the person reads is chosen by the UI from the code.
 */
export const API_ERROR_CODES = [
  'RATE_LIMITED',
  'UNSUPPORTED_REGION',
  'INVALID_PHONE',
  'INVALID_FINGERPRINT',
  'PROVIDER_UNAVAILABLE',
  'INVALID_CODE',
  'INVALID_DEVICE',
  'ACCOUNT_EXISTS',
  'PIN_REQUIRED',
  'INVALID_PIN',
  'INVALID_PIN_FORMAT',
  'REGISTRATION_LOCKED',
  'INVALID_REFRESH',
  'INVALID_ENVELOPE',
  'INVALID_SIGNATURE',
  'DEVICE_MISMATCH',
  'POOL_FULL',
  'NO_KEY_PACKAGE',
  'INVALID_REQUEST',
  'BATCH_TOO_LARGE',
  'CONVERSATION_EXISTS',
  'CONVERSATION_NOT_FOUND',
  'NOT_A_MEMBER',
  'EPOCH_CONFLICT',
  'MAILBOX_FULL',
  'UNAUTHENTICATED',
  'NETWORK',
  'UNKNOWN',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

const KNOWN: ReadonlySet<string> = new Set(API_ERROR_CODES);

export const isApiErrorCode = (value: unknown): value is ApiErrorCode => typeof value === 'string' && KNOWN.has(value);

/** A failed call. `status` is the HTTP status, 0 when nothing answered. The message is the code: it never carries server text. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    readonly status: number,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}
