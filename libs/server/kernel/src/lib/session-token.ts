import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

/**
 * User-session access tokens (ADR 0008): EdDSA JWTs minted by svc-identity and checked locally by edge. They use their own
 * key pair (SESSION_*), never the INTERNAL_AUTH_* keys of service-to-service calls, so a token of one kind can not pass as the
 * other (different keys, `typ` and claims).
 */
export const ACCESS_TOKEN_TTL_SECONDS = 900;
const TOKEN_TYPE = 'at+jwt';
const ISSUER = 'svc-identity';

export interface SessionSigningKey {
  kid: string;
  privateKeyPem: string;
}

export interface AccessIdentity {
  accountId: string;
  deviceId: string;
}

export interface AccessClaims extends AccessIdentity {
  /** Unix seconds. */
  exp: number;
}

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function createAccessTokenSigner(key: SessionSigningKey): (id: AccessIdentity, nowMs?: number) => { token: string; expiresAt: number } {
  const privateKey: KeyObject = createPrivateKey(key.privateKeyPem);
  return (id, nowMs = Date.now()) => {
    const iat = Math.floor(nowMs / 1000);
    const exp = iat + ACCESS_TOKEN_TTL_SECONDS;
    const data = `${b64({ alg: 'EdDSA', typ: TOKEN_TYPE, kid: key.kid })}.${b64({ iss: ISSUER, sub: id.accountId, did: id.deviceId, iat, exp })}`;
    return { token: `${data}.${sign(null, Buffer.from(data), privateKey).toString('base64url')}`, expiresAt: exp };
  };
}

/**
 * Checks an access token against the public keys of the issuer, addressed by `kid`. Returns the claims, or undefined for
 * anything wrong (bad shape, unknown kid, wrong algorithm or type, bad signature, expired, lifetime over the cap): the
 * caller answers 401 and learns nothing about which check failed.
 */
export function createAccessTokenVerifier(publicKeysPem: Record<string, string>): (token: string, nowMs?: number) => AccessClaims | undefined {
  const keys = new Map(Object.entries(publicKeysPem).map(([kid, pem]) => [kid, createPublicKey(pem)]));
  return (token, nowMs = Date.now()) => {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3) return undefined;
    const [h, p, s] = parts as [string, string, string];
    const header = parseJson(h);
    const claims = parseJson(p);
    if (header === undefined || claims === undefined) return undefined;
    if (header['alg'] !== 'EdDSA' || header['typ'] !== TOKEN_TYPE || typeof header['kid'] !== 'string') return undefined;
    const key = keys.get(header['kid']);
    if (key === undefined || !verify(null, Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) return undefined;
    const { iss, sub, did, iat, exp } = claims;
    if (iss !== ISSUER || typeof sub !== 'string' || typeof did !== 'string' || typeof iat !== 'number' || typeof exp !== 'number') return undefined;
    const nowSec = nowMs / 1000;
    if (exp <= iat || exp - iat > ACCESS_TOKEN_TTL_SECONDS || exp <= nowSec) return undefined;
    return { accountId: sub, deviceId: did, exp };
  };
}

function parseJson(part: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString());
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // falls through
  }
  return undefined;
}
