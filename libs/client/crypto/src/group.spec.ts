import { createCipheriv, createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DeviceKeys } from './crypto-types';
import {
  clearPendingCommit,
  createGroup,
  createKeyPackages,
  decryptGroupMetadata,
  decryptMessage,
  encryptGroupMetadata,
  encryptMessage,
  exportDeviceState,
  exportGroupInfo,
  generateDevice,
  generateGroupMetaKey,
  GROUP_META_AAD_PREFIX,
  GROUP_META_KEY_LEN,
  groupEpoch,
  joinFromWelcome,
  joinGroupByExternalCommit,
  listGroupMembers,
  mergePendingCommit,
  ownLeafIndex,
  processCommit,
  restoreDeviceState,
  stageAddMembers,
  stageRemoveMembers,
  stageSelfUpdate,
  UnknownGroupError,
} from './crypto.web';

const enc = new TextEncoder();
const dec = new TextDecoder();

type PeerHandle = {
  keys: DeviceKeys;
  state: Uint8Array;
};

async function createPeer(): Promise<PeerHandle> {
  const keys = await generateDevice();
  const state = await exportDeviceState();
  return { keys, state };
}

async function withPeer<T>(peer: PeerHandle, fn: () => Promise<T>): Promise<T> {
  await restoreDeviceState(peer.keys, peer.state);
  try {
    return await fn();
  } finally {
    peer.state = await exportDeviceState();
  }
}

function buildMetaAad(conversationId: string, metaVersion: number): Buffer {
  const verBuf = Buffer.alloc(4);
  verBuf.writeUInt32BE(metaVersion);
  return Buffer.concat([
    Buffer.from(GROUP_META_AAD_PREFIX, 'utf8'),
    Buffer.from(conversationId, 'utf8'),
    verBuf,
  ]);
}

function nodeEncryptGroupMetadataWithNonce(
  key: Uint8Array,
  nonce: Uint8Array,
  conversationId: string,
  metaVersion: number,
  plaintext: Uint8Array,
): Uint8Array {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(buildMetaAad(conversationId, metaVersion));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return new Uint8Array(Buffer.concat([nonce, ct, tag]));
}

function nodeDecryptGroupMetadata(
  key: Uint8Array,
  conversationId: string,
  metaVersion: number,
  ciphertext: Uint8Array,
): Uint8Array {
  const nonce = ciphertext.subarray(0, 12);
  const ct = ciphertext.subarray(12, ciphertext.length - 16);
  const tag = ciphertext.subarray(ciphertext.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(buildMetaAad(conversationId, metaVersion));
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]));
}

