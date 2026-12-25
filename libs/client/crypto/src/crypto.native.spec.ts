// crypto.native.ts over a fake of the uniffi module (the native boundary). The real module
// only loads in Hermes; its Rust is covered by module/rust/tests and by the on-device run
// (apps/mobile crypto-selftest). The fake is independent of the implementation: it derives
// outputs from its inputs by simple rules, so a wrapper defect (wrong argument order, a lost
// last-resort flag, a recreated Device) changes what a test sees.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CALL_EXPORTER_LABEL,
  CALL_HKDF_INFO_PREFIX,
  GROUP_META_AAD_PREFIX,
  GROUP_META_KEY_LEN,
  MEDIA_CHUNK_SIZE,
  MEDIA_VERSION,
  MediaIntegrityError,
  UnknownGroupError,
} from './crypto';
import {
  decryptGroupMetadata as webDecryptGroupMetadata,
  deriveCallKeyFromSecret as webDeriveCallKeyFromSecret,
  encryptGroupMetadata as webEncryptGroupMetadata,
} from './crypto.web';

type Keys = { publicKey: Uint8Array; secretKey: Uint8Array };
const live = new Set<number>();
let nextId = 0;
const calls: {
  sign: unknown[][];
  oprfBlind: string[][];
  oprfFinalize: [Uint8Array[], Uint8Array[]][];
  encryptMediaChunk: [Uint8Array, Uint8Array, bigint, boolean, Uint8Array][];
  decryptMediaChunk: [Uint8Array, Uint8Array, bigint, boolean, Uint8Array][];
  encryptMediaBlob: [Uint8Array, number][];
  decryptMediaBlob: [Uint8Array, Uint8Array, Uint8Array, Uint8Array, number][];
  sha256: Uint8Array[];
  exportCallKey: Uint8Array[];
  deriveCallKeyFromSecret: [Uint8Array, bigint][];
  createGroup: Uint8Array[][];
  stageAddMembers: [Uint8Array, Uint8Array[]][];
  stageRemoveMembers: [Uint8Array, number[]][];
  stageSelfUpdate: Uint8Array[];
  mergePendingCommit: Uint8Array[];
  clearPendingCommit: Uint8Array[];
  processCommit: [Uint8Array, Uint8Array][];
  exportGroupInfo: Uint8Array[];
  joinGroupByExternalCommit: Uint8Array[];
  listGroupMembers: Uint8Array[];
  groupEpoch: Uint8Array[];
  ownLeafIndex: Uint8Array[];
  encryptGroupMetadata: [Uint8Array, string, number, Uint8Array][];
  decryptGroupMetadata: [Uint8Array, string, number, Uint8Array][];
} = {
  sign: [],
  oprfBlind: [],
  oprfFinalize: [],
  encryptMediaChunk: [],
  decryptMediaChunk: [],
  encryptMediaBlob: [],
  decryptMediaBlob: [],
  sha256: [],
  exportCallKey: [],
  deriveCallKeyFromSecret: [],
  createGroup: [],
  stageAddMembers: [],
  stageRemoveMembers: [],
  stageSelfUpdate: [],
  mergePendingCommit: [],
  clearPendingCommit: [],
  processCommit: [],
  exportGroupInfo: [],
  joinGroupByExternalCommit: [],
  listGroupMembers: [],
  groupEpoch: [],
  ownLeafIndex: [],
  encryptGroupMetadata: [],
  decryptGroupMetadata: [],
};

class FakeNativeError extends Error {
  constructor(
    readonly tag: string,
    readonly inner?: { msg: string },
  ) {
    super(`CryptoError.${tag}`);
  }
}

