// Shared surface of the client crypto module (M3 S8a, M4 S1, M5 S1). The platform files
// `crypto.web.ts` (WASM) and `crypto.native.ts` (uniffi module) export the same
// functions; Metro picks the platform file over this one. Shared types, constants, and
// error classes live in `./crypto-types` to avoid Metro self-import cycles.

import {
  MEDIA_CHUNK_SIZE,
  type CallKeyMaterial,
  type CreatedConversation,
  type CreatedGroup,
  type DecryptedMessage,
  type DeviceKeys,
  type EncryptedMediaBlob,
  type EncryptedMessage,
  type Envelope,
  type GroupMember,
  type JoinedConversation,
  type JoinedExternalGroup,
  type KeyPackage,
  type MediaKey,
  type MergedCommit,
  type OprfBlindResult,
  type ProcessedCommit,
  type StagedAddCommit,
  type StagedCommitOutput,
} from './crypto-types';

export {
  CALL_EXPORTER_LABEL,
  CALL_HKDF_INFO_PREFIX,
  GROUP_META_AAD_PREFIX,
  GROUP_META_KEY_LEN,
  MEDIA_CHUNK_SIZE,
  MEDIA_VERSION,
  MediaIntegrityError,
  UnknownGroupError,
  type CallKeyMaterial,
  type CreatedConversation,
  type CreatedGroup,
  type DecryptedMessage,
  type DeviceKeys,
  type EncryptedMediaBlob,
  type EncryptedMessage,
  type Envelope,
  type GroupMember,
  type JoinedConversation,
  type JoinedExternalGroup,
  type KeyPackage,
  type MediaKey,
  type MergedCommit,
  type OprfBlindResult,
  type ProcessedCommit,
  type StagedAddCommit,
  type StagedCommitOutput,
} from './crypto-types';

const unsupported = (): never => {
  throw new Error('client-crypto: no implementation for this platform');
};

/** Generates a Device identity key and makes it the active Device for the calls below. */
export async function generateDevice(): Promise<DeviceKeys> {
  return unsupported();
}

/**
 * Restores a Device from its identity key and a state blob previously returned by
 * `exportDeviceState()`, making it the active Device.
 */
export async function restoreDeviceState(keys: DeviceKeys, state: Uint8Array): Promise<void> {
  void keys;
  void state;
  return unsupported();
}

/** Exports the active Device's MLS storage (KeyPackage private halves + active MLS groups). */
export async function exportDeviceState(): Promise<Uint8Array> {
  return unsupported();
}

/** `n` fresh one-time KeyPackages for the active Device (or for `keys`, which then becomes active). */
export async function createKeyPackages(n: number, keys?: DeviceKeys): Promise<KeyPackage[]> {
  void n;
  void keys;
  return unsupported();
}

/** One last-resort KeyPackage for the active Device (or for `keys`, which then becomes active). */
export async function createLastResortKeyPackage(keys?: DeviceKeys): Promise<KeyPackage> {
  void keys;
  return unsupported();
}

/** Signs a publish. `packages` holds the one-time packages and exactly one last-resort package. */
export async function signPublish(
  deviceKeys: DeviceKeys,
  deviceId: string,
  packages: KeyPackage[],
): Promise<Envelope> {
  void deviceKeys;
  void deviceId;
  void packages;
  return unsupported();
}

/**
 * Parses a KeyPackage under the ship ciphersuite and verifies its signature; rejects if
 * invalid, resolves to whether it is a last-resort package. Used for a client self-check
 * before publishing and by the self-test.
 */
export async function validateKeyPackage(bytes: Uint8Array): Promise<boolean> {
  void bytes;
  return unsupported();
}

/**
 * Whether `envelope`'s signature is valid under the Device's registered identity key. A wrong
 * signature (including one of the wrong length) is `false`; malformed input rejects.
 */
export async function verifyEnvelope(envelope: Envelope, publicKey: Uint8Array): Promise<boolean> {
  void envelope;
  void publicKey;
  return unsupported();
}