describe('Multi-member MLS group lifecycle & External Commits (M7 S1)', () => {
  it('creates a 0-peer group at epoch 0 with GroupInfo and no Welcome', async () => {
    const alice = await createPeer();
    await withPeer(alice, async () => {
      const created = await createGroup([]);
      expect(created.groupId.length).toBeGreaterThan(0);
      expect(created.epoch).toBe(0);
      expect(created.welcome).toBeUndefined();
      expect(created.groupInfo.length).toBeGreaterThan(0);
      expect(await groupEpoch(created.groupId)).toBe(0);
      expect(await ownLeafIndex(created.groupId)).toBe(0);
      const members = await listGroupMembers(created.groupId);
      expect(members).toHaveLength(1);
      expect(members[0].leafIndex).toBe(0);
      expect(members[0].identityPublicKey).toEqual(alice.keys.publicKey);
    });
  });

  it('removes Charlie, rotates groupMetaKey, detects self-removal, and blocks post-removal decryption', async () => {
    const alice = await createPeer();
    const bob = await createPeer();
    const charlie = await createPeer();

    const [bobKp] = await withPeer(bob, () => createKeyPackages(1));
    const [charlieKp] = await withPeer(charlie, () => createKeyPackages(1));

    const created = await withPeer(alice, () => createGroup([bobKp.bytes, charlieKp.bytes]));
    expect(created.epoch).toBe(1);
    expect(created.welcome).toBeDefined();
    const welcome = created.welcome as Uint8Array;

    await withPeer(bob, async () => {
      const joined = await joinFromWelcome(welcome);
      expect(joined.groupId).toEqual(created.groupId);
      expect(joined.epoch).toBe(1);
    });
    const charlieLeaf = await withPeer(charlie, async () => {
      const joined = await joinFromWelcome(welcome);
      expect(joined.groupId).toEqual(created.groupId);
      return ownLeafIndex(created.groupId);
    });

    // Initial groupMetaKey shared with all three members.
    const oldMetaKey = await generateGroupMetaKey();
    const convId = 'conv-m7-removal';
    const metaV1 = await encryptGroupMetadata(oldMetaKey, convId, 1, enc.encode('{"title":"Weekend Trip","version":1}'));
    expect(dec.decode(await decryptGroupMetadata(oldMetaKey, convId, 1, metaV1))).toContain('Weekend Trip');

    // Alice stages Charlie's removal (epoch stays 1 until merge), merges to epoch 2, rotates groupMetaKey.
    const { staged, postMsg, rotatedMetaKey, metaV2 } = await withPeer(alice, async () => {
      const members = await listGroupMembers(created.groupId);
      expect(members).toHaveLength(3);
      const foundCharlie = members.find((m) => Buffer.from(m.identityPublicKey).equals(Buffer.from(charlie.keys.publicKey)));
      expect(foundCharlie?.leafIndex).toBe(charlieLeaf);

      const stagedRemove = await stageRemoveMembers(created.groupId, [charlieLeaf]);
      expect(stagedRemove.newEpoch).toBe(2);
      expect(await groupEpoch(created.groupId)).toBe(1);

      const merged = await mergePendingCommit(created.groupId);
      expect(merged.epoch).toBe(2);
      expect(merged.groupInfo.length).toBeGreaterThan(0);
      expect(await groupEpoch(created.groupId)).toBe(2);

      const msg = await encryptMessage(created.groupId, enc.encode('Secret after removal'));
      expect(msg.epoch).toBe(2);

      const newKey = await generateGroupMetaKey();
      const ctMeta = await encryptGroupMetadata(newKey, convId, 2, enc.encode('{"title":"After Removal","version":2}'));
      return { staged: stagedRemove, postMsg: msg, rotatedMetaKey: newKey, metaV2: ctMeta };
    });

    // Bob processes the Commit and decrypts both the post-removal message and rotated metadata.
    await withPeer(bob, async () => {
      const proc = await processCommit(created.groupId, staged.commit);
      expect(proc.epoch).toBe(2);
      expect(proc.removedSelf).toBe(false);
      expect(proc.removedLeafIndices).toEqual([charlieLeaf]);
      expect(proc.addedLeafIndices).toEqual([]);

      const decryptedMsg = await decryptMessage(created.groupId, postMsg.ciphertext);
      expect(dec.decode(decryptedMsg.plaintext)).toBe('Secret after removal');
      expect(decryptedMsg.epoch).toBe(2);

      const decryptedMeta = await decryptGroupMetadata(rotatedMetaKey, convId, 2, metaV2);
      expect(dec.decode(decryptedMeta)).toBe('{"title":"After Removal","version":2}');
    });

    // Charlie processes the Commit, detects removedSelf: true, and fails to decrypt both post-removal ciphertexts.
    await withPeer(charlie, async () => {
      const proc = await processCommit(created.groupId, staged.commit);
      expect(proc.removedSelf).toBe(true);
      expect(proc.removedLeafIndices).toEqual([charlieLeaf]);

      await expect(decryptMessage(created.groupId, postMsg.ciphertext)).rejects.toThrow();
      await expect(decryptGroupMetadata(oldMetaKey, convId, 2, metaV2)).rejects.toThrow();
    });
  });

  it('recovers cleanly from 409 EPOCH_CONFLICT via clearPendingCommit, drains competing Commit, and retries', async () => {
    const alice = await createPeer();
    const bob = await createPeer();
    const charlie = await createPeer();

    const [bobKp] = await withPeer(bob, () => createKeyPackages(1));
    const charlieKps = await withPeer(charlie, () => createKeyPackages(2));

    const created = await withPeer(alice, () => createGroup([bobKp.bytes]));
    await withPeer(bob, () => joinFromWelcome(created.welcome as Uint8Array));

    // Alice stages adding Charlie while Bob commits a competing self-update that wins epoch 2.
    await withPeer(alice, async () => {
      const losing = await stageAddMembers(created.groupId, [charlieKps[0].bytes]);
      expect(losing.newEpoch).toBe(2);
      expect(await groupEpoch(created.groupId)).toBe(1);
    });

    const bobCommit = await withPeer(bob, async () => {
      const staged = await stageSelfUpdate(created.groupId);
      expect(staged.newEpoch).toBe(2);
      const merged = await mergePendingCommit(created.groupId);
      expect(merged.epoch).toBe(2);
      return staged.commit;
    });

    // Alice clears pending commit, processes Bob's Commit, and retries adding Charlie at epoch 3.
    const retryStaged = await withPeer(alice, async () => {
      await clearPendingCommit(created.groupId);
      expect(await groupEpoch(created.groupId)).toBe(1);

      const proc = await processCommit(created.groupId, bobCommit);
      expect(proc.epoch).toBe(2);
      expect(proc.removedSelf).toBe(false);

      const retry = await stageAddMembers(created.groupId, [charlieKps[1].bytes]);
      expect(retry.newEpoch).toBe(3);
      const merged = await mergePendingCommit(created.groupId);
      expect(merged.epoch).toBe(3);
      return retry;
    });

    await withPeer(bob, async () => {
      const proc = await processCommit(created.groupId, retryStaged.commit);
      expect(proc.epoch).toBe(3);
      expect(proc.addedLeafIndices).toHaveLength(1);
    });

    await withPeer(charlie, async () => {
      const joined = await joinFromWelcome(retryStaged.welcome);
      expect(joined.epoch).toBe(3);
    });

    // Verify all three exchange E2EE messages on converged epoch 3.
    const msg = await withPeer(alice, () => encryptMessage(created.groupId, enc.encode('converged epoch 3')));
    const bobDec = await withPeer(bob, () => decryptMessage(created.groupId, msg.ciphertext));
    const charlieDec = await withPeer(charlie, () => decryptMessage(created.groupId, msg.ciphertext));
    expect(dec.decode(bobDec.plaintext)).toBe('converged epoch 3');
    expect(dec.decode(charlieDec.plaintext)).toBe('converged epoch 3');
  });

  it('joins via RFC 9420 §12.4.3 External Commit from exportGroupInfo and exchanges messages with Alice and Bob', async () => {
    const alice = await createPeer();
    const bob = await createPeer();
    const dave = await createPeer();

    const [bobKp] = await withPeer(bob, () => createKeyPackages(1));
    const created = await withPeer(alice, () => createGroup([bobKp.bytes]));
    await withPeer(bob, () => joinFromWelcome(created.welcome as Uint8Array));

    const groupInfo = await withPeer(alice, () => exportGroupInfo(created.groupId));
    const joined = await withPeer(dave, async () => {
      const res = await joinGroupByExternalCommit(groupInfo);
      expect(res.groupId).toEqual(created.groupId);
      expect(res.epoch).toBe(2);
      expect(res.commit.length).toBeGreaterThan(0);
      expect(res.groupInfo.length).toBeGreaterThan(0);
      const merged = await mergePendingCommit(res.groupId);
      expect(merged.epoch).toBe(2);
      return res;
    });

    const aliceProc = await withPeer(alice, () => processCommit(created.groupId, joined.commit));
    const bobProc = await withPeer(bob, () => processCommit(created.groupId, joined.commit));
    expect(aliceProc.epoch).toBe(2);
    expect(aliceProc.removedSelf).toBe(false);
    expect(aliceProc.addedLeafIndices).toHaveLength(1);
    expect(bobProc.addedLeafIndices).toEqual(aliceProc.addedLeafIndices);

    const fromDave = await withPeer(dave, () => encryptMessage(joined.groupId, enc.encode('hi from Dave')));
    expect(fromDave.epoch).toBe(2);
    expect(dec.decode((await withPeer(alice, () => decryptMessage(created.groupId, fromDave.ciphertext))).plaintext)).toBe(
      'hi from Dave',
    );
    expect(dec.decode((await withPeer(bob, () => decryptMessage(created.groupId, fromDave.ciphertext))).plaintext)).toBe(
      'hi from Dave',
    );

    const fromBob = await withPeer(bob, () => encryptMessage(created.groupId, enc.encode('welcome Dave')));
    expect(dec.decode((await withPeer(dave, () => decryptMessage(joined.groupId, fromBob.ciphertext))).plaintext)).toBe(
      'welcome Dave',
    );
  });

  it('throws UnknownGroupError for unknown groupId across group lifecycle queries', async () => {
    const alice = await createPeer();
    const unknown = enc.encode('missing-group-id');
    await withPeer(alice, async () => {
      await expect(groupEpoch(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
      await expect(ownLeafIndex(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
      await expect(listGroupMembers(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
      await expect(exportGroupInfo(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
      await expect(stageSelfUpdate(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
      await expect(clearPendingCommit(unknown)).rejects.toBeInstanceOf(UnknownGroupError);
    });
  });
});

describe('Group Metadata AEAD (M7 S1)', () => {
  it('exposes ADR 0013 constants and generates fresh 32-byte keys', async () => {
    expect(GROUP_META_KEY_LEN).toBe(32);
    expect(GROUP_META_AAD_PREFIX).toBe('wisetalk-group-meta-v1');
    const k1 = await generateGroupMetaKey();
    const k2 = await generateGroupMetaKey();
    expect(k1).toHaveLength(32);
    expect(k2).toHaveLength(32);
    expect(Buffer.from(k1).equals(Buffer.from(k2))).toBe(false);
  });

  it('matches group-meta-vectors.json byte-for-byte and matches independent node:crypto oracle', async () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/group-meta-vectors.json'), 'utf8')) as {
      format: string;
      cipher: string;
      aadPrefix: string;
      nonceLengthBytes: number;
      tagLengthBytes: number;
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
    expect(fixture.aadPrefix).toBe(GROUP_META_AAD_PREFIX);
    expect(fixture.vectors).toHaveLength(4);

    for (const v of fixture.vectors) {
      const key = new Uint8Array(Buffer.from(v.keyHex, 'hex'));
      const nonce = new Uint8Array(Buffer.from(v.nonceHex, 'hex'));
      const pt = new Uint8Array(Buffer.from(v.plaintextHex, 'hex'));
      const expectedCt = new Uint8Array(Buffer.from(v.ciphertextHex, 'hex'));

      // 1. WASM decrypts the fixture ciphertext byte-for-byte.
      const decPt = await decryptGroupMetadata(key, v.conversationId, v.metaVersion, expectedCt);
      expect(decPt, `${v.name} decrypt`).toEqual(pt);

      // 2. Independent node:crypto oracle produces identical fixture ciphertext.
      const oracleCt = nodeEncryptGroupMetadataWithNonce(key, nonce, v.conversationId, v.metaVersion, pt);
      expect(oracleCt, `${v.name} oracle`).toEqual(expectedCt);

      // 3. WASM encryptGroupMetadata uses a fresh nonce and matches node:crypto byte-for-byte for that nonce.
      const wasmCt = await encryptGroupMetadata(key, v.conversationId, v.metaVersion, pt);
      const wasmNonce = wasmCt.subarray(0, 12);
      const recomputed = nodeEncryptGroupMetadataWithNonce(key, wasmNonce, v.conversationId, v.metaVersion, pt);
      expect(wasmCt, `${v.name} wasm encrypt parity`).toEqual(recomputed);
      expect(nodeDecryptGroupMetadata(key, v.conversationId, v.metaVersion, wasmCt), `${v.name} node decrypt`).toEqual(pt);
    }
  });

  it('rejects tampering with ciphertext, conversationId, metaVersion, or key', async () => {
    const key = await generateGroupMetaKey();
    const ct = await encryptGroupMetadata(key, 'conv-tamper', 5, enc.encode('{"title":"Secret"}'));

    // Tamper ciphertext byte
    const flipped = Uint8Array.from(ct);
    flipped[flipped.length - 1] ^= 0x01;
    await expect(decryptGroupMetadata(key, 'conv-tamper', 5, flipped)).rejects.toThrow();

    // Tamper conversationId
    await expect(decryptGroupMetadata(key, 'conv-other', 5, ct)).rejects.toThrow();

    // Tamper metaVersion
    await expect(decryptGroupMetadata(key, 'conv-tamper', 6, ct)).rejects.toThrow();

    // Wrong key
    const wrongKey = await generateGroupMetaKey();
    await expect(decryptGroupMetadata(wrongKey, 'conv-tamper', 5, ct)).rejects.toThrow();

    // Invalid metaVersion range
    await expect(encryptGroupMetadata(key, 'conv-tamper', -1, enc.encode('x'))).rejects.toThrow(RangeError);
  });
});
