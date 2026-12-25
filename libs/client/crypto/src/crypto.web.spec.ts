import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DeviceKeys, Envelope, KeyPackage } from './crypto';
import {
  createConversation,
  createKeyPackages,
  createLastResortKeyPackage,
  decryptMessage,
  encryptMessage,
  exportDeviceState,
  generateDevice,
  joinFromWelcome,
  oprfBlind,
  oprfFinalize,
  restoreDeviceState,
  signPublish,
  UnknownGroupError,
  validateKeyPackage,
  verifyEnvelope,
} from './crypto.web';
import { oprfEvaluate, oprfHashDirect } from './oprf-server';

// Independent oracle: node:crypto's SHA-256 and Ed25519, no MLS and no WASM.
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function frame(b: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
}

function nodeVerifies(env: Envelope, publicKey: Uint8Array): boolean {
  const digest = createHash('sha256')
    .update(Buffer.concat([...env.packages, env.lastResort].map(frame)))
    .digest();
  const message = Buffer.concat([Buffer.from(env.deviceId, 'utf8'), digest]);
  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, publicKey]),
    format: 'der',
    type: 'spki',
  });
  return verify(null, message, key, env.signature);
}

async function publishable(n: number): Promise<{ keys: DeviceKeys; packages: KeyPackage[] }> {
  const keys = await generateDevice();
  const packages = [...(await createKeyPackages(n)), await createLastResortKeyPackage()];
  return { keys, packages };
}

describe('generateDevice', () => {
  it('returns a fresh 32-byte Ed25519 public key and 32-byte secret each call', async () => {
    const a = await generateDevice();
    const b = await generateDevice();
    expect(a.publicKey).toHaveLength(32);
    expect(a.secretKey).toHaveLength(32);
    expect(Buffer.from(a.publicKey).equals(Buffer.from(b.publicKey))).toBe(false);
  });
});

describe('key packages', () => {
  it('creates 100 one-time and 1 last-resort package that each parse and verify under the ship ciphersuite', async () => {
    await generateDevice();
    const one = await createKeyPackages(100);
    const last = await createLastResortKeyPackage();
    expect(one).toHaveLength(100);
    for (const p of one) {
      expect(p.lastResort).toBe(false);
      expect(await validateKeyPackage(p.bytes)).toBe(false);
    }
    expect(last.lastResort).toBe(true);
    expect(await validateKeyPackage(last.bytes)).toBe(true);
    expect(new Set(one.map((p) => Buffer.from(p.bytes).toString('base64'))).size).toBe(100);
  });

  it('rejects a package with a flipped byte', async () => {
    await generateDevice();
    const [p] = await createKeyPackages(1);
    const bad = Uint8Array.from(p.bytes);
    bad[bad.length - 1] ^= 1;
    await expect(validateKeyPackage(bad)).rejects.toThrow();
  });

  it('rejects a count that is not a non-negative integer', async () => {
    await generateDevice();
    await expect(createKeyPackages(-1)).rejects.toThrow(RangeError);
    await expect(createKeyPackages(1.5)).rejects.toThrow(RangeError);
  });

  it('creates packages for supplied keys and makes them active', async () => {
    const keys = await generateDevice();
    await generateDevice(); // another Device becomes active
    const [p] = await createKeyPackages(1, keys);
    const env = await signPublish(keys, 'device-1', [p, await createLastResortKeyPackage()]);
    expect(nodeVerifies(env, keys.publicKey)).toBe(true);
  });
});

describe('device state persistence', () => {
  it('exports and restores MLS state across a Device reset and grows when more packages are created', async () => {
    const keys = await generateDevice();
    await createKeyPackages(3);
    await createLastResortKeyPackage();
    const exported = await exportDeviceState();
    expect(exported).toBeInstanceOf(Uint8Array);
    expect(exported.length).toBeGreaterThan(9);

    // Switch to another Device to drop the in-memory provider, then restore.
    await generateDevice();
    await restoreDeviceState(keys, exported);
    expect(await exportDeviceState()).toEqual(exported);

    await createKeyPackages(2, keys);
    const grown = await exportDeviceState();
    expect(grown.length).toBeGreaterThan(exported.length);
  });

  it('rejects a corrupt state blob on restore', async () => {
    const keys = await generateDevice();
    await expect(restoreDeviceState(keys, new Uint8Array([1, 2, 3]))).rejects.toThrow(/CryptoError/);
  });
});