vi.mock('@wisetalk/crypto-native', () => {
  class Device {
    id = nextId++;
    state: Uint8Array;
    constructor(readonly keys: Keys, state: Uint8Array = Uint8Array.of(0)) {
      this.state = Uint8Array.from(state);
      live.add(this.id);
    }
    static fromKeys(keys: Keys): Device {
      if (keys.secretKey.length !== 32) throw new FakeNativeError('InvalidInput', { msg: 'identity key must be 32 + 32 bytes' });
      return new Device(keys);
    }
    static fromKeysAndState(keys: Keys, state: Uint8Array): Device {
      if (keys.secretKey.length !== 32) throw new FakeNativeError('InvalidInput', { msg: 'identity key must be 32 + 32 bytes' });
      if (state.length < 4 || state[0] !== 87) throw new FakeNativeError('InvalidInput', { msg: 'bad state' });
      return new Device(keys, state);
    }
    keyPackages(n: number): Uint8Array[] {
      this.state = Uint8Array.from([...this.state, n]);
      return Array.from({ length: n }, (_, i) => Uint8Array.from([0, 1, 0, 1, this.keys.publicKey[0], i]));
    }
    lastResortKeyPackage(): Uint8Array {
      this.state = Uint8Array.from([...this.state, 255]);
      return Uint8Array.from([0, 1, 0, 1, this.keys.publicKey[0], 255]);
    }
    exportState(): Uint8Array {
      return Uint8Array.from(this.state);
    }
    createConversation(peerKeyPackage: Uint8Array): { groupId: Uint8Array; welcome: Uint8Array; commit: Uint8Array } {
      if (peerKeyPackage.length === 0) throw new FakeNativeError('InvalidInput', { msg: 'empty peer key package' });
      const groupId = Uint8Array.from([0xaa, this.keys.publicKey[0], peerKeyPackage[0]]);
      const welcome = Uint8Array.from([0xbb, ...groupId, ...peerKeyPackage]);
      const commit = Uint8Array.from([0xcc, ...groupId]);
      return { groupId, welcome, commit };
    }
    joinFromWelcome(welcome: Uint8Array): { groupId: Uint8Array; epoch: bigint } {
      if (welcome.length < 4 || welcome[0] !== 0xbb) throw new FakeNativeError('InvalidInput', { msg: 'bad welcome' });
      return { groupId: welcome.slice(1, 4), epoch: 1n };
    }
    encryptMessage(groupId: Uint8Array, plaintext: Uint8Array): { ciphertext: Uint8Array; epoch: bigint } {
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      return { ciphertext: Uint8Array.from([...groupId, ...plaintext]), epoch: 1n };
    }
    decryptMessage(groupId: Uint8Array, ciphertext: Uint8Array): { plaintext: Uint8Array; senderLeafIndex: number; epoch: bigint } {
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      if (ciphertext.length < groupId.length) throw new FakeNativeError('InvalidInput', { msg: 'short ciphertext' });
      return { plaintext: ciphertext.slice(groupId.length), senderLeafIndex: 1, epoch: 1n };
    }
    exportCallKey(groupId: Uint8Array): { epoch: bigint; keyBytes: Uint8Array; keyHex: string } {
      calls.exportCallKey.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      const secret = new Uint8Array(32);
      secret.set(groupId.slice(0, 32));
      const epochBuf = Buffer.alloc(4);
      epochBuf.writeUInt32BE(1);
      const info = Buffer.concat([Buffer.from('wisetalk-call-v1', 'utf8'), epochBuf]);
      const okm = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
      return { epoch: 1n, keyBytes: new Uint8Array(okm), keyHex: okm.toString('hex') };
    }
    createGroup(memberKeyPackages: Uint8Array[]): {
      groupId: Uint8Array;
      epoch: bigint;
      welcome?: Uint8Array;
      groupInfo: Uint8Array;
    } {
      calls.createGroup.push(memberKeyPackages);
      const groupId = Uint8Array.from([0xaa, this.keys.publicKey[0], memberKeyPackages.length]);
      const epoch = memberKeyPackages.length === 0 ? 0n : 1n;
      const welcome = memberKeyPackages.length === 0 ? undefined : Uint8Array.from([0xbb, ...groupId, ...memberKeyPackages[0]]);
      const groupInfo = Uint8Array.from([0xdd, ...groupId, Number(epoch)]);
      return { groupId, epoch, welcome, groupInfo };
    }
    stageAddMembers(
      groupId: Uint8Array,
      keyPackages: Uint8Array[],
    ): { commit: Uint8Array; welcome: Uint8Array; groupInfo: Uint8Array; newEpoch: bigint } {
      calls.stageAddMembers.push([groupId, keyPackages]);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      if (keyPackages.length === 0) throw new FakeNativeError('InvalidInput', { msg: 'key_packages must not be empty' });
      return {
        commit: Uint8Array.from([0xcc, ...groupId, ...keyPackages[0]]),
        welcome: Uint8Array.from([0xbb, ...groupId, ...keyPackages[0]]),
        groupInfo: Uint8Array.from([0xdd, ...groupId, 2]),
        newEpoch: 2n,
      };
    }
    stageRemoveMembers(
      groupId: Uint8Array,
      leafIndices: number[],
    ): { commit: Uint8Array; groupInfo: Uint8Array; newEpoch: bigint } {
      calls.stageRemoveMembers.push([groupId, leafIndices]);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      if (leafIndices.length === 0) throw new FakeNativeError('InvalidInput', { msg: 'leaf_indices must not be empty' });
      return {
        commit: Uint8Array.from([0xcd, ...groupId, ...leafIndices]),
        groupInfo: Uint8Array.from([0xdd, ...groupId, 2]),
        newEpoch: 2n,
      };
    }
    stageSelfUpdate(groupId: Uint8Array): { commit: Uint8Array; groupInfo: Uint8Array; newEpoch: bigint } {
      calls.stageSelfUpdate.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      return {
        commit: Uint8Array.from([0xce, ...groupId]),
        groupInfo: Uint8Array.from([0xdd, ...groupId, 2]),
        newEpoch: 2n,
      };
    }
    mergePendingCommit(groupId: Uint8Array): { epoch: bigint; groupInfo: Uint8Array } {
      calls.mergePendingCommit.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      return { epoch: 2n, groupInfo: Uint8Array.from([0xdd, ...groupId, 2]) };
    }
    clearPendingCommit(groupId: Uint8Array): void {
      calls.clearPendingCommit.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
    }
    processCommit(
      groupId: Uint8Array,
      commitBytes: Uint8Array,
    ): { epoch: bigint; removedSelf: boolean; addedLeafIndices: number[]; removedLeafIndices: number[] } {
      calls.processCommit.push([groupId, commitBytes]);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      const removedSelf = commitBytes[0] === 0xcd;
      return {
        epoch: 2n,
        removedSelf,
        addedLeafIndices: commitBytes[0] === 0xcc ? [2] : [],
        removedLeafIndices: removedSelf ? [1] : [],
      };
    }
    exportGroupInfo(groupId: Uint8Array): Uint8Array {
      calls.exportGroupInfo.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      return Uint8Array.from([0xdd, ...groupId, 1]);
    }
    joinGroupByExternalCommit(groupInfoBytes: Uint8Array): {
      groupId: Uint8Array;
      commit: Uint8Array;
      epoch: bigint;
      groupInfo: Uint8Array;
    } {
      calls.joinGroupByExternalCommit.push(groupInfoBytes);
      if (groupInfoBytes.length < 4 || groupInfoBytes[0] !== 0xdd) {
        throw new FakeNativeError('InvalidInput', { msg: 'expected MLS GroupInfo message' });
      }
      const groupId = groupInfoBytes.slice(1, 4);
      return {
        groupId,
        commit: Uint8Array.from([0xcf, ...groupId]),
        epoch: 2n,
        groupInfo: Uint8Array.from([0xdd, ...groupId, 2]),
      };
    }
    listGroupMembers(groupId: Uint8Array): { leafIndex: number; identityPublicKey: Uint8Array }[] {
      calls.listGroupMembers.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      return [{ leafIndex: 0, identityPublicKey: Uint8Array.from(this.keys.publicKey) }];
    }
    groupEpoch(groupId: Uint8Array): bigint {
      calls.groupEpoch.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      return 2n;
    }
    ownLeafIndex(groupId: Uint8Array): number {
      calls.ownLeafIndex.push(groupId);
      if (groupId[0] !== 0xaa) throw new FakeNativeError('UnknownGroup');
      return 0;
    }
    uniffiDestroy(): void {
      live.delete(this.id);
    }
  }
  return {
    Device,
    generateDevice: () => ({ publicKey: new Uint8Array(32).fill(++nextId % 250), secretKey: new Uint8Array(32).fill(7) }),
    signPublish: (...args: unknown[]) => {
      calls.sign.push(args);
      return new Uint8Array(64).fill(9);
    },
    verifyEnvelope: (deviceId: string, packages: Uint8Array[], _lastResort: Uint8Array, signature: Uint8Array, publicKey: Uint8Array) => {
      if (publicKey.length !== 32) throw new FakeNativeError('InvalidInput', { msg: 'bad key' });
      if (deviceId !== 'device-1' || signature.length !== 64 || packages.length === 0) throw new FakeNativeError('BadSignature');
    },
    validateKeyPackage: (b: Uint8Array) => {
      if (b[0] !== 0) throw new FakeNativeError('InvalidInput', { msg: 'not a key package' });
      return b[5] === 255;
    },
    oprfBlind: (inputs: string[]) => {
      calls.oprfBlind.push(inputs);
      if (inputs.some((s) => s.length === 0)) throw new FakeNativeError('InvalidInput', { msg: 'oprf input must not be empty' });
      return {
        blinded: inputs.map((s, i) => new Uint8Array(32).fill((s.charCodeAt(0) + i) & 0xff)),
        states: inputs.map((s) => Uint8Array.from([0x11, ...new TextEncoder().encode(s)])),
      };
    },
    oprfFinalize: (states: Uint8Array[], evaluated: Uint8Array[]) => {
      calls.oprfFinalize.push([states, evaluated]);
      if (states.length !== evaluated.length) throw new FakeNativeError('InvalidInput', { msg: 'length mismatch' });
      return states.map((st, i) => Uint8Array.from([...st.slice(0, 32), ...evaluated[i].slice(0, 32)]));
    },
    generateMediaKey: () => ({
      blobKey: new Uint8Array(32).fill(++nextId % 250),
      salt: new Uint8Array(16).fill((nextId + 1) % 250),
    }),
    encryptMediaChunk: (
      blobKey: Uint8Array,
      salt: Uint8Array,
      chunkIndex: bigint,
      isFinal: boolean,
      plaintext: Uint8Array,
    ) => {
      calls.encryptMediaChunk.push([blobKey, salt, chunkIndex, isFinal, plaintext]);
      if (blobKey.length !== 32) {
        throw new FakeNativeError('MediaIntegrity', { msg: 'invalid media key length: expected 32 bytes' });
      }
      if (salt.length !== 16) {
        throw new FakeNativeError('MediaIntegrity', { msg: 'invalid media salt length: expected 16 bytes' });
      }
      const tag = Uint8Array.of(blobKey[0], salt[0], Number(chunkIndex & 0xffn), isFinal ? 1 : 0);
      return Uint8Array.from([...plaintext, ...tag]);
    },
    decryptMediaChunk: (
      blobKey: Uint8Array,
      salt: Uint8Array,
      chunkIndex: bigint,
      isFinal: boolean,
      ciphertext: Uint8Array,
    ) => {
      calls.decryptMediaChunk.push([blobKey, salt, chunkIndex, isFinal, ciphertext]);
      if (blobKey.length !== 32 || salt.length !== 16 || ciphertext.length < 4) {
        throw new FakeNativeError('MediaIntegrity', { msg: 'media chunk authentication failed' });
      }
      const tag = ciphertext.slice(ciphertext.length - 4);
      if (tag[0] !== blobKey[0] || tag[1] !== salt[0] || tag[2] !== Number(chunkIndex & 0xffn) || tag[3] !== (isFinal ? 1 : 0)) {
        throw new FakeNativeError('MediaIntegrity', { msg: 'media chunk authentication failed' });
      }
      return ciphertext.slice(0, ciphertext.length - 4);
    },
    encryptMediaBlob: (plaintext: Uint8Array, chunkSize: number) => {
      calls.encryptMediaBlob.push([plaintext, chunkSize]);
      if (chunkSize <= 0) {
        throw new FakeNativeError('MediaIntegrity', { msg: 'invalid media chunk size: must be positive' });
      }
      const blobKey = new Uint8Array(32).fill(0x51);
      const salt = new Uint8Array(16).fill(0x61);
      const ciphertext = Uint8Array.from([...plaintext, 0x51, 0x61, 0, 1]);
      const ciphertextSha256 = new Uint8Array(32).fill(ciphertext.length & 0xff);
      return { blobKey, salt, ciphertext, ciphertextSha256, chunkSize };
    },
    decryptMediaBlob: (
      ciphertext: Uint8Array,
      blobKey: Uint8Array,
      salt: Uint8Array,
      expectedSha256: Uint8Array,
      chunkSize: number,
    ) => {
      calls.decryptMediaBlob.push([ciphertext, blobKey, salt, expectedSha256, chunkSize]);
      if (expectedSha256.length !== 32 || expectedSha256[0] !== (ciphertext.length & 0xff)) {
        throw new FakeNativeError('MediaIntegrity', { msg: 'media ciphertext sha256 mismatch' });
      }
      if (blobKey.length !== 32 || salt.length !== 16 || ciphertext.length < 4 || chunkSize <= 0) {
        throw new FakeNativeError('MediaIntegrity', { msg: 'media chunk authentication failed' });
      }
      return ciphertext.slice(0, ciphertext.length - 4);
    },
    sha256: (data: Uint8Array) => {
      calls.sha256.push(data);
      return new Uint8Array(32).fill(data.length & 0xff);
    },
    deriveCallKeyFromSecret: (exporterSecret: Uint8Array, epoch: bigint) => {
      calls.deriveCallKeyFromSecret.push([exporterSecret, epoch]);
      if (exporterSecret.length !== 32) {
        throw new FakeNativeError('InvalidInput', { msg: 'call exporter secret must be 32 bytes' });
      }
      if (epoch < 0n || epoch > 0xffff_ffffn) {
        throw new FakeNativeError('InvalidInput', { msg: 'call key epoch exceeds u32::MAX' });
      }
      const epochBuf = Buffer.alloc(4);
      epochBuf.writeUInt32BE(Number(epoch));
      const info = Buffer.concat([Buffer.from('wisetalk-call-v1', 'utf8'), epochBuf]);
      const okm = Buffer.from(hkdfSync('sha256', exporterSecret, Buffer.alloc(0), info, 32));
      return { epoch, keyBytes: new Uint8Array(okm), keyHex: okm.toString('hex') };
    },
    generateGroupMetaKey: () => new Uint8Array(randomBytes(32)),
    encryptGroupMetadata: (key: Uint8Array, conversationId: string, metaVersion: number, plaintext: Uint8Array) => {
      calls.encryptGroupMetadata.push([key, conversationId, metaVersion, plaintext]);
      if (key.length !== 32) throw new FakeNativeError('InvalidInput', { msg: 'group metadata key must be 32 bytes' });
      if (conversationId.length === 0) throw new FakeNativeError('InvalidInput', { msg: 'conversation_id must not be empty' });
      const nonce = randomBytes(12);
      const verBuf = Buffer.alloc(4);
      verBuf.writeUInt32BE(metaVersion);
      const aad = Buffer.concat([Buffer.from('wisetalk-group-meta-v1', 'utf8'), Buffer.from(conversationId, 'utf8'), verBuf]);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad);
      const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      return new Uint8Array(Buffer.concat([nonce, ct, tag]));
    },
    decryptGroupMetadata: (key: Uint8Array, conversationId: string, metaVersion: number, ciphertext: Uint8Array) => {
      calls.decryptGroupMetadata.push([key, conversationId, metaVersion, ciphertext]);
      if (key.length !== 32) throw new FakeNativeError('InvalidInput', { msg: 'group metadata key must be 32 bytes' });
      if (conversationId.length === 0) throw new FakeNativeError('InvalidInput', { msg: 'conversation_id must not be empty' });
      if (ciphertext.length < 28) throw new FakeNativeError('InvalidInput', { msg: 'group metadata ciphertext too short' });
      const verBuf = Buffer.alloc(4);
      verBuf.writeUInt32BE(metaVersion);
      const aad = Buffer.concat([Buffer.from('wisetalk-group-meta-v1', 'utf8'), Buffer.from(conversationId, 'utf8'), verBuf]);
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
        return new Uint8Array(Buffer.concat([decipher.update(ciphertext.subarray(12, ciphertext.length - 16)), decipher.final()]));
      } catch {
        throw new FakeNativeError('Mls', { msg: 'group metadata authentication failed' });
      }
    },
  };
});

