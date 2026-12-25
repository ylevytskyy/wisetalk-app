// Native (iOS, Android) implementation of the shared crypto surface: the Rust core behind the
// uniffi-bindgen-react-native module in ../module (`@wisetalk/crypto-native`). Same functions,
// types and error shape as crypto.web.ts. Bytes cross as Uint8Array (strictByteArrays in
// module/rust/uniffi.toml), so there is no conversion layer.
import * as native from '@wisetalk/crypto-native';
import {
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

type Active = { keys: DeviceKeys; device: native.DeviceLike };
let active: Active | null = null;

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

const toBytes = (b: Uint8Array): Uint8Array =>
  b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b : b.slice();

type UniffiError = Error & { tag: string; inner?: { msg?: string } };
const isUniffiError = (e: unknown): e is UniffiError => e instanceof Error && typeof (e as { tag?: unknown }).tag === 'string';

/** Rust errors arrive as uniffi enum values; callers see an Error that reads like the web build's. */
function wrapError(e: unknown): Error {
  if (isUniffiError(e)) {
    if (e.tag === 'UnknownGroup') {
      return Object.assign(new UnknownGroupError('UnknownGroupError: unknown group'), { cause: e });
    }
    if (e.tag === 'MediaIntegrity') {
      return Object.assign(
        new MediaIntegrityError(`MediaIntegrityError: ${e.inner?.msg ?? 'media integrity check failed'}`),
        { cause: e },
      );
    }
    return new Error(`CryptoError: ${e.inner?.msg ?? e.tag}`, { cause: e });
  }
  return e instanceof Error ? e : new Error(String(e));
}

function validateChunkIndex(chunkIndex: number): bigint {
  if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0) {
    throw new MediaIntegrityError('MediaIntegrityError: chunkIndex must be a non-negative safe integer');
  }
  return BigInt(chunkIndex);
}

function validateChunkSize(chunkSize: number): number {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > 0xffffffff) {
    throw new MediaIntegrityError('MediaIntegrityError: invalid media chunk size: must be positive');
  }
  return chunkSize;
}

function validateCallEpoch(epoch: number): bigint {
  if (!Number.isInteger(epoch) || epoch < 0 || epoch > 0xffffffff) {
    throw new Error('CryptoError: invalid input: epoch must be a non-negative 32-bit integer');
  }
  return BigInt(epoch);
}

function validateU32(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`client-crypto: ${label} must be a non-negative 32-bit integer`);
  }
  return value;
}

function call<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw wrapError(e);
  }
}

function destroy(device: native.DeviceLike): void {
  (device as { uniffiDestroy?: () => void }).uniffiDestroy?.();
}

function releaseActive(): void {
  if (!active) return;
  active.keys.secretKey.fill(0);
  destroy(active.device);
  active = null;
}

function activate(keys: DeviceKeys): Active {
  if (active && sameBytes(active.keys.publicKey, keys.publicKey) && sameBytes(active.keys.secretKey, keys.secretKey)) {
    return active;
  }
  const device = call(() => native.Device.fromKeys(keys));
  releaseActive();
  active = {
    keys: { publicKey: Uint8Array.from(keys.publicKey), secretKey: Uint8Array.from(keys.secretKey) },
    device,
  };
  return active;
}

function activeDevice(keys?: DeviceKeys): Active {
  if (keys) return activate(keys);
  if (!active) throw new Error('client-crypto: no active Device, call generateDevice() or pass keys');
  return active;
}

export async function generateDevice(): Promise<DeviceKeys> {
  const { publicKey, secretKey } = call(() => native.generateDevice());
  const keys = { publicKey, secretKey };
  activate(keys);
  return keys;
}

export async function restoreDeviceState(keys: DeviceKeys, state: Uint8Array): Promise<void> {
  const device = call(() => native.Device.fromKeysAndState(keys, state));
  releaseActive();
  active = {
    keys: { publicKey: Uint8Array.from(keys.publicKey), secretKey: Uint8Array.from(keys.secretKey) },
    device,
  };
}

export async function exportDeviceState(): Promise<Uint8Array> {
  return call(() => activeDevice().device.exportState());
}

export async function createKeyPackages(n: number, keys?: DeviceKeys): Promise<KeyPackage[]> {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('createKeyPackages: n must be a non-negative integer');
  const { device } = activeDevice(keys);
  return call(() => device.keyPackages(n)).map((bytes) => ({ bytes, lastResort: false }));
}

export async function createLastResortKeyPackage(keys?: DeviceKeys): Promise<KeyPackage> {
  const { device } = activeDevice(keys);
  return { bytes: call(() => device.lastResortKeyPackage()), lastResort: true };
}

