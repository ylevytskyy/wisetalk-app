// Host-side check of what a simulator or emulator logged (`S8B-EVIDENCE i/n <json>` lines from
// the apps/mobile crypto-selftest route). Skipped unless S8B_EVIDENCE_LOG names a log file:
//   S8B_EVIDENCE_LOG=.workspace/logs/s8b-ios-oslog.log vitest run src/device-evidence.spec.ts
// The envelope is verified with node:crypto only (as the web spec does) and every package is
// parsed by the WASM build, so "the device output matches the web format" is checked by code
// that shares nothing with the native module.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { validateKeyPackage } from './crypto.web';
import type { PublicEvidence } from './selftest';

const logPath = process.env.S8B_EVIDENCE_LOG;
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const frame = (b: Buffer) => Buffer.concat([Buffer.from(new Uint32Array([b.length]).buffer).reverse(), b]);

/** The last complete run of numbered chunks in the log. */
function lastEvidence(text: string): PublicEvidence {
  const chunks = [...text.matchAll(/S8B-EVIDENCE (\d+)\/(\d+) (\S+)/g)].map((m) => ({ i: +m[1], n: +m[2], s: m[3] }));
  let end = -1;
  for (let k = chunks.length - 1; k >= 0; k--) if (chunks[k].i === chunks[k].n) { end = k; break; }
  expect(end, 'a complete S8B-EVIDENCE run in the log').toBeGreaterThanOrEqual(0);
  const run = chunks.slice(end - chunks[end].n + 1, end + 1);
  run.forEach((c, k) => expect(c.i).toBe(k + 1));
  return JSON.parse(run.map((c) => c.s).join(''));
}

describe.skipIf(!logPath)('device evidence', () => {
  let ev: PublicEvidence;
  beforeAll(() => {
    ev = lastEvidence(readFileSync(logPath as string, 'utf8'));
  });
  const b = (s: string) => Buffer.from(s, 'base64');

  it('is 100 one-time packages and one last-resort, in the v1 envelope format', () => {
    expect(ev.format).toBe('wisetalk.publish-envelope/v1');
    expect(ev.envelope.packages).toHaveLength(100);
    expect(b(ev.identityPublicKey)).toHaveLength(32);
    expect(b(ev.envelope.signature)).toHaveLength(64);
  });

  it('has a signature that node:crypto verifies over utf8(deviceId) || sha256(framed packages, last-resort)', () => {
    const digest = createHash('sha256')
      .update(Buffer.concat([...ev.envelope.packages, ev.envelope.lastResort].map((p) => frame(b(p)))))
      .digest();
    const message = Buffer.concat([Buffer.from(ev.envelope.deviceId, 'utf8'), digest]);
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, b(ev.identityPublicKey)]), format: 'der', type: 'spki' });
    expect(verify(null, message, key, b(ev.envelope.signature))).toBe(true);
    expect(verify(null, Buffer.concat([Buffer.from('x'), message]), key, b(ev.envelope.signature))).toBe(false);
  });

  it('has packages the WASM build parses and verifies under the ship ciphersuite, signed by the identity key', async () => {
    for (const p of ev.envelope.packages) expect(await validateKeyPackage(new Uint8Array(b(p)))).toBe(false);
    expect(await validateKeyPackage(new Uint8Array(b(ev.envelope.lastResort)))).toBe(true);
    // The credential identity is the identity public key (core Device::from_keys), so it appears in every package.
    const key = b(ev.identityPublicKey);
    for (const p of [...ev.envelope.packages, ev.envelope.lastResort]) expect(b(p).includes(key)).toBe(true);
  });

  it('has 101 distinct packages', () => {
    expect(new Set([...ev.envelope.packages, ev.envelope.lastResort]).size).toBe(101);
  });
});
