// Platform-neutral types, constants, and error classes shared by `crypto.ts`,
// `crypto.web.ts`, and `crypto.native.ts`. Kept in a separate module without
// `.web`/`.native` variants so Metro never creates a self-import cycle.

/** The Device's Ed25519 identity key (RFC 8032): 32-byte public key, 32-byte secret seed. */
export type DeviceKeys = { publicKey: Uint8Array; secretKey: Uint8Array };

/** One TLS-serialized MLS KeyPackage under MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519. */
export type KeyPackage = { bytes: Uint8Array; lastResort: boolean };

/**
 * What a Device publishes. `signature` is Ed25519 over
 * `utf8(deviceId) || sha256(frame(packages...) || frame(lastResort))`;
 * the exact encoding is in `libs/client/crypto/fixtures/README.md`.
 */
export type Envelope = {
  deviceId: string;
  packages: Uint8Array[];
  lastResort: Uint8Array;
  signature: Uint8Array;
};

/** Result of creating a 1:1 MLS conversation with a peer's KeyPackage. */
export type CreatedConversation = {
  groupId: Uint8Array;
  welcome: Uint8Array;
  commit: Uint8Array;
};

/** Result of joining an MLS conversation from a Welcome message. */
export type JoinedConversation = {
  groupId: Uint8Array;
  epoch: number;
};

/** Result of encrypting an MLS application message. */
export type EncryptedMessage = {
  ciphertext: Uint8Array;
  epoch: number;
};

/** Result of decrypting an MLS application message. */
export type DecryptedMessage = {
  plaintext: Uint8Array;
  senderLeafIndex: number;
  epoch: number;
};

/** Result of blinding a batch of phone numbers with RFC 9497 OPRF. */
export type OprfBlindResult = {
  blinded: Uint8Array[];
  states: Uint8Array[];
};

/** Default plaintext chunk size for Media Blob AEAD (64 KiB). */
export const MEDIA_CHUNK_SIZE = 65_536;

/** Framing version bound into every Media Blob chunk AAD. */
export const MEDIA_VERSION = 1;

/** OpenMLS exporter label for 1:1 call media keys (ADR 0012). */
export const CALL_EXPORTER_LABEL = 'wisetalk-call';

/** HKDF-SHA256 info prefix bound to the big-endian u32 MLS epoch (ADR 0012). */
export const CALL_HKDF_INFO_PREFIX = 'wisetalk-call-v1';

/** LiveKit E2EE media key material derived from a Conversation's MLS epoch. */
export type CallKeyMaterial = {
  epoch: number;
  keyBytes: Uint8Array;
  keyHex: string;
};

/** Per-blob symmetric key material: 32-byte master key and 16-byte HKDF salt. */
export type MediaKey = {
  blobKey: Uint8Array;
  salt: Uint8Array;
};

/** Output of `encryptMediaBlob`: fresh key material, concatenated ciphertext chunks, and SHA-256 digest. */
export type EncryptedMediaBlob = {
  blobKey: Uint8Array;
  salt: Uint8Array;
  ciphertext: Uint8Array;
  ciphertextSha256: Uint8Array;
  chunkSize: number;
};

/**
 * Thrown by media AEAD functions when ciphertext SHA-256 verification, chunk
 * authentication, truncation check, or key/parameter validation fails.
 */
export class MediaIntegrityError extends Error {
  override readonly name = 'MediaIntegrityError';

  constructor(message = 'client-crypto: media integrity check failed') {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown by `decryptMessage` (or `encryptMessage`) when the Device has no local MLS group
 * for `groupId` — e.g. when a ciphertext arrives before its Welcome has been processed.
 */
export class UnknownGroupError extends Error {
  override readonly name = 'UnknownGroupError';

  constructor(message = 'client-crypto: unknown MLS group') {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Length of `groupMetaKey` in bytes (AES-256). */
export const GROUP_META_KEY_LEN = 32;

/** Domain-separation prefix bound into Group Metadata AEAD AAD (ADR 0013). */
export const GROUP_META_AAD_PREFIX = 'wisetalk-group-meta-v1';

/** Result of creating a multi-member MLS group (0 peers -> epoch 0; >=1 peers -> epoch 1). */
export type CreatedGroup = {
  groupId: Uint8Array;
  epoch: number;
  welcome?: Uint8Array;
  groupInfo: Uint8Array;
};

/** Result of staging an Add-members Commit without merging it yet. */
export type StagedAddCommit = {
  commit: Uint8Array;
  welcome: Uint8Array;
  groupInfo: Uint8Array;
  newEpoch: number;
};

/** Result of staging a Remove-members or Self-update Commit without merging it yet. */
export type StagedCommitOutput = {
  commit: Uint8Array;
  groupInfo: Uint8Array;
  newEpoch: number;
};

/** Result of merging a staged pending Commit. */
export type MergedCommit = {
  epoch: number;
  groupInfo: Uint8Array;
};

/** Result of processing an incoming Commit (member or External Commit). */
export type ProcessedCommit = {
  epoch: number;
  removedSelf: boolean;
  addedLeafIndices: number[];
  removedLeafIndices: number[];
};

/** Result of joining an MLS group via an RFC 9420 §12.4.3 External Commit. */
export type JoinedExternalGroup = {
  groupId: Uint8Array;
  commit: Uint8Array;
  epoch: number;
  groupInfo: Uint8Array;
};

/** One active member leaf in an MLS group. */
export type GroupMember = {
  leafIndex: number;
  identityPublicKey: Uint8Array;
};
