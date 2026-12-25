import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { status, type Metadata } from '@grpc/grpc-js';
import { GrpcError } from './server';

export interface InternalAuthConfig {
  /** Name of the calling service, carried as `iss`. */
  issuer: string;
  /** Key id placed in the token header; verifiers look the public key up by it. */
  kid: string;
  /** PKCS8 PEM Ed25519 private key; omit on verify-only services. */
  privateKeyPem?: string;
  /** SPKI PEM Ed25519 public keys by `kid` (several during rotation). */
  publicKeysPem: Record<string, string>;
}

/** Internal tokens are minted per call and live this long. */
const TOKEN_TTL_SECONDS = 60;
/** Tolerated clock skew between services when checking `exp`. */
const CLOCK_SKEW_SECONDS = 5;

interface Loaded {
  issuer: string;
  kid: string;
  privateKey?: KeyObject;
  publicKeys: Map<string, KeyObject>;
}

let current: Loaded | undefined;

/** Installs the process-wide key material (call once at startup, from `loadInternalAuthConfig`). */
export function configureInternalAuth(config: InternalAuthConfig): void {
  current = {
    issuer: config.issuer,
    kid: config.kid,
    privateKey: config.privateKeyPem === undefined ? undefined : createPrivateKey(config.privateKeyPem),
    publicKeys: new Map(Object.entries(config.publicKeysPem).map(([kid, pem]) => [kid, createPublicKey(pem)])),
  };
}

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** Mints a short EdDSA JWT for a call to the service named `aud`. */
export function signInternalToken(aud: string): string {
  if (current?.privateKey === undefined) throw new Error('Internal auth has no signing key configured');
  const iat = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: 'EdDSA', typ: 'JWT', kid: current.kid })}.${b64({ iss: current.issuer, aud, iat, exp: iat + TOKEN_TTL_SECONDS })}`;
  return `${data}.${sign(null, Buffer.from(data), current.privateKey).toString('base64url')}`;
}

function unauthenticated(): GrpcError {
  // One message for every failure: callers learn nothing about which check failed.
  return new GrpcError(status.UNAUTHENTICATED, 'Invalid or missing internal token');
}

function parseJson(part: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString());
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // falls through
  }
  throw unauthenticated();
}

/**
 * Returns a check for one server's metadata: no/invalid/expired token -> UNAUTHENTICATED,
 * a genuine token minted for another service -> PERMISSION_DENIED.
 */
export function internalAuthInterceptor(expectedAud: string): (metadata: Metadata) => void {
  return (metadata) => {
    const header = metadata.get('authorization')[0];
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) throw unauthenticated();
    const parts = header.slice('Bearer '.length).split('.');
    if (parts.length !== 3 || current === undefined) throw unauthenticated();
    const [h, p, s] = parts as [string, string, string];
    const head = parseJson(h);
    if (head['alg'] !== 'EdDSA' || head['typ'] !== 'JWT' || typeof head['kid'] !== 'string') throw unauthenticated();
    const key = current.publicKeys.get(head['kid']);
    if (key === undefined || !verify(null, Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) throw unauthenticated();
    const claims = parseJson(p);
    const nowSec = Date.now() / 1000;
    const iat = claims['iat'];
    const exp = claims['exp'];
    if (
      typeof iat !== 'number' ||
      typeof exp !== 'number' ||
      exp <= iat ||
      exp - iat > TOKEN_TTL_SECONDS ||
      iat > nowSec + CLOCK_SKEW_SECONDS ||
      exp + CLOCK_SKEW_SECONDS < nowSec
    ) {
      throw unauthenticated();
    }
    if (claims['aud'] !== expectedAud) throw new GrpcError(status.PERMISSION_DENIED, 'Token not valid for this service');
  };
}