export async function signPublish(deviceKeys: DeviceKeys, deviceId: string, packages: KeyPackage[]): Promise<Envelope> {
  const lastResort = packages.filter((p) => p.lastResort);
  if (lastResort.length !== 1) throw new Error('signPublish: exactly one last-resort package is required');
  const oneTime = packages.filter((p) => !p.lastResort).map((p) => p.bytes);
  const signature = call(() => native.signPublish(deviceKeys, deviceId, oneTime, lastResort[0].bytes));
  return { deviceId, packages: oneTime, lastResort: lastResort[0].bytes, signature };
}

/**
 * Parses a KeyPackage under the ship ciphersuite and verifies its signature; rejects if
 * invalid, resolves to whether it is a last-resort package.
 */
export async function validateKeyPackage(bytes: Uint8Array): Promise<boolean> {
  return call(() => native.validateKeyPackage(bytes));
}

/**
 * Whether `envelope`'s signature is valid under the Device's registered identity key. A wrong
 * signature (including one of the wrong length) is `false`; malformed input rejects.
 */
export async function verifyEnvelope(envelope: Envelope, publicKey: Uint8Array): Promise<boolean> {
  try {
    native.verifyEnvelope(envelope.deviceId, envelope.packages, envelope.lastResort, envelope.signature, publicKey);
    return true;
  } catch (e) {
    if (isUniffiError(e) && e.tag === 'BadSignature') return false;
    throw wrapError(e);
  }
}

export async function createConversation(peerKeyPackage: Uint8Array): Promise<CreatedConversation> {
  const { groupId, welcome, commit } = call(() => activeDevice().device.createConversation(toBytes(peerKeyPackage)));
  return { groupId, welcome, commit };
}

export async function joinFromWelcome(welcome: Uint8Array): Promise<JoinedConversation> {
  const { groupId, epoch } = call(() => activeDevice().device.joinFromWelcome(toBytes(welcome)));
  return { groupId, epoch: Number(epoch) };
}

export async function encryptMessage(groupId: Uint8Array, plaintext: Uint8Array): Promise<EncryptedMessage> {
  const { ciphertext, epoch } = call(() => activeDevice().device.encryptMessage(toBytes(groupId), toBytes(plaintext)));
  return { ciphertext, epoch: Number(epoch) };
}

export async function decryptMessage(groupId: Uint8Array, ciphertext: Uint8Array): Promise<DecryptedMessage> {
  const { plaintext, senderLeafIndex, epoch } = call(() =>
    activeDevice().device.decryptMessage(toBytes(groupId), toBytes(ciphertext)),
  );
  return { plaintext, senderLeafIndex, epoch: Number(epoch) };
}

export async function oprfBlind(inputs: string[]): Promise<OprfBlindResult> {
  const { blinded, states } = call(() => native.oprfBlind(inputs));
  return { blinded, states };
}

export async function oprfFinalize(states: Uint8Array[], evaluated: Uint8Array[]): Promise<Uint8Array[]> {
  return call(() => native.oprfFinalize(states.map(toBytes), evaluated.map(toBytes)));
}

export async function generateMediaKey(): Promise<MediaKey> {
  const { blobKey, salt } = call(() => native.generateMediaKey());
  return { blobKey, salt };
}

export async function encryptMediaChunk(
  blobKey: Uint8Array,
  salt: Uint8Array,
  chunkIndex: number,
  isFinal: boolean,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const idx = validateChunkIndex(chunkIndex);
  return call(() => native.encryptMediaChunk(toBytes(blobKey), toBytes(salt), idx, isFinal, toBytes(plaintext)));
}

export async function decryptMediaChunk(
  blobKey: Uint8Array,
  salt: Uint8Array,
  chunkIndex: number,
  isFinal: boolean,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const idx = validateChunkIndex(chunkIndex);
  return call(() => native.decryptMediaChunk(toBytes(blobKey), toBytes(salt), idx, isFinal, toBytes(ciphertext)));
}

export async function encryptMediaBlob(
  plaintext: Uint8Array,
  chunkSize: number = MEDIA_CHUNK_SIZE,
): Promise<EncryptedMediaBlob> {
  const validChunkSize = validateChunkSize(chunkSize);
  const { blobKey, salt, ciphertext, ciphertextSha256 } = call(() =>
    native.encryptMediaBlob(toBytes(plaintext), validChunkSize),
  );
  return { blobKey, salt, ciphertext, ciphertextSha256, chunkSize: validChunkSize };
}

export async function decryptMediaBlob(
  ciphertext: Uint8Array,
  blobKey: Uint8Array,
  salt: Uint8Array,
  expectedSha256: Uint8Array,
  chunkSize: number = MEDIA_CHUNK_SIZE,
): Promise<Uint8Array> {
  const validChunkSize = validateChunkSize(chunkSize);
  return call(() =>
    native.decryptMediaBlob(
      toBytes(ciphertext),
      toBytes(blobKey),
      toBytes(salt),
      toBytes(expectedSha256),
      validChunkSize,
    ),
  );
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return call(() => native.sha256(toBytes(data)));
}

