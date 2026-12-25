/** The refresh cookie of web clients (ADR 0008); native clients keep the token in the platform secure store and get it in the body. */
export const REFRESH_COOKIE = 'wt_refresh';

const VALUE = /^[A-Za-z0-9_-]{1,512}$/;
/**
 * HttpOnly: page scripts can not read it. Secure: never sent over plain http (browsers still treat http://localhost as secure).
 * SameSite=Strict: no cross-site request carries it. Path: only the auth routes receive it, not every API call.
 * The flags are fixed, not derived from the request, so a TLS-terminating proxy in front of edge can not weaken them.
 */
const ATTRIBUTES = ['Path=/v1/auth', 'HttpOnly', 'Secure', 'SameSite=Strict'];

/** Set-Cookie value that stores `token` until `expiresAtSeconds` (unix). */
export function refreshCookie(token: string, expiresAtSeconds: number, nowMs: number = Date.now()): string {
  // Tokens are base64url; anything else could smuggle attributes or a second cookie into the header.
  if (!VALUE.test(token)) throw new Error('refresh token is not cookie-safe');
  const maxAge = Math.max(0, Math.floor(expiresAtSeconds - nowMs / 1000));
  return [`${REFRESH_COOKIE}=${token}`, `Max-Age=${maxAge}`, ...ATTRIBUTES].join('; ');
}

/** Set-Cookie value that removes the cookie. */
export function clearRefreshCookie(): string {
  return [`${REFRESH_COOKIE}=`, 'Max-Age=0', ...ATTRIBUTES].join('; ');
}

/** The refresh token from a Cookie request header. */
export function readRefreshCookie(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === REFRESH_COOKIE) {
      const value = part.slice(eq + 1).trim();
      return value === '' ? undefined : value;
    }
  }
  return undefined;
}

/** Web clients send `X-Client-Type: web`; everything else is treated as native. */
export function isWebClient(header: string | undefined): boolean {
  return header?.toLowerCase() === 'web';
}