/**
 * Creates a 1:1 MLS conversation with the ratchet-tree extension enabled and adds the peer
 * using `peerKeyPackage`.
 */
export async function createConversation(peerKeyPackage: Uint8Array): Promise<CreatedConversation> {
  void peerKeyPackage;
  return unsupported();
}

/** Joins an MLS conversation from a TLS-serialized Welcome message. */
export async function joinFromWelcome(welcome: Uint8Array): Promise<JoinedConversation> {
  void welcome;
  return unsupported();
}

/** Encrypts an application message for an active MLS group. */
export async function encryptMessage(groupId: Uint8Array, plaintext: Uint8Array): Promise<EncryptedMessage> {
  void groupId;
  void plaintext;
  return unsupported();
}

/**
 * Decrypts an application message for an active MLS group.
 * Throws `UnknownGroupError` when the Welcome for `groupId` has not been processed yet.
 */
export async function decryptMessage(groupId: Uint8Array, ciphertext: Uint8Array): Promise<DecryptedMessage> {
  void groupId;
  void ciphertext;
  return unsupported();
}

/** Blinds a batch of inputs with RFC 9497 OPRF (`ristretto255-SHA512`). */
export async function oprfBlind(inputs: string[]): Promise<OprfBlindResult> {
  void inputs;
  return unsupported();
}

/** Finalizes server-evaluated OPRF elements using the matching client blind states. */
export async function oprfFinalize(states: Uint8Array[], evaluated: Uint8Array[]): Promise<Uint8Array[]> {
  void states;
  void evaluated;
  return unsupported();
}

/** Generates a fresh 32-byte `blobKey` and 16-byte `salt` for chunked media AEAD. */
export async function generateMediaKey(): Promise<MediaKey> {
  return unsupported();
}

/** Encrypts a single media chunk with per-chunk HKDF-SHA256 key/nonce and AAD. */
export async function encryptMediaChunk(
  blobKey: Uint8Array,
  salt: Uint8Array,
  chunkIndex: number,
  isFinal: boolean,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  void blobKey;
  void salt;
  void chunkIndex;
  void isFinal;
  void plaintext;
  return unsupported();
}

/** Decrypts a single media chunk, throwing `MediaIntegrityError` on authentication or truncation failure. */
export async function decryptMediaChunk(
  blobKey: Uint8Array,
  salt: Uint8Array,
  chunkIndex: number,
  isFinal: boolean,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  void blobKey;
  void salt;
  void chunkIndex;
  void isFinal;
  void ciphertext;
  return unsupported();
}

/** Encrypts a full media blob into chunked AEAD ciphertext with a fresh key and salt. */
export async function encryptMediaBlob(
  plaintext: Uint8Array,
  chunkSize: number = MEDIA_CHUNK_SIZE,
): Promise<EncryptedMediaBlob> {
  void plaintext;
  void chunkSize;
  return unsupported();
}

/**
 * Verifies `expectedSha256` against full `ciphertext` in constant time before decrypting
 * any chunk, throwing `MediaIntegrityError` on digest, tag, reordering, or truncation failure.
 */
export async function decryptMediaBlob(
  ciphertext: Uint8Array,
  blobKey: Uint8Array,
  salt: Uint8Array,
  expectedSha256: Uint8Array,
  chunkSize: number = MEDIA_CHUNK_SIZE,
): Promise<Uint8Array> {
  void ciphertext;
  void blobKey;
  void salt;
  void expectedSha256;
  void chunkSize;
  return unsupported();
}

/** Computes the 32-byte SHA-256 digest of `data`. */
export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  void data;
  return unsupported();
}

/**
 * Exports the LiveKit E2EE media key for the current epoch of `groupId` using
 * OpenMLS `export_secret("wisetalk-call", &[], 32)` + HKDF-SHA256.
 * Throws `UnknownGroupError` when the active Device has no local MLS group for `groupId`.
 */
export async function exportCallKey(groupId: Uint8Array): Promise<CallKeyMaterial> {
  void groupId;
  return unsupported();
}

