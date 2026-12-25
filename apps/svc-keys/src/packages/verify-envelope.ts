import { createHash, createPublicKey, verify } from 'node:crypto';

/** The publish envelope of the client; bytes only, never parsed (libs/client/crypto/fixtures/README.md). */
export interface PublishEnvelope {
  deviceId: string;
  /** One-time KeyPackages. */
  packages: Buffer[];
  lastResort: Buffer;
  signature: Buffer;
}

// DER SubjectPublicKeyInfo prefix of an Ed25519 key (RFC 8410); the 32 raw key bytes follow.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const KEY_LEN = 32;
const SIGNATURE_LEN = 64;

const frame = (b: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
};

/** SHA-256 over the framed packages followed by the framed last-resort package. */
export function envelopeDigest(e: Pick<PublishEnvelope, 'packages' | 'lastResort'>): Buffer {
  const h = createHash('sha256');
  for (const p of e.packages) h.update(frame(p));
  h.update(frame(e.lastResort));
  return h.digest();
}

/**
 * True when `signature` is the Ed25519 signature of `utf8(deviceId) || digest` under the Device's identity key.
 * Any malformed input (wrong key or signature length) is a plain false, never a throw.
 */
export function verifyEnvelope(e: PublishEnvelope, identityPublicKey: Buffer): boolean {
  if (identityPublicKey.length !== KEY_LEN || e.signature.length !== SIGNATURE_LEN) return false;
  const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, identityPublicKey]), format: 'der', type: 'spki' });
  const message = Buffer.concat([Buffer.from(e.deviceId, 'utf8'), envelopeDigest(e)]);
  return verify(null, message, key, e.signature);
}