const native = await import('./crypto.native');

beforeEach(() => {
  calls.sign.length = 0;
  calls.oprfBlind.length = 0;
  calls.oprfFinalize.length = 0;
  calls.encryptMediaChunk.length = 0;
  calls.decryptMediaChunk.length = 0;
  calls.encryptMediaBlob.length = 0;
  calls.decryptMediaBlob.length = 0;
  calls.sha256.length = 0;
  calls.exportCallKey.length = 0;
  calls.deriveCallKeyFromSecret.length = 0;
  calls.createGroup.length = 0;
  calls.stageAddMembers.length = 0;
  calls.stageRemoveMembers.length = 0;
  calls.stageSelfUpdate.length = 0;
  calls.mergePendingCommit.length = 0;
  calls.clearPendingCommit.length = 0;
  calls.processCommit.length = 0;
  calls.exportGroupInfo.length = 0;
  calls.joinGroupByExternalCommit.length = 0;
  calls.listGroupMembers.length = 0;
  calls.groupEpoch.length = 0;
  calls.ownLeafIndex.length = 0;
  calls.encryptGroupMetadata.length = 0;
  calls.decryptGroupMetadata.length = 0;
});

describe('generateDevice', () => {
  it('returns the identity key as Uint8Arrays and makes that Device the active one', async () => {
    const keys = await native.generateDevice();
    expect(keys.publicKey).toBeInstanceOf(Uint8Array);
    expect(keys.secretKey).toHaveLength(32);
    const [p] = await native.createKeyPackages(1);
    expect(p.bytes[4]).toBe(keys.publicKey[0]); // built by the Device of these keys
  });
});

