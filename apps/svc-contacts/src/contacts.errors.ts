export type ContactsErrorCode = 'INVALID_REQUEST' | 'BATCH_TOO_LARGE' | 'RATE_LIMITED';

export class ContactsError extends Error {
  constructor(readonly code: ContactsErrorCode) {
    super(code);
  }
}
