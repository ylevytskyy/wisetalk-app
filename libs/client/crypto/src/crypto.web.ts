// Web implementation of the shared crypto surface: the Rust core compiled to WASM
// through core/wasm (wasm-bindgen). Regenerate ./generated with core/wasm/build.sh
// (nx run client-crypto:build-wasm).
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
import init, {
  decryptGroupMetadata as wasmDecryptGroupMetadata,
  decryptMediaBlob as wasmDecryptMediaBlob,
  decryptMediaChunk as wasmDecryptMediaChunk,
  deriveCallKeyFromSecret as wasmDeriveCallKeyFromSecret,
  encryptGroupMetadata as wasmEncryptGroupMetadata,
  encryptMediaBlob as wasmEncryptMediaBlob,
  encryptMediaChunk as wasmEncryptMediaChunk,
  generateDevice as wasmGenerateDevice,
  generateGroupMetaKey as wasmGenerateGroupMetaKey,
  generateMediaKey as wasmGenerateMediaKey,
  oprfBlind as wasmOprfBlind,
  oprfFinalize as wasmOprfFinalize,
  sha256 as wasmSha256,
  signPublish as wasmSignPublish,
  validateKeyPackage as wasmValidateKeyPackage,
  verifyEnvelope as wasmVerifyEnvelope,
  WasmDevice,
} from './generated/wt_crypto';
import wasmBase64 from './generated/wt_crypto_wasm_b64';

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