export async function exportCallKey(groupId: Uint8Array): Promise<CallKeyMaterial> {
  const { epoch, keyBytes, keyHex } = call(() => activeDevice().device.exportCallKey(toBytes(groupId)));
  return { epoch: Number(epoch), keyBytes, keyHex };
}

export async function deriveCallKeyFromSecret(exporterSecret: Uint8Array, epoch: number): Promise<CallKeyMaterial> {
  const validEpoch = validateCallEpoch(epoch);
  const { epoch: derivedEpoch, keyBytes, keyHex } = call(() =>
    native.deriveCallKeyFromSecret(toBytes(exporterSecret), validEpoch),
  );
  return { epoch: Number(derivedEpoch), keyBytes, keyHex };
}

export async function createGroup(memberKeyPackages: Uint8Array[]): Promise<CreatedGroup> {
  const { groupId, epoch, welcome, groupInfo } = call(() =>
    activeDevice().device.createGroup(memberKeyPackages.map(toBytes)),
  );
  return welcome !== undefined
    ? { groupId, epoch: Number(epoch), welcome, groupInfo }
    : { groupId, epoch: Number(epoch), groupInfo };
}

export async function stageAddMembers(groupId: Uint8Array, keyPackages: Uint8Array[]): Promise<StagedAddCommit> {
  const { commit, welcome, groupInfo, newEpoch } = call(() =>
    activeDevice().device.stageAddMembers(toBytes(groupId), keyPackages.map(toBytes)),
  );
  return { commit, welcome, groupInfo, newEpoch: Number(newEpoch) };
}

export async function stageRemoveMembers(groupId: Uint8Array, leafIndices: number[]): Promise<StagedCommitOutput> {
  const validIndices = leafIndices.map((idx) => validateU32(idx, 'leafIndex'));
  const { commit, groupInfo, newEpoch } = call(() =>
    activeDevice().device.stageRemoveMembers(toBytes(groupId), validIndices),
  );
  return { commit, groupInfo, newEpoch: Number(newEpoch) };
}

export async function stageSelfUpdate(groupId: Uint8Array): Promise<StagedCommitOutput> {
  const { commit, groupInfo, newEpoch } = call(() => activeDevice().device.stageSelfUpdate(toBytes(groupId)));
  return { commit, groupInfo, newEpoch: Number(newEpoch) };
}

export async function mergePendingCommit(groupId: Uint8Array): Promise<MergedCommit> {
  const { epoch, groupInfo } = call(() => activeDevice().device.mergePendingCommit(toBytes(groupId)));
  return { epoch: Number(epoch), groupInfo };
}

export async function clearPendingCommit(groupId: Uint8Array): Promise<void> {
  call(() => activeDevice().device.clearPendingCommit(toBytes(groupId)));
}

export async function processCommit(groupId: Uint8Array, commitBytes: Uint8Array): Promise<ProcessedCommit> {
  const { epoch, removedSelf, addedLeafIndices, removedLeafIndices } = call(() =>
    activeDevice().device.processCommit(toBytes(groupId), toBytes(commitBytes)),
  );
  return { epoch: Number(epoch), removedSelf, addedLeafIndices, removedLeafIndices };
}

export async function exportGroupInfo(groupId: Uint8Array): Promise<Uint8Array> {
  return call(() => activeDevice().device.exportGroupInfo(toBytes(groupId)));
}

export async function joinGroupByExternalCommit(groupInfoBytes: Uint8Array): Promise<JoinedExternalGroup> {
  const { groupId, commit, epoch, groupInfo } = call(() =>
    activeDevice().device.joinGroupByExternalCommit(toBytes(groupInfoBytes)),
  );
  return { groupId, commit, epoch: Number(epoch), groupInfo };
}

export async function listGroupMembers(groupId: Uint8Array): Promise<GroupMember[]> {
  return call(() => activeDevice().device.listGroupMembers(toBytes(groupId)));
}

export async function groupEpoch(groupId: Uint8Array): Promise<number> {
  return Number(call(() => activeDevice().device.groupEpoch(toBytes(groupId))));
}

export async function ownLeafIndex(groupId: Uint8Array): Promise<number> {
  return call(() => activeDevice().device.ownLeafIndex(toBytes(groupId)));
}

export async function generateGroupMetaKey(): Promise<Uint8Array> {
  return call(() => native.generateGroupMetaKey());
}

export async function encryptGroupMetadata(
  key: Uint8Array,
  conversationId: string,
  metaVersion: number,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const validVersion = validateU32(metaVersion, 'metaVersion');
  return call(() => native.encryptGroupMetadata(toBytes(key), conversationId, validVersion, toBytes(plaintext)));
}

export async function decryptGroupMetadata(
  key: Uint8Array,
  conversationId: string,
  metaVersion: number,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const validVersion = validateU32(metaVersion, 'metaVersion');
  return call(() => native.decryptGroupMetadata(toBytes(key), conversationId, validVersion, toBytes(ciphertext)));
}