/**
 * Deterministic HKDF-SHA256 helper deriving a 32-byte LiveKit E2EE call key and
 * 64-char lowercase hex string from a 32-byte MLS exporter secret and u32 epoch.
 */
export async function deriveCallKeyFromSecret(exporterSecret: Uint8Array, epoch: number): Promise<CallKeyMaterial> {
  void exporterSecret;
  void epoch;
  return unsupported();
}

/**
 * Creates a multi-member MLS group with `memberKeyPackages`.
 * 0 initial peers -> epoch 0 (`welcome` omitted); >= 1 peers -> epoch 1 with `welcome` + `groupInfo`.
 */
export async function createGroup(memberKeyPackages: Uint8Array[]): Promise<CreatedGroup> {
  void memberKeyPackages;
  return unsupported();
}

/** Stages an Add-members Commit without merging it locally. */
export async function stageAddMembers(groupId: Uint8Array, keyPackages: Uint8Array[]): Promise<StagedAddCommit> {
  void groupId;
  void keyPackages;
  return unsupported();
}

/** Stages a Remove-members Commit without merging it locally. */
export async function stageRemoveMembers(groupId: Uint8Array, leafIndices: number[]): Promise<StagedCommitOutput> {
  void groupId;
  void leafIndices;
  return unsupported();
}

/** Stages a Self-update Commit without merging it locally. */
export async function stageSelfUpdate(groupId: Uint8Array): Promise<StagedCommitOutput> {
  void groupId;
  return unsupported();
}

/** Merges a staged pending Commit and exports updated `GroupInfo` (with ratchet tree). */
export async function mergePendingCommit(groupId: Uint8Array): Promise<MergedCommit> {
  void groupId;
  return unsupported();
}

/** Clears a staged pending Commit (e.g. after `409 EPOCH_CONFLICT`). */
export async function clearPendingCommit(groupId: Uint8Array): Promise<void> {
  void groupId;
  return unsupported();
}

/** Processes an incoming Commit (member or External Commit) and merges it. */
export async function processCommit(groupId: Uint8Array, commitBytes: Uint8Array): Promise<ProcessedCommit> {
  void groupId;
  void commitBytes;
  return unsupported();
}

/** Exports a signed `GroupInfo` (with embedded ratchet tree) for the current epoch. */
export async function exportGroupInfo(groupId: Uint8Array): Promise<Uint8Array> {
  void groupId;
  return unsupported();
}

/** Joins an MLS group via an RFC 9420 §12.4.3 External Commit from `groupInfoBytes`. */
export async function joinGroupByExternalCommit(groupInfoBytes: Uint8Array): Promise<JoinedExternalGroup> {
  void groupInfoBytes;
  return unsupported();
}

/** Lists active MLS group members `(leafIndex, identityPublicKey)`. */
export async function listGroupMembers(groupId: Uint8Array): Promise<GroupMember[]> {
  void groupId;
  return unsupported();
}

/** Returns the current MLS epoch of `groupId`. */
export async function groupEpoch(groupId: Uint8Array): Promise<number> {
  void groupId;
  return unsupported();
}

/** Returns the active Device's own leaf index in `groupId`. */
export async function ownLeafIndex(groupId: Uint8Array): Promise<number> {
  void groupId;
  return unsupported();
}

/** Generates a fresh 32-byte `groupMetaKey` for Group Metadata AEAD. */
export async function generateGroupMetaKey(): Promise<Uint8Array> {
  return unsupported();
}

/** Encrypts group metadata plaintext with AES-256-GCM (AAD: `wisetalk-group-meta-v1 || conversationId || metaVersion_u32_be`). */
export async function encryptGroupMetadata(
  key: Uint8Array,
  conversationId: string,
  metaVersion: number,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  void key;
  void conversationId;
  void metaVersion;
  void plaintext;
  return unsupported();
}

/** Decrypts group metadata ciphertext (`nonce || ct || tag`) and verifies AAD + GCM tag. */
export async function decryptGroupMetadata(
  key: Uint8Array,
  conversationId: string,
  metaVersion: number,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  void key;
  void conversationId;
  void metaVersion;
  void ciphertext;
  return unsupported();
}