describe('createKeyPackages', () => {
  it('returns n one-time packages flagged as not last-resort', async () => {
    await native.generateDevice();
    const pkgs = await native.createKeyPackages(100);
    expect(pkgs).toHaveLength(100);
    expect(pkgs.every((p) => p.lastResort === false && p.bytes instanceof Uint8Array)).toBe(true);
  });

  it('rejects a count that is not a non-negative integer, like the web build', async () => {
    await native.generateDevice();
    await expect(native.createKeyPackages(-1)).rejects.toThrow(RangeError);
    await expect(native.createKeyPackages(1.5)).rejects.toThrow(RangeError);
  });

  it('builds for the supplied keys and makes them active, reusing the Device for the same key bytes', async () => {
    const keys = await native.generateDevice();
    await native.generateDevice(); // another Device is now active
    const before = live.size;
    const [a] = await native.createKeyPackages(1, keys);
    expect(a.bytes[4]).toBe(keys.publicKey[0]);
    const afterFirst = live.size;
    await native.createKeyPackages(1, { publicKey: Uint8Array.from(keys.publicKey), secretKey: Uint8Array.from(keys.secretKey) });
    expect(live.size).toBe(afterFirst); // equal bytes, no new native Device
    expect(afterFirst).toBe(before); // the replaced Device was destroyed, not leaked
  });
});

describe('createLastResortKeyPackage', () => {
  it('returns one package flagged last-resort', async () => {
    await native.generateDevice();
    const last = await native.createLastResortKeyPackage();
    expect(last.lastResort).toBe(true);
    expect(last.bytes[5]).toBe(255);
  });
});

describe('without an active Device', () => {
  it('fails clearly instead of building from nothing', async () => {
    vi.resetModules();
    const fresh = await import('./crypto.native');
    await expect(fresh.createKeyPackages(1)).rejects.toThrow(/no active Device/);
    await expect(fresh.createLastResortKeyPackage()).rejects.toThrow(/no active Device/);
    await expect(fresh.exportDeviceState()).rejects.toThrow(/no active Device/);
  });
});

describe('device state persistence', () => {
  it('restores state into a fresh native Device, destroys the previous one, and exports the updated state', async () => {
    const keys = await native.generateDevice();
    const before = live.size;
    const saved = Uint8Array.of(87, 84, 77, 83, 1);
    await native.restoreDeviceState(keys, saved);
    expect(live.size).toBe(before); // replaced Device was destroyed
    expect(await native.exportDeviceState()).toEqual(saved);

    await native.createKeyPackages(2, keys); // reuses restored Device
    expect(await native.exportDeviceState()).toEqual(Uint8Array.of(87, 84, 77, 83, 1, 2));
  });

  it('wraps native errors when restoring invalid state', async () => {
    const keys = await native.generateDevice();
    await expect(native.restoreDeviceState(keys, Uint8Array.of(1, 2))).rejects.toThrow(/^CryptoError: bad state/);
  });
});

describe('signPublish', () => {
  it('passes keys, device id, one-time packages in order and the last-resort package to the module', async () => {
    const keys = await native.generateDevice();
    const one = await native.createKeyPackages(3);
    const last = await native.createLastResortKeyPackage();
    const env = await native.signPublish(keys, 'device-1', [last, ...one]);
    expect(env.deviceId).toBe('device-1');
    expect(env.packages).toEqual(one.map((p) => p.bytes));
    expect(env.lastResort).toEqual(last.bytes);
    expect(env.signature).toHaveLength(64);
    const [k, id, pkgs, lr] = calls.sign[0] as [Keys, string, Uint8Array[], Uint8Array];
    expect(k).toEqual(keys);
    expect(id).toBe('device-1');
    expect(pkgs).toEqual(one.map((p) => p.bytes));
    expect(lr).toEqual(last.bytes);
  });

  it('refuses a publish without exactly one last-resort package, before calling the module', async () => {
    const keys = await native.generateDevice();
    const one = await native.createKeyPackages(2);
    const last = await native.createLastResortKeyPackage();
    await expect(native.signPublish(keys, 'd', one)).rejects.toThrow(/last-resort/);
    await expect(native.signPublish(keys, 'd', [...one, last, last])).rejects.toThrow(/last-resort/);
    expect(calls.sign).toHaveLength(0);
  });
});

describe('errors', () => {
  it('surface as an Error whose message starts with CryptoError: and carries the Rust message', async () => {
    const keys = await native.generateDevice();
    const bad = { publicKey: keys.publicKey, secretKey: new Uint8Array(31) };
    await expect(native.createKeyPackages(1, bad)).rejects.toThrow(/^CryptoError: .*identity key must be 32 \+ 32 bytes/);
  });

  it('keep the native error as the cause', async () => {
    await native.generateDevice();
    const err = await native.validateKeyPackage(Uint8Array.from([1, 2, 3])).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).cause).toBeInstanceOf(FakeNativeError);
  });
});

describe('validateKeyPackage', () => {
  it('resolves to whether the package is last-resort', async () => {
    await native.generateDevice();
    const [p] = await native.createKeyPackages(1);
    const last = await native.createLastResortKeyPackage();
    expect(await native.validateKeyPackage(p.bytes)).toBe(false);
    expect(await native.validateKeyPackage(last.bytes)).toBe(true);
  });
});