let ready: Promise<unknown> | null = null;
function ensureInit(): Promise<unknown> {
  if (!ready) {
    // The bytes are passed in explicitly: no fetch, no import.meta, works under Metro.
    const bin = atob(wasmBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    ready = init({ module_or_path: bytes });
  }
  return ready;
}

type Active = { keys: DeviceKeys; device: WasmDevice };
let active: Active | null = null;

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

function releaseActive(): void {
  if (!active) return;
  active.keys.secretKey.fill(0);
  active.device.free();
  active = null;
}

function activate(keys: DeviceKeys): Active {
  if (active && sameBytes(active.keys.publicKey, keys.publicKey) && sameBytes(active.keys.secretKey, keys.secretKey)) {
    return active;
  }
  const device = WasmDevice.fromKeys(keys.publicKey, keys.secretKey);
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

function rethrowMlsError(e: unknown): never {
  if (e instanceof Error && e.message.startsWith('UnknownGroupError:')) {
    throw new UnknownGroupError(e.message);
  }
  throw e;
}

function rethrowMediaError(e: unknown): never {
  if (e instanceof Error && e.message.startsWith('MediaIntegrityError:')) {
    throw new MediaIntegrityError(e.message);
  }
  throw e;
}

function validateChunkSize(chunkSize: number): number {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > 0xffffffff) {
    throw new MediaIntegrityError('MediaIntegrityError: invalid media chunk size: must be positive');
  }
  return chunkSize;
}

export async function generateDevice(): Promise<DeviceKeys> {
  await ensureInit();
  const [publicKey, secretKey] = wasmGenerateDevice() as Uint8Array[];
  const keys = { publicKey, secretKey };
  activate(keys);
  return keys;
}

export async function restoreDeviceState(keys: DeviceKeys, state: Uint8Array): Promise<void> {
  await ensureInit();
  const device = WasmDevice.fromKeysAndState(keys.publicKey, keys.secretKey, state);
  releaseActive();
  active = {
    keys: { publicKey: Uint8Array.from(keys.publicKey), secretKey: Uint8Array.from(keys.secretKey) },
    device,
  };
}

export async function exportDeviceState(): Promise<Uint8Array> {
  await ensureInit();
  return activeDevice().device.exportState();
}

export async function createKeyPackages(n: number, keys?: DeviceKeys): Promise<KeyPackage[]> {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('createKeyPackages: n must be a non-negative integer');
  await ensureInit();
  const packages = activeDevice(keys).device.keyPackages(n) as Uint8Array[];
  return packages.map((bytes) => ({ bytes, lastResort: false }));
}

export async function createLastResortKeyPackage(keys?: DeviceKeys): Promise<KeyPackage> {
  await ensureInit();
  return { bytes: activeDevice(keys).device.lastResortKeyPackage(), lastResort: true };
}

export async function signPublish(deviceKeys: DeviceKeys, deviceId: string, packages: KeyPackage[]): Promise<Envelope> {
  await ensureInit();
  const lastResort = packages.filter((p) => p.lastResort);
  if (lastResort.length !== 1) throw new Error('signPublish: exactly one last-resort package is required');
  const oneTime = packages.filter((p) => !p.lastResort).map((p) => p.bytes);
  const signature = wasmSignPublish(deviceKeys.publicKey, deviceKeys.secretKey, deviceId, oneTime, lastResort[0].bytes);
  return { deviceId, packages: oneTime, lastResort: lastResort[0].bytes, signature };
}

/**
 * Parses a KeyPackage under the ship ciphersuite and verifies its signature; rejects
 * if invalid, resolves to whether it is a last-resort package.
 */
export async function validateKeyPackage(bytes: Uint8Array): Promise<boolean> {
  await ensureInit();
  return wasmValidateKeyPackage(bytes);
}

/**
 * Whether `envelope`'s signature is valid under the Device's registered identity key. A wrong
 * signature (including one of the wrong length) is `false`; malformed input rejects.
 */
export async function verifyEnvelope(envelope: Envelope, publicKey: Uint8Array): Promise<boolean> {
  await ensureInit();
  try {
    wasmVerifyEnvelope(envelope.deviceId, envelope.packages, envelope.lastResort, envelope.signature, publicKey);
    return true;
  } catch (e) {
    if (e instanceof Error && /signature invalid/.test(e.message)) return false;
    throw e;
  }
}

export async function createConversation(peerKeyPackage: Uint8Array): Promise<CreatedConversation> {
  await ensureInit();
  const [groupId, welcome, commit] = activeDevice().device.createConversation(peerKeyPackage) as [
    Uint8Array,
    Uint8Array,
    Uint8Array,
  ];
  return { groupId, welcome, commit };
}

export async function joinFromWelcome(welcome: Uint8Array): Promise<JoinedConversation> {
  await ensureInit();
  const [groupId, epoch] = activeDevice().device.joinFromWelcome(welcome) as [Uint8Array, number];
  return { groupId, epoch };
}

export async function encryptMessage(groupId: Uint8Array, plaintext: Uint8Array): Promise<EncryptedMessage> {
  await ensureInit();
  try {
    const [ciphertext, epoch] = activeDevice().device.encryptMessage(groupId, plaintext) as [Uint8Array, number];
    return { ciphertext, epoch };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function decryptMessage(groupId: Uint8Array, ciphertext: Uint8Array): Promise<DecryptedMessage> {
  await ensureInit();
  try {
    const [plaintext, senderLeafIndex, epoch] = activeDevice().device.decryptMessage(groupId, ciphertext) as [
      Uint8Array,
      number,
      number,
    ];
    return { plaintext, senderLeafIndex, epoch };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function oprfBlind(inputs: string[]): Promise<OprfBlindResult> {
  await ensureInit();
  const [blinded, states] = wasmOprfBlind(inputs) as [Uint8Array[], Uint8Array[]];
  return { blinded, states };
}

export async function oprfFinalize(states: Uint8Array[], evaluated: Uint8Array[]): Promise<Uint8Array[]> {
  await ensureInit();
  return wasmOprfFinalize(states, evaluated) as Uint8Array[];
}

export async function generateMediaKey(): Promise<MediaKey> {
  await ensureInit();
  const [blobKey, salt] = wasmGenerateMediaKey() as [Uint8Array, Uint8Array];
  return { blobKey, salt };
}

export async function encryptMediaChunk(
  blobKey: Uint8Array,
  salt: Uint8Array,
  chunkIndex: number,
  isFinal: boolean,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  await ensureInit();
  try {
    return wasmEncryptMediaChunk(blobKey, salt, chunkIndex, isFinal, plaintext);
  } catch (e) {
    rethrowMediaError(e);
  }
}

export async function decryptMediaChunk(
  blobKey: Uint8Array,
  salt: Uint8Array,
  chunkIndex: number,
  isFinal: boolean,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  await ensureInit();
  try {
    return wasmDecryptMediaChunk(blobKey, salt, chunkIndex, isFinal, ciphertext);
  } catch (e) {
    rethrowMediaError(e);
  }
}

export async function encryptMediaBlob(
  plaintext: Uint8Array,
  chunkSize: number = MEDIA_CHUNK_SIZE,
): Promise<EncryptedMediaBlob> {
  const validChunkSize = validateChunkSize(chunkSize);
  await ensureInit();
  try {
    const [blobKey, salt, ciphertext, ciphertextSha256] = wasmEncryptMediaBlob(plaintext, validChunkSize) as [
      Uint8Array,
      Uint8Array,
      Uint8Array,
      Uint8Array,
    ];
    return { blobKey, salt, ciphertext, ciphertextSha256, chunkSize: validChunkSize };
  } catch (e) {
    rethrowMediaError(e);
  }
}

export async function decryptMediaBlob(
  ciphertext: Uint8Array,
  blobKey: Uint8Array,
  salt: Uint8Array,
  expectedSha256: Uint8Array,
  chunkSize: number = MEDIA_CHUNK_SIZE,
): Promise<Uint8Array> {
  const validChunkSize = validateChunkSize(chunkSize);
  await ensureInit();
  try {
    return wasmDecryptMediaBlob(ciphertext, blobKey, salt, expectedSha256, validChunkSize);
  } catch (e) {
    rethrowMediaError(e);
  }
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  await ensureInit();
  return wasmSha256(data);
}

export async function exportCallKey(groupId: Uint8Array): Promise<CallKeyMaterial> {
  await ensureInit();
  try {
    const [epoch, keyBytes, keyHex] = activeDevice().device.exportCallKey(groupId) as [number, Uint8Array, string];
    return { epoch, keyBytes, keyHex };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function deriveCallKeyFromSecret(exporterSecret: Uint8Array, epoch: number): Promise<CallKeyMaterial> {
  await ensureInit();
  const [derivedEpoch, keyBytes, keyHex] = wasmDeriveCallKeyFromSecret(exporterSecret, epoch) as [
    number,
    Uint8Array,
    string,
  ];
  return { epoch: derivedEpoch, keyBytes, keyHex };
}

function validateU32(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`client-crypto: ${label} must be a non-negative 32-bit integer`);
  }
  return value;
}

export async function createGroup(memberKeyPackages: Uint8Array[]): Promise<CreatedGroup> {
  await ensureInit();
  try {
    const [groupId, epoch, welcomeOrNull, groupInfo] = activeDevice().device.createGroup(memberKeyPackages) as [
      Uint8Array,
      number,
      Uint8Array | null,
      Uint8Array,
    ];
    return welcomeOrNull !== null
      ? { groupId, epoch, welcome: welcomeOrNull, groupInfo }
      : { groupId, epoch, groupInfo };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function stageAddMembers(groupId: Uint8Array, keyPackages: Uint8Array[]): Promise<StagedAddCommit> {
  await ensureInit();
  try {
    const [commit, welcome, groupInfo, newEpoch] = activeDevice().device.stageAddMembers(groupId, keyPackages) as [
      Uint8Array,
      Uint8Array,
      Uint8Array,
      number,
    ];
    return { commit, welcome, groupInfo, newEpoch };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function stageRemoveMembers(groupId: Uint8Array, leafIndices: number[]): Promise<StagedCommitOutput> {
  const validIndices = new Uint32Array(leafIndices.map((idx) => validateU32(idx, 'leafIndex')));
  await ensureInit();
  try {
    const [commit, groupInfo, newEpoch] = activeDevice().device.stageRemoveMembers(groupId, validIndices) as [
      Uint8Array,
      Uint8Array,
      number,
    ];
    return { commit, groupInfo, newEpoch };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function stageSelfUpdate(groupId: Uint8Array): Promise<StagedCommitOutput> {
  await ensureInit();
  try {
    const [commit, groupInfo, newEpoch] = activeDevice().device.stageSelfUpdate(groupId) as [
      Uint8Array,
      Uint8Array,
      number,
    ];
    return { commit, groupInfo, newEpoch };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function mergePendingCommit(groupId: Uint8Array): Promise<MergedCommit> {
  await ensureInit();
  try {
    const [epoch, groupInfo] = activeDevice().device.mergePendingCommit(groupId) as [number, Uint8Array];
    return { epoch, groupInfo };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function clearPendingCommit(groupId: Uint8Array): Promise<void> {
  await ensureInit();
  try {
    activeDevice().device.clearPendingCommit(groupId);
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function processCommit(groupId: Uint8Array, commitBytes: Uint8Array): Promise<ProcessedCommit> {
  await ensureInit();
  try {
    const [epoch, removedSelf, addedLeafIndices, removedLeafIndices] = activeDevice().device.processCommit(
      groupId,
      commitBytes,
    ) as [number, boolean, number[], number[]];
    return { epoch, removedSelf, addedLeafIndices, removedLeafIndices };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function exportGroupInfo(groupId: Uint8Array): Promise<Uint8Array> {
  await ensureInit();
  try {
    return activeDevice().device.exportGroupInfo(groupId);
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function joinGroupByExternalCommit(groupInfoBytes: Uint8Array): Promise<JoinedExternalGroup> {
  await ensureInit();
  try {
    const [groupId, commit, epoch, groupInfo] = activeDevice().device.joinGroupByExternalCommit(groupInfoBytes) as [
      Uint8Array,
      Uint8Array,
      number,
      Uint8Array,
    ];
    return { groupId, commit, epoch, groupInfo };
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function listGroupMembers(groupId: Uint8Array): Promise<GroupMember[]> {
  await ensureInit();
  try {
    const pairs = activeDevice().device.listGroupMembers(groupId) as [number, Uint8Array][];
    return pairs.map(([leafIndex, identityPublicKey]) => ({ leafIndex, identityPublicKey }));
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function groupEpoch(groupId: Uint8Array): Promise<number> {
  await ensureInit();
  try {
    return activeDevice().device.groupEpoch(groupId);
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function ownLeafIndex(groupId: Uint8Array): Promise<number> {
  await ensureInit();
  try {
    return activeDevice().device.ownLeafIndex(groupId);
  } catch (e) {
    rethrowMlsError(e);
  }
}

export async function generateGroupMetaKey(): Promise<Uint8Array> {
  await ensureInit();
  return wasmGenerateGroupMetaKey();
}

export async function encryptGroupMetadata(
  key: Uint8Array,
  conversationId: string,
  metaVersion: number,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const validVersion = validateU32(metaVersion, 'metaVersion');
  await ensureInit();
  return wasmEncryptGroupMetadata(key, conversationId, validVersion, plaintext);
}

export async function decryptGroupMetadata(
  key: Uint8Array,
  conversationId: string,
  metaVersion: number,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const validVersion = validateU32(metaVersion, 'metaVersion');
  await ensureInit();
  return wasmDecryptGroupMetadata(key, conversationId, validVersion, ciphertext);
}