describe('signPublish', () => {
  it('produces an envelope whose Ed25519 signature node:crypto verifies over deviceId and the package hash', async () => {
    const { keys, packages } = await publishable(100);
    const env = await signPublish(keys, 'device-1', packages);
    expect(env.deviceId).toBe('device-1');
    expect(env.packages).toHaveLength(100);
    expect(env.signature).toHaveLength(64);
    expect(nodeVerifies(env, keys.publicKey)).toBe(true);
  });

  it('puts the last-resort package in lastResort and keeps one-time order', async () => {
    const { keys, packages } = await publishable(3);
    const env = await signPublish(keys, 'device-1', [packages[3], ...packages.slice(0, 3)]);
    expect(env.packages).toEqual(packages.slice(0, 3).map((p) => p.bytes));
    expect(env.lastResort).toEqual(packages[3].bytes);
  });

  it('fails verification when the device id, a package or the key changes', async () => {
    const { keys, packages } = await publishable(3);
    const env = await signPublish(keys, 'device-1', packages);
    expect(nodeVerifies({ ...env, deviceId: 'device-2' }, keys.publicKey)).toBe(false);
    const flipped = env.packages.map((p) => Uint8Array.from(p));
    flipped[0][10] ^= 1;
    expect(nodeVerifies({ ...env, packages: flipped }, keys.publicKey)).toBe(false);
    expect(nodeVerifies(env, (await generateDevice()).publicKey)).toBe(false);
  });

  it('refuses a publish without exactly one last-resort package', async () => {
    const { keys, packages } = await publishable(2);
    await expect(signPublish(keys, 'device-1', packages.slice(0, 2))).rejects.toThrow(/last-resort/);
    const twice = [...packages, packages[2]];
    await expect(signPublish(keys, 'device-1', twice)).rejects.toThrow(/last-resort/);
  });

  it('refuses packages that another Device signed', async () => {
    const { keys } = await publishable(1);
    const other = await publishable(1);
    await expect(signPublish(keys, 'device-1', other.packages)).rejects.toThrow();
  });
});

describe('verifyEnvelope', () => {
  it('accepts an envelope this Device signed and rejects it once the device id or a package changes', async () => {
    const { keys, packages } = await publishable(3);
    const env = await signPublish(keys, 'device-1', packages);
    expect(await verifyEnvelope(env, keys.publicKey)).toBe(true);
    expect(await verifyEnvelope({ ...env, deviceId: 'device-2' }, keys.publicKey)).toBe(false);
    const flipped = env.packages.map((p) => Uint8Array.from(p));
    flipped[1][10] ^= 1;
    expect(await verifyEnvelope({ ...env, packages: flipped }, keys.publicKey)).toBe(false);
  });

  it('rejects a signature of the wrong length instead of throwing', async () => {
    const { keys, packages } = await publishable(1);
    const env = await signPublish(keys, 'device-1', packages);
    expect(await verifyEnvelope({ ...env, signature: env.signature.slice(0, 63) }, keys.publicKey)).toBe(false);
  });
});

describe('shared envelope fixture (slice S7 contract)', () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, '../fixtures/envelope.v1.json'), 'utf8'),
  ) as {
    format: string;
    identityPublicKey: string;
    cases: {
      name: string;
      expect: 'accept' | 'reject';
      envelope: { deviceId: string; packages: string[]; lastResort: string; signature: string };
    }[];
  };
  const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

  it('gets the declared verdict for every case, checked with node:crypto only', () => {
    expect(fixture.format).toBe('wisetalk.publish-envelope/v1');
    const key = b64(fixture.identityPublicKey);
    expect(fixture.cases.length).toBeGreaterThanOrEqual(8);
    for (const c of fixture.cases) {
      const env: Envelope = {
        deviceId: c.envelope.deviceId,
        packages: c.envelope.packages.map(b64),
        lastResort: b64(c.envelope.lastResort),
        signature: b64(c.envelope.signature),
      };
      let ok = false;
      try {
        ok = nodeVerifies(env, key);
      } catch {
        ok = false; // malformed signature length: a reject, not an error
      }
      expect(ok, c.name).toBe(c.expect === 'accept');
    }
  });
});

describe('web build', () => {
  const generated = join(__dirname, 'generated');

  it('has no import.meta in the generated glue (Metro cannot parse it)', () => {
    const glue = readFileSync(join(generated, 'wt_crypto.js'), 'utf8');
    expect(glue).not.toContain('import.meta');
  });

  it('loads and runs the WASM without a network fetch (wasm inlined as base64)', async () => {
    const b64 = readFileSync(join(generated, 'wt_crypto_wasm_b64.js'), 'utf8');
    expect(b64.startsWith('export default "')).toBe(true);
    expect((await generateDevice()).publicKey).toHaveLength(32); // needs getrandom in the WASM
  });
});