describe('verifyEnvelope', () => {
  const env = (over: object = {}) => ({
    deviceId: 'device-1',
    packages: [Uint8Array.of(1)],
    lastResort: Uint8Array.of(2),
    signature: new Uint8Array(64),
    ...over,
  });

  it('is true when the module accepts and false when it reports a bad signature', async () => {
    const key = new Uint8Array(32);
    expect(await native.verifyEnvelope(env(), key)).toBe(true);
    expect(await native.verifyEnvelope(env({ deviceId: 'device-2' }), key)).toBe(false);
    expect(await native.verifyEnvelope(env({ signature: new Uint8Array(63) }), key)).toBe(false);
  });

  it('rejects, rather than answering false, when the input is malformed', async () => {
    await expect(native.verifyEnvelope(env(), new Uint8Array(5))).rejects.toThrow(/^CryptoError: bad key/);
  });
});

describe('MLS 1:1 conversations (M4 S1b)', () => {
  it('re-exports UnknownGroupError from crypto.ts', () => {
    expect(native.UnknownGroupError).toBe(UnknownGroupError);
  });

  it('creates a conversation, joins from Welcome, and encrypts/decrypts with number epochs and Uint8Array payloads', async () => {
    await native.generateDevice();
    // Use subarray views over a larger ArrayBuffer to verify slice boundaries are preserved.
    const backing = new Uint8Array([0xff, 0xfe, 1, 2, 3, 4, 0xfd]).buffer;
    const peerKpView = new Uint8Array(backing, 2, 4);

    const created = await native.createConversation(peerKpView);
    expect(created.groupId).toBeInstanceOf(Uint8Array);
    expect(created.welcome).toBeInstanceOf(Uint8Array);
    expect(created.commit).toBeInstanceOf(Uint8Array);
    expect(created.groupId[2]).toBe(1); // first byte of the subarray, not the backing buffer

    const joined = await native.joinFromWelcome(created.welcome);
    expect(joined.groupId).toEqual(created.groupId);
    expect(typeof joined.epoch).toBe('number');
    expect(joined.epoch).toBe(1);

    const plaintextBuf = new Uint8Array([99, 10, 20, 30, 88]).buffer;
    const plaintextView = new Uint8Array(plaintextBuf, 1, 3);
    const enc = await native.encryptMessage(created.groupId, plaintextView);
    expect(enc.ciphertext).toBeInstanceOf(Uint8Array);
    expect(typeof enc.epoch).toBe('number');
    expect(enc.epoch).toBe(1);

    const dec = await native.decryptMessage(joined.groupId, enc.ciphertext);
    expect(dec.plaintext).toEqual(Uint8Array.of(10, 20, 30));
    expect(dec.senderLeafIndex).toBe(1);
    expect(typeof dec.epoch).toBe('number');
    expect(dec.epoch).toBe(1);
  });

  it('maps UnknownGroup uniffi errors from decryptMessage and encryptMessage to UnknownGroupError with cause', async () => {
    await native.generateDevice();
    const unknownGroup = Uint8Array.of(0x99, 1, 2);

    const decErr = await native.decryptMessage(unknownGroup, Uint8Array.of(1, 2, 3)).catch((e: unknown) => e);
    expect(decErr).toBeInstanceOf(UnknownGroupError);
    expect((decErr as Error).cause).toBeInstanceOf(FakeNativeError);

    const encErr = await native.encryptMessage(unknownGroup, Uint8Array.of(1, 2, 3)).catch((e: unknown) => e);
    expect(encErr).toBeInstanceOf(UnknownGroupError);
    expect((encErr as Error).cause).toBeInstanceOf(FakeNativeError);
  });

  it('wraps non-UnknownGroup MLS errors as CryptoError', async () => {
    await native.generateDevice();
    await expect(native.createConversation(new Uint8Array(0))).rejects.toThrow(/^CryptoError: empty peer key package/);
    await expect(native.joinFromWelcome(Uint8Array.of(1, 2))).rejects.toThrow(/^CryptoError: bad welcome/);
    await expect(native.decryptMessage(Uint8Array.of(0xaa, 1, 2), Uint8Array.of(1))).rejects.toThrow(/^CryptoError: short ciphertext/);
  });

  it('requires an active Device for MLS group operations', async () => {
    vi.resetModules();
    const fresh = await import('./crypto.native');
    await expect(fresh.createConversation(Uint8Array.of(1))).rejects.toThrow(/no active Device/);
    await expect(fresh.joinFromWelcome(Uint8Array.of(0xbb, 1, 2, 3))).rejects.toThrow(/no active Device/);
    await expect(fresh.encryptMessage(Uint8Array.of(0xaa, 1, 2), Uint8Array.of(1))).rejects.toThrow(/no active Device/);
    await expect(fresh.decryptMessage(Uint8Array.of(0xaa, 1, 2), Uint8Array.of(1, 2, 3))).rejects.toThrow(/no active Device/);
  });
});

describe('RFC 9497 OPRF (M4 S1b)', () => {
  it('forwards oprfBlind and oprfFinalize arguments and returns Uint8Array batches', async () => {
    const inputs = ['+380501234567', '+380671112233'];
    const { blinded, states } = await native.oprfBlind(inputs);
    expect(calls.oprfBlind).toEqual([inputs]);
    expect(blinded).toHaveLength(2);
    expect(states).toHaveLength(2);
    expect(blinded[0]).toBeInstanceOf(Uint8Array);
    expect(states[0]).toBeInstanceOf(Uint8Array);

    const evaluated = [new Uint8Array(32).fill(0x22), new Uint8Array(32).fill(0x33)];
    const tokens = await native.oprfFinalize(states, evaluated);
    expect(calls.oprfFinalize).toHaveLength(1);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toBeInstanceOf(Uint8Array);
  });

  it('wraps native OPRF errors as CryptoError', async () => {
    await expect(native.oprfBlind([''])).rejects.toThrow(/^CryptoError: oprf input must not be empty/);
    await expect(native.oprfFinalize([Uint8Array.of(1)], [])).rejects.toThrow(/^CryptoError: length mismatch/);
  });
});

