import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifyEnvelope, type PublishEnvelope } from './verify-envelope';

interface FixtureCase {
  name: string;
  expect: 'accept' | 'reject';
  envelope: { deviceId: string; packages: string[]; lastResort: string; signature: string };
}
// Shared with the client (S8a): produced by the Rust signer, read here with no MLS code.
const fixture = JSON.parse(readFileSync(new URL('../../../../libs/client/crypto/fixtures/envelope.v1.json', import.meta.url), 'utf8')) as {
  format: string;
  identityPublicKey: string;
  cases: FixtureCase[];
};
const key = Buffer.from(fixture.identityPublicKey, 'base64');
const toEnvelope = (e: FixtureCase['envelope']): PublishEnvelope => ({
  deviceId: e.deviceId,
  packages: e.packages.map((p) => Buffer.from(p, 'base64')),
  lastResort: Buffer.from(e.lastResort, 'base64'),
  signature: Buffer.from(e.signature, 'base64'),
});

describe('verifyEnvelope against the shared client fixture', () => {
  it('has the cases the fixture README promises', () => {
    expect(fixture.format).toBe('wisetalk.publish-envelope/v1');
    expect(fixture.cases.map((c) => c.name)).toEqual(
      expect.arrayContaining(['valid', 'device-id-changed', 'package-byte-flipped', 'package-dropped', 'packages-reordered', 'last-resort-replaced', 'signature-flipped', 'signature-truncated']),
    );
  });

  it.each(fixture.cases.map((c) => [c.name, c] as const))('gives the declared verdict for case %s', (_name, c) => {
    expect(verifyEnvelope(toEnvelope(c.envelope), key)).toBe(c.expect === 'accept');
  });

  it('rejects a public key that is not 32 bytes', () => {
    const valid = fixture.cases.find((c) => c.name === 'valid')!;
    expect(verifyEnvelope(toEnvelope(valid.envelope), key.subarray(0, 31))).toBe(false);
  });
});