describe('MLS 1:1 conversations (M4 S1)', () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  it('creates a conversation, joins from Welcome, exchanges messages bidirectionally, and survives state export/restore', async () => {
    // Bob generates identity + KeyPackage and persists his state.
    const bobKeys = await generateDevice();
    const [bobKp] = await createKeyPackages(1);
    let bobState = await exportDeviceState();

    // Alice generates identity, creates conversation with Bob's KeyPackage, and encrypts a message.
    const aliceKeys = await generateDevice();
    const created = await createConversation(bobKp.bytes);
    expect(created.groupId.length).toBeGreaterThan(0);
    expect(created.welcome.length).toBeGreaterThan(0);
    expect(created.commit.length).toBeGreaterThan(0);

    const a1 = await encryptMessage(created.groupId, enc.encode('hello bob from alice'));
    expect(a1.epoch).toBe(1);
    let aliceState = await exportDeviceState();

    // Switch to Bob (restored from state), join from Welcome, decrypt Alice's message, reply.
    await restoreDeviceState(bobKeys, bobState);
    const joined = await joinFromWelcome(created.welcome);
    expect(joined.groupId).toEqual(created.groupId);
    expect(joined.epoch).toBe(1);

    const d1 = await decryptMessage(joined.groupId, a1.ciphertext);
    expect(dec.decode(d1.plaintext)).toBe('hello bob from alice');
    expect(d1.epoch).toBe(1);

    const b1 = await encryptMessage(joined.groupId, enc.encode('hello alice from bob'));
    expect(b1.epoch).toBe(1);
    bobState = await exportDeviceState();

    // Simulate restart on Alice: restore from exported state, decrypt Bob's reply, send another.
    await restoreDeviceState(aliceKeys, aliceState);
    const d2 = await decryptMessage(created.groupId, b1.ciphertext);
    expect(dec.decode(d2.plaintext)).toBe('hello alice from bob');
    expect(d2.senderLeafIndex).not.toBe(d1.senderLeafIndex);

    const a2 = await encryptMessage(created.groupId, enc.encode('post-restart message'));
    aliceState = await exportDeviceState();

    // Simulate restart on Bob: restore from exported state and decrypt Alice's post-restart message.
    await restoreDeviceState(bobKeys, bobState);
    const d3 = await decryptMessage(joined.groupId, a2.ciphertext);
    expect(dec.decode(d3.plaintext)).toBe('post-restart message');
  });

  it('throws UnknownGroupError when ciphertext arrives before Welcome without corrupting state, then decrypts after joinFromWelcome', async () => {
    const bobKeys = await generateDevice();
    const [bobKp] = await createKeyPackages(1);
    const bobStateBefore = await exportDeviceState();

    await generateDevice(); // Alice
    const created = await createConversation(bobKp.bytes);
    const early = await encryptMessage(created.groupId, enc.encode('arrived before welcome'));

    // Switch to Bob before he has processed Welcome.
    await restoreDeviceState(bobKeys, bobStateBefore);
    await expect(decryptMessage(created.groupId, early.ciphertext)).rejects.toBeInstanceOf(UnknownGroupError);

    // State must remain uncorrupted.
    expect(await exportDeviceState()).toEqual(bobStateBefore);

    // Once Welcome is processed, decrypting the buffered ciphertext succeeds.
    const joined = await joinFromWelcome(created.welcome);
    expect(joined.groupId).toEqual(created.groupId);
    const decrypted = await decryptMessage(created.groupId, early.ciphertext);
    expect(dec.decode(decrypted.plaintext)).toBe('arrived before welcome');
    expect(decrypted.epoch).toBe(1);
  });
});

describe('RFC 9497 OPRF round-trip (M4 S1)', () => {
  it('blind -> evaluate -> finalize matches oprfHashDirect byte-for-byte', async () => {
    const serverKey = new Uint8Array(32).fill(0x5a);
    const inputs = ['+380501234567', '+380671112233'];

    const { blinded, states } = await oprfBlind(inputs);
    expect(blinded).toHaveLength(2);
    expect(states).toHaveLength(2);
    expect(blinded[0]).toHaveLength(32);

    const evaluated = await oprfEvaluate(serverKey, blinded);
    expect(evaluated).toHaveLength(2);
    expect(evaluated[0]).toHaveLength(32);

    const tokens = await oprfFinalize(states, evaluated);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toHaveLength(64);

    for (let i = 0; i < inputs.length; i++) {
      const direct = await oprfHashDirect(serverKey, inputs[i]);
      expect(tokens[i]).toEqual(direct);
    }
    expect(tokens[0]).not.toEqual(tokens[1]);
  });
});
