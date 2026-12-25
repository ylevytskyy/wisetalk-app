import { createHash, randomBytes } from 'node:crypto';

/** A refresh token lives 30 days from the moment it is issued; every rotation issues a fresh one (sliding window). */
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 256 random bits, base64url: opaque to the client. */
export function newRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * What the database keeps. The token carries 256 random bits, so a plain SHA-256 can not be brute-forced and, unlike a
 * password hash, can be looked up by equality.
 */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