describe('Media Blob chunked AEAD (M5 S1b)', () => {
  it('re-exports MEDIA_CHUNK_SIZE, MEDIA_VERSION, and MediaIntegrityError from crypto.ts', () => {
    expect(native.MEDIA_CHUNK_SIZE).toBe(MEDIA_CHUNK_SIZE);
    expect(native.MEDIA_VERSION).toBe(MEDIA_VERSION);
    expect(native.MediaIntegrityError).toBe(MediaIntegrityError);
  });

  it('generateMediaKey returns 32-byte blobKey and 16-byte salt', async () => {
    const key = await native.generateMediaKey();
    expect(key.blobKey).toBeInstanceOf(Uint8Array);
    expect(key.blobKey).toHaveLength(32);
    expect(key.salt).toBeInstanceOf(Uint8Array);
    expect(key.salt).toHaveLength(16);
  });

  it('sha256 preserves subarray boundaries and returns a 32-byte digest', async () => {
    const backing = new Uint8Array([0xff, 1, 2, 3, 0xee]).buffer;
    const view = new Uint8Array(backing, 1, 3);
    const digest = await native.sha256(view);
    expect(digest).toBeInstanceOf(Uint8Array);
    expect(digest).toHaveLength(32);
    expect(calls.sha256).toHaveLength(1);
    expect(calls.sha256[0]).toEqual(Uint8Array.of(1, 2, 3));
  });

  it('encryptMediaChunk and decryptMediaChunk forward bigint chunkIndex, preserve subarrays, and round-trip', async () => {
    const key = await native.generateMediaKey();
    const backing = new Uint8Array([0xaa, 10, 20, 30, 0xbb]).buffer;
    const ptView = new Uint8Array(backing, 1, 3);

    const ct = await native.encryptMediaChunk(key.blobKey, key.salt, 2, true, ptView);
    expect(calls.encryptMediaChunk).toHaveLength(1);
    expect(calls.encryptMediaChunk[0][2]).toBe(2n);
    expect(calls.encryptMediaChunk[0][3]).toBe(true);
    expect(calls.encryptMediaChunk[0][4]).toEqual(Uint8Array.of(10, 20, 30));

    const pt = await native.decryptMediaChunk(key.blobKey, key.salt, 2, true, ct);
    expect(calls.decryptMediaChunk[0][2]).toBe(2n);
    expect(pt).toEqual(Uint8Array.of(10, 20, 30));
  });

  it('encryptMediaBlob and decryptMediaBlob default chunkSize to MEDIA_CHUNK_SIZE and round-trip', async () => {
    const backing = new Uint8Array([0x99, 4, 5, 6, 7, 0x88]).buffer;
    const ptView = new Uint8Array(backing, 1, 4);

    const enc = await native.encryptMediaBlob(ptView);
    expect(calls.encryptMediaBlob).toHaveLength(1);
    expect(calls.encryptMediaBlob[0][0]).toEqual(Uint8Array.of(4, 5, 6, 7));
    expect(calls.encryptMediaBlob[0][1]).toBe(MEDIA_CHUNK_SIZE);
    expect(enc.chunkSize).toBe(MEDIA_CHUNK_SIZE);

    const dec = await native.decryptMediaBlob(enc.ciphertext, enc.blobKey, enc.salt, enc.ciphertextSha256);
    expect(calls.decryptMediaBlob[0][4]).toBe(MEDIA_CHUNK_SIZE);
    expect(dec).toEqual(Uint8Array.of(4, 5, 6, 7));
  });

  it('maps native MediaIntegrity errors to MediaIntegrityError with cause', async () => {
    const key = await native.generateMediaKey();
    const ct = await native.encryptMediaChunk(key.blobKey, key.salt, 0, false, Uint8Array.of(1, 2));

    const chunkDecErr = await native.decryptMediaChunk(key.blobKey, key.salt, 0, true, ct).catch((e: unknown) => e);
    expect(chunkDecErr).toBeInstanceOf(MediaIntegrityError);
    expect((chunkDecErr as Error).cause).toBeInstanceOf(FakeNativeError);

    const chunkEncErr = await native
      .encryptMediaChunk(new Uint8Array(31), key.salt, 0, true, Uint8Array.of(1))
      .catch((e: unknown) => e);
    expect(chunkEncErr).toBeInstanceOf(MediaIntegrityError);
    expect((chunkEncErr as Error).cause).toBeInstanceOf(FakeNativeError);

    const blobDecErr = await native
      .decryptMediaBlob(ct, key.blobKey, key.salt, new Uint8Array(32).fill(0xff))
      .catch((e: unknown) => e);
    expect(blobDecErr).toBeInstanceOf(MediaIntegrityError);
    expect((blobDecErr as Error).cause).toBeInstanceOf(FakeNativeError);
  });

  it('rejects invalid chunkIndex and chunkSize with MediaIntegrityError before calling native', async () => {
    const key = await native.generateMediaKey();
    await expect(native.encryptMediaChunk(key.blobKey, key.salt, -1, true, Uint8Array.of(1))).rejects.toBeInstanceOf(
      MediaIntegrityError,
    );
    await expect(native.decryptMediaChunk(key.blobKey, key.salt, 1.5, true, Uint8Array.of(1))).rejects.toBeInstanceOf(
      MediaIntegrityError,
    );
    await expect(native.encryptMediaBlob(Uint8Array.of(1), 0)).rejects.toBeInstanceOf(MediaIntegrityError);
    await expect(native.encryptMediaBlob(Uint8Array.of(1), 0x1_0000_0000)).rejects.toBeInstanceOf(MediaIntegrityError);
    await expect(
      native.decryptMediaBlob(Uint8Array.of(1), key.blobKey, key.salt, new Uint8Array(32), -4),
    ).rejects.toBeInstanceOf(MediaIntegrityError);
    expect(calls.encryptMediaChunk).toHaveLength(0);
    expect(calls.decryptMediaChunk).toHaveLength(0);
    expect(calls.encryptMediaBlob).toHaveLength(0);
    expect(calls.decryptMediaBlob).toHaveLength(0);
  });
});

