import { hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CALL_EXPORTER_LABEL,
  CALL_HKDF_INFO_PREFIX,
  createConversation,
  createKeyPackages,
  deriveCallKeyFromSecret,
  exportCallKey,
  exportDeviceState,
  generateDevice,
  joinFromWelcome,
  restoreDeviceState,
  UnknownGroupError,
} from './crypto.web';

/** Independent node:crypto oracle for ADR 0012 call-key HKDF-SHA256 derivation. */
function nodeDeriveCallKey(exporterSecret: Uint8Array, epoch: number): { keyBytes: Uint8Array; keyHex: string } {
  const epochBuf = Buffer.alloc(4);
  epochBuf.writeUInt32BE(epoch);
  const info = Buffer.concat([Buffer.from(CALL_HKDF_INFO_PREFIX, 'utf8'), epochBuf]);
  const okm = Buffer.from(hkdfSync('sha256', exporterSecret, Buffer.alloc(0), info, 32));
  return { keyBytes: new Uint8Array(okm), keyHex: okm.toString('hex') };
}

describe('MLS call-key exporter (M6 S1)', () => {
  it('exposes ADR 0012 call-key constants', () => {
    expect(CALL_EXPORTER_LABEL).toBe('wisetalk-call');
    expect(CALL_HKDF_INFO_PREFIX).toBe('wisetalk-call-v1');
  });

  it('matches deterministic shared fixture call-key-vectors.json and node:crypto oracle', async () => {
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
    expect(fixture.exporterLabel).toBe(CALL_EXPORTER_LABEL);
    expect(fixture.hkdfInfoPrefix).toBe(CALL_HKDF_INFO_PREFIX);
    expect(fixture.keyLengthBytes).toBe(32);
    expect(fixture.vectors).toHaveLength(5);

    for (const v of fixture.vectors) {
      const secret = new Uint8Array(Buffer.from(v.exporterSecretHex, 'hex'));
      const got = await deriveCallKeyFromSecret(secret, v.epoch);
      const oracle = nodeDeriveCallKey(secret, v.epoch);

      expect(got.epoch, `${v.name} epoch`).toBe(v.epoch);
      expect(got.keyBytes, `${v.name} keyBytes`).toHaveLength(32);
      expect(got.keyHex, `${v.name} keyHex`).toMatch(/^[0-9a-f]{64}$/);
      expect(got.keyHex, `${v.name} matches fixture`).toBe(v.expectedKeyHex);
      expect(got.keyHex, `${v.name} matches oracle`).toBe(oracle.keyHex);
      expect(got.keyBytes, `${v.name} keyBytes matches oracle`).toEqual(oracle.keyBytes);
    }
  });

  it('derives distinct keys for different epochs with the same exporter secret', async () => {
    const secret = new Uint8Array(32).fill(0x5a);
    const e1 = await deriveCallKeyFromSecret(secret, 1);
    const e2 = await deriveCallKeyFromSecret(secret, 2);
    expect(e1.epoch).toBe(1);
    expect(e2.epoch).toBe(2);
    expect(e1.keyHex).not.toBe(e2.keyHex);
    expect(Buffer.from(e1.keyBytes).equals(Buffer.from(e2.keyBytes))).toBe(false);
  });

  it('rejects invalid exporter secret lengths and out-of-range epochs', async () => {
    await expect(deriveCallKeyFromSecret(new Uint8Array(31), 1)).rejects.toThrow(/invalid input/i);
    await expect(deriveCallKeyFromSecret(new Uint8Array(33), 1)).rejects.toThrow(/invalid input/i);
    await expect(deriveCallKeyFromSecret(new Uint8Array(32), -1)).rejects.toThrow(/invalid input/i);
    await expect(deriveCallKeyFromSecret(new Uint8Array(32), 1.5)).rejects.toThrow(/invalid input/i);
    await expect(deriveCallKeyFromSecret(new Uint8Array(32), 0x1_0000_0000)).rejects.toThrow(/invalid input/i);
  });

  it('derives identical 32-byte key and 64-char lowercase hex for Alice and Bob in the same MLS group', async () => {
    const bobKeys = await generateDevice();
    const [bobKp] = await createKeyPackages(1);
    const bobState = await exportDeviceState();

    const aliceKeys = await generateDevice();
    const created = await createConversation(bobKp.bytes);
    const aliceCallKey = await exportCallKey(created.groupId);
    const aliceState = await exportDeviceState();

    await restoreDeviceState(bobKeys, bobState);
    const joined = await joinFromWelcome(created.welcome);
    expect(joined.groupId).toEqual(created.groupId);
    const bobCallKey = await exportCallKey(joined.groupId);

    expect(aliceCallKey.epoch).toBe(1);
    expect(bobCallKey.epoch).toBe(1);
    expect(aliceCallKey.keyBytes).toHaveLength(32);
    expect(aliceCallKey.keyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(bobCallKey.keyHex).toBe(aliceCallKey.keyHex);
    expect(bobCallKey.keyBytes).toEqual(aliceCallKey.keyBytes);

    // Restored Alice still derives the exact same call key.
    await restoreDeviceState(aliceKeys, aliceState);
    const aliceRestoredKey = await exportCallKey(created.groupId);
    expect(aliceRestoredKey).toEqual(aliceCallKey);
  });

  it('derives different call keys for different MLS groups', async () => {
    await generateDevice();
    const [kp1, kp2] = await createKeyPackages(2);

    await generateDevice();
    const g1 = await createConversation(kp1.bytes);
    const g2 = await createConversation(kp2.bytes);

    const k1 = await exportCallKey(g1.groupId);
    const k2 = await exportCallKey(g2.groupId);
    expect(k1.epoch).toBe(1);
    expect(k2.epoch).toBe(1);
    expect(k1.keyHex).not.toBe(k2.keyHex);
    expect(Buffer.from(k1.keyBytes).equals(Buffer.from(k2.keyBytes))).toBe(false);
  });

  it('rejects with UnknownGroupError when groupId is unknown', async () => {
    await generateDevice();
    await expect(exportCallKey(new TextEncoder().encode('unknown-group-id'))).rejects.toBeInstanceOf(
      UnknownGroupError,
    );
  });
});
