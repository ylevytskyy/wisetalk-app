import { describe, expect, it } from 'vitest';
import * as web from './crypto.web';
import { runCryptoSelfTest, type CryptoImpl } from './selftest';

describe('runCryptoSelfTest on the web build (the oracle for the on-device run)', () => {
  it('passes every check with 100 one-time and 1 last-resort package', async () => {
    const report = await runCryptoSelfTest(web as CryptoImpl);
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.counts).toEqual({ oneTime: 100, lastResort: 1, parsed: 101, fixtureCases: report.counts.fixtureCases });
    expect(report.counts.fixtureCases).toBeGreaterThanOrEqual(8);
  });

  it('hands back the public envelope as base64 and never the secret key', async () => {
    const report = await runCryptoSelfTest(web as CryptoImpl, { count: 3 });
    const e = report.evidence;
    expect(e.format).toBe('wisetalk.publish-envelope/v1');
    expect(e.envelope.packages).toHaveLength(3);
    expect(atob(e.identityPublicKey)).toHaveLength(32);
    expect(atob(e.envelope.signature)).toHaveLength(64);
    expect(JSON.stringify(report)).not.toMatch(/secret/i);
  });

  it('fails the tamper and fixture checks when verification accepts everything', async () => {
    const lax: CryptoImpl = { ...(web as CryptoImpl), verifyEnvelope: async () => true };
    const report = await runCryptoSelfTest(lax, { count: 2 });
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.name).sort()).toEqual(['envelope-tamper', 'fixture']);
  });

  it('fails the parse check when a package is not what validation says it is', async () => {
    const wrong: CryptoImpl = { ...(web as CryptoImpl), validateKeyPackage: async () => true };
    const report = await runCryptoSelfTest(wrong, { count: 2 });
    expect(report.checks.find((c) => c.name === 'parse')?.ok).toBe(false);
  });

  it('fails the format check when a package does not start with MLS 1.0 and the ship ciphersuite', async () => {
    const bad: CryptoImpl = {
      ...(web as CryptoImpl),
      createKeyPackages: async (n, keys) => (await web.createKeyPackages(n, keys)).map((p) => ({ ...p, bytes: Uint8Array.from(p.bytes, (b, i) => (i === 3 ? 2 : b)) })),
    };
    const report = await runCryptoSelfTest(bad, { count: 2 });
    expect(report.checks.find((c) => c.name === 'format')?.ok).toBe(false);
  });
});