describe('MLS call-key exporter (M6 S1b)', () => {
  it('re-exports CALL_EXPORTER_LABEL and CALL_HKDF_INFO_PREFIX from crypto.ts', () => {
    expect(native.CALL_EXPORTER_LABEL).toBe(CALL_EXPORTER_LABEL);
    expect(native.CALL_HKDF_INFO_PREFIX).toBe(CALL_HKDF_INFO_PREFIX);
  });

  it('deriveCallKeyFromSecret matches call-key-vectors.json byte-for-byte with web WASM and preserves subarrays', async () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/call-key-vectors.json'), 'utf8')) as {
      format: string;
      exporterLabel: string;
      hkdfInfoPrefix: string;
      keyLengthBytes: number;
      vectors: {
        name: string;
        exporterSecretHex: string;
        epoch: number;
        expectedKeyHex: string;
      }[];
    };

    expect(fixture.format).toBe('wisetalk.call-key/v1');
    expect(fixture.vectors).toHaveLength(5);

    for (const v of fixture.vectors) {
      const secret = new Uint8Array(Buffer.from(v.exporterSecretHex, 'hex'));
      // Wrap in a larger ArrayBuffer to verify subarray boundary preservation.
      const backing = new Uint8Array(secret.length + 2);
      backing[0] = 0xfe;
      backing.set(secret, 1);
      backing[backing.length - 1] = 0xed;
      const secretView = new Uint8Array(backing.buffer, 1, secret.length);

      const nativeMat = await native.deriveCallKeyFromSecret(secretView, v.epoch);
      const webMat = await webDeriveCallKeyFromSecret(secret, v.epoch);

      expect(typeof nativeMat.epoch).toBe('number');
      expect(nativeMat.epoch, `${v.name} epoch`).toBe(v.epoch);
      expect(nativeMat.keyBytes, `${v.name} keyBytes`).toBeInstanceOf(Uint8Array);
      expect(nativeMat.keyBytes, `${v.name} keyBytes len`).toHaveLength(32);
      expect(nativeMat.keyHex, `${v.name} fixture parity`).toBe(v.expectedKeyHex);
      expect(nativeMat.keyHex, `${v.name} web WASM keyHex parity`).toBe(webMat.keyHex);
      expect(nativeMat.keyBytes, `${v.name} web WASM keyBytes parity`).toEqual(webMat.keyBytes);
    }

    expect(calls.deriveCallKeyFromSecret).toHaveLength(5);
    expect(calls.deriveCallKeyFromSecret[0][0]).toHaveLength(32);
    expect(calls.deriveCallKeyFromSecret[0][1]).toBe(0n);
    expect(calls.deriveCallKeyFromSecret[4][1]).toBe(0xffff_ffffn);
  });

  it('rejects out-of-range epochs before calling native and wraps invalid secret lengths as CryptoError', async () => {
    const validSecret = new Uint8Array(32).fill(0x11);
    await expect(native.deriveCallKeyFromSecret(validSecret, -1)).rejects.toThrow(/invalid input/i);
    await expect(native.deriveCallKeyFromSecret(validSecret, 1.5)).rejects.toThrow(/invalid input/i);
    await expect(native.deriveCallKeyFromSecret(validSecret, 0x1_0000_0000)).rejects.toThrow(/invalid input/i);
    await expect(native.deriveCallKeyFromSecret(validSecret, Number.NaN)).rejects.toThrow(/invalid input/i);
    expect(calls.deriveCallKeyFromSecret).toHaveLength(0);

    await expect(native.deriveCallKeyFromSecret(new Uint8Array(31), 1)).rejects.toThrow(
      /^CryptoError: call exporter secret must be 32 bytes/,
    );
  });

  it('exportCallKey forwards subarray groupId, returns number epoch + Uint8Array + hex, and maps UnknownGroupError', async () => {
    await native.generateDevice();
    const backing = new Uint8Array([0xff, 0xaa, 1, 2, 0xee]).buffer;
    const groupIdView = new Uint8Array(backing, 1, 3);

    const mat = await native.exportCallKey(groupIdView);
    expect(calls.exportCallKey).toHaveLength(1);
    expect(calls.exportCallKey[0]).toEqual(Uint8Array.of(0xaa, 1, 2));
    expect(typeof mat.epoch).toBe('number');
    expect(mat.epoch).toBe(1);
    expect(mat.keyBytes).toBeInstanceOf(Uint8Array);
    expect(mat.keyBytes).toHaveLength(32);
    expect(mat.keyHex).toMatch(/^[0-9a-f]{64}$/);

    const err = await native.exportCallKey(Uint8Array.of(0x99, 1, 2)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnknownGroupError);
    expect((err as Error).cause).toBeInstanceOf(FakeNativeError);
  });

  it('exportCallKey requires an active Device', async () => {
    vi.resetModules();
    const fresh = await import('./crypto.native');
    await expect(fresh.exportCallKey(Uint8Array.of(0xaa, 1, 2))).rejects.toThrow(/no active Device/);
  });
});

describe('Group Metadata AEAD (M7 S1b)', () => {
  it('re-exports GROUP_META_AAD_PREFIX and GROUP_META_KEY_LEN from crypto.ts', () => {
    expect(native.GROUP_META_AAD_PREFIX).toBe(GROUP_META_AAD_PREFIX);
    expect(native.GROUP_META_KEY_LEN).toBe(GROUP_META_KEY_LEN);
  });

  it('generateGroupMetaKey returns fresh 32-byte Uint8Arrays', async () => {
    const k1 = await native.generateGroupMetaKey();
    const k2 = await native.generateGroupMetaKey();
    expect(k1).toBeInstanceOf(Uint8Array);
    expect(k1).toHaveLength(32);
    expect(k2).toHaveLength(32);
    expect(Buffer.from(k1).equals(Buffer.from(k2))).toBe(false);
  });

  it('matches group-meta-vectors.json byte-for-byte with web WASM and preserves subarray boundaries', async () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/group-meta-vectors.json'), 'utf8')) as {
      format: string;
      aadPrefix: string;
      vectors: {
        name: string;
        keyHex: string;
        nonceHex: string;
        conversationId: string;
        metaVersion: number;
        plaintextHex: string;
        ciphertextHex: string;
      }[];
    };

    expect(fixture.format).toBe('wisetalk.group-meta-aead/v1');
    expect(fixture.vectors).toHaveLength(4);

    for (const v of fixture.vectors) {
      const key = new Uint8Array(Buffer.from(v.keyHex, 'hex'));
      const pt = new Uint8Array(Buffer.from(v.plaintextHex, 'hex'));
      const fixtureCt = new Uint8Array(Buffer.from(v.ciphertextHex, 'hex'));

      // Subarray views over padded ArrayBuffers to verify strictByteArrays boundary preservation.
      const keyBacking = new Uint8Array([0xfe, ...key, 0xed]);
      const ptBacking = new Uint8Array([0xfe, ...pt, 0xed]);
      const ctBacking = new Uint8Array([0xfe, ...fixtureCt, 0xed]);
      const keyView = new Uint8Array(keyBacking.buffer, 1, key.length);
      const ptView = new Uint8Array(ptBacking.buffer, 1, pt.length);
      const ctView = new Uint8Array(ctBacking.buffer, 1, fixtureCt.length);

      const nativeDec = await native.decryptGroupMetadata(keyView, v.conversationId, v.metaVersion, ctView);
      const webDec = await webDecryptGroupMetadata(key, v.conversationId, v.metaVersion, fixtureCt);
      expect(nativeDec, `${v.name} native decrypt`).toEqual(pt);
      expect(nativeDec, `${v.name} web parity`).toEqual(webDec);

      const nativeCt = await native.encryptGroupMetadata(keyView, v.conversationId, v.metaVersion, ptView);
      expect(await webDecryptGroupMetadata(key, v.conversationId, v.metaVersion, nativeCt), `${v.name} web decrypts native`).toEqual(pt);

      const webCt = await webEncryptGroupMetadata(key, v.conversationId, v.metaVersion, pt);
      expect(await native.decryptGroupMetadata(keyView, v.conversationId, v.metaVersion, webCt), `${v.name} native decrypts web`).toEqual(pt);
    }

    expect(calls.encryptGroupMetadata).toHaveLength(4);
    expect(calls.encryptGroupMetadata[0][0]).toHaveLength(32);
    expect(calls.encryptGroupMetadata[3][2]).toBe(4294967295);
  });

  it('rejects out-of-range metaVersion with RangeError before calling native and wraps native errors as CryptoError', async () => {
    const key = new Uint8Array(32).fill(0x11);
    const pt = Uint8Array.of(1, 2, 3);
    await expect(native.encryptGroupMetadata(key, 'conv-1', -1, pt)).rejects.toThrow(RangeError);
    await expect(native.encryptGroupMetadata(key, 'conv-1', 1.5, pt)).rejects.toThrow(RangeError);
    await expect(native.encryptGroupMetadata(key, 'conv-1', 0x1_0000_0000, pt)).rejects.toThrow(RangeError);
    await expect(native.decryptGroupMetadata(key, 'conv-1', -1, new Uint8Array(32))).rejects.toThrow(RangeError);
    expect(calls.encryptGroupMetadata).toHaveLength(0);
    expect(calls.decryptGroupMetadata).toHaveLength(0);

    await expect(native.encryptGroupMetadata(new Uint8Array(31), 'conv-1', 1, pt)).rejects.toThrow(
      /^CryptoError: group metadata key must be 32 bytes/,
    );
    await expect(native.decryptGroupMetadata(key, 'conv-1', 1, new Uint8Array(32))).rejects.toThrow(
      /^CryptoError: group metadata authentication failed/,
    );
  });
});

