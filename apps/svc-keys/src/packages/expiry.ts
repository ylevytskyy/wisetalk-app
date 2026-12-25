/** A published package is good for 30 days (Global constraints: KeyPackages). */
export const KEY_PACKAGE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const expiryFor = (publishedAtMs: number): Date => new Date(publishedAtMs + KEY_PACKAGE_TTL_MS);
