import { ApiError, type ApiErrorCode } from '@wisetalk/client-api';

export type ErrorKey = ApiErrorCode | 'PIN_MISMATCH';

/** The code a failure carries; anything that is not an ApiError is UNKNOWN. */
export function errorKeyOf(err: unknown): ErrorKey {
  return err instanceof ApiError ? err.code : 'UNKNOWN';
}