describe('Multi-member MLS group lifecycle & External Commits (M7 S1b)', () => {
  it('handles 0-peer and multi-peer createGroup, staged commits, External Commit, and queries with number epochs and subarray safety', async () => {
    const keys = await native.generateDevice();

    // 0-peer group omits welcome and starts at epoch 0.
    const solo = await native.createGroup([]);
    expect(solo.groupId).toBeInstanceOf(Uint8Array);
    expect(solo.epoch).toBe(0);
    expect(typeof solo.epoch).toBe('number');
    expect('welcome' in solo).toBe(false);
    expect(solo.groupInfo).toBeInstanceOf(Uint8Array);

    // Multi-peer group preserves subarray boundaries on memberKeyPackages.
    const kpBacking = new Uint8Array([0xff, 10, 20, 30, 0xee]).buffer;
    const kpView = new Uint8Array(kpBacking, 1, 3);
    const created = await native.createGroup([kpView]);
    expect(created.epoch).toBe(1);
    expect(created.welcome).toBeInstanceOf(Uint8Array);
    expect(calls.createGroup[1][0]).toEqual(Uint8Array.of(10, 20, 30));

    const gidBacking = new Uint8Array([0xfe, ...created.groupId, 0xed]).buffer;
    const gidView = new Uint8Array(gidBacking, 1, created.groupId.length);

    const stagedAdd = await native.stageAddMembers(gidView, [kpView]);
    expect(stagedAdd.newEpoch).toBe(2);
    expect(typeof stagedAdd.newEpoch).toBe('number');
    expect(stagedAdd.commit).toBeInstanceOf(Uint8Array);
    expect(stagedAdd.welcome).toBeInstanceOf(Uint8Array);
    expect(stagedAdd.groupInfo).toBeInstanceOf(Uint8Array);
    expect(calls.stageAddMembers[0][0]).toEqual(created.groupId);
    expect(calls.stageAddMembers[0][1][0]).toEqual(Uint8Array.of(10, 20, 30));

    await native.clearPendingCommit(gidView);
    expect(calls.clearPendingCommit[0]).toEqual(created.groupId);

    const stagedRemove = await native.stageRemoveMembers(gidView, [1]);
    expect(stagedRemove.newEpoch).toBe(2);
    expect(typeof stagedRemove.newEpoch).toBe('number');

    const stagedUpdate = await native.stageSelfUpdate(gidView);
    expect(stagedUpdate.newEpoch).toBe(2);

    const merged = await native.mergePendingCommit(gidView);
    expect(merged.epoch).toBe(2);
    expect(typeof merged.epoch).toBe('number');
    expect(merged.groupInfo).toBeInstanceOf(Uint8Array);

    const processed = await native.processCommit(gidView, stagedRemove.commit);
    expect(processed.epoch).toBe(2);
    expect(typeof processed.epoch).toBe('number');
    expect(processed.removedSelf).toBe(true);
    expect(processed.removedLeafIndices).toEqual([1]);
    expect(processed.addedLeafIndices).toEqual([]);

    const gi = await native.exportGroupInfo(gidView);
    expect(gi).toBeInstanceOf(Uint8Array);

    const giBacking = new Uint8Array([0xfe, ...gi, 0xed]).buffer;
    const giView = new Uint8Array(giBacking, 1, gi.length);
    const ext = await native.joinGroupByExternalCommit(giView);
    expect(ext.groupId).toEqual(created.groupId);
    expect(ext.epoch).toBe(2);
    expect(typeof ext.epoch).toBe('number');
    expect(ext.commit).toBeInstanceOf(Uint8Array);
    expect(ext.groupInfo).toBeInstanceOf(Uint8Array);

    const members = await native.listGroupMembers(gidView);
    expect(members).toEqual([{ leafIndex: 0, identityPublicKey: keys.publicKey }]);
    expect(await native.groupEpoch(gidView)).toBe(2);
    expect(await native.ownLeafIndex(gidView)).toBe(0);
  });

  it('rejects invalid leafIndices with RangeError and maps UnknownGroup to UnknownGroupError', async () => {
    await native.generateDevice();
    const unknown = Uint8Array.of(0x99, 1, 2);

    await expect(native.stageRemoveMembers(Uint8Array.of(0xaa, 1, 2), [-1])).rejects.toThrow(RangeError);
    await expect(native.stageRemoveMembers(Uint8Array.of(0xaa, 1, 2), [1.5])).rejects.toThrow(RangeError);
    await expect(native.stageRemoveMembers(Uint8Array.of(0xaa, 1, 2), [0x1_0000_0000])).rejects.toThrow(RangeError);
    expect(calls.stageRemoveMembers).toHaveLength(0);

    await expect(native.groupEpoch(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    await expect(native.ownLeafIndex(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    await expect(native.listGroupMembers(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    await expect(native.exportGroupInfo(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    await expect(native.stageSelfUpdate(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    await expect(native.clearPendingCommit(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    await expect(native.mergePendingCommit(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    await expect(native.processCommit(unknown, Uint8Array.of(1))).rejects.toBeInstanceOf(UnknownGroupError);
  });

  it('requires an active Device for all group MLS operations', async () => {
    vi.resetModules();
    const fresh = await import('./crypto.native');
    const gid = Uint8Array.of(0xaa, 1, 2);
    await expect(fresh.createGroup([])).rejects.toThrow(/no active Device/);
    await expect(fresh.stageAddMembers(gid, [Uint8Array.of(1)])).rejects.toThrow(/no active Device/);
    await expect(fresh.stageRemoveMembers(gid, [1])).rejects.toThrow(/no active Device/);
    await expect(fresh.stageSelfUpdate(gid)).rejects.toThrow(/no active Device/);
    await expect(fresh.mergePendingCommit(gid)).rejects.toThrow(/no active Device/);
    await expect(fresh.clearPendingCommit(gid)).rejects.toThrow(/no active Device/);
    await expect(fresh.processCommit(gid, Uint8Array.of(1))).rejects.toThrow(/no active Device/);
    await expect(fresh.exportGroupInfo(gid)).rejects.toThrow(/no active Device/);
    await expect(fresh.joinGroupByExternalCommit(Uint8Array.of(0xdd, 1, 2, 3))).rejects.toThrow(/no active Device/);
    await expect(fresh.listGroupMembers(gid)).rejects.toThrow(/no active Device/);
    await expect(fresh.groupEpoch(gid)).rejects.toThrow(/no active Device/);
    await expect(fresh.ownLeafIndex(gid)).rejects.toThrow(/no active Device/);
  });
});
