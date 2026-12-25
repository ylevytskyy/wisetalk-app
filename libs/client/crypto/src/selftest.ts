// Platform-neutral self-test of a crypto implementation (M3 S8b). It runs against the web build
// in vitest and against the native module on a simulator or emulator (apps/mobile route
// `crypto-selftest`), so one set of checks defines "the output matches the web format":
// 100 KeyPackages + 1 last-resort parse under the ship ciphersuite, a signed publish verifies and
// a tampered one does not, and every case of the shared envelope fixture gets its declared verdict.
import fixture from '../fixtures/envelope.v1.json';
import type { DeviceKeys, Envelope, KeyPackage } from './crypto';

export type CryptoImpl = {
  generateDevice(): Promise<DeviceKeys>;
  createKeyPackages(n: number, keys?: DeviceKeys): Promise<KeyPackage[]>;
  createLastResortKeyPackage(keys?: DeviceKeys): Promise<KeyPackage>;
  signPublish(deviceKeys: DeviceKeys, deviceId: string, packages: KeyPackage[]): Promise<Envelope>;
  validateKeyPackage(bytes: Uint8Array): Promise<boolean>;
  verifyEnvelope(envelope: Envelope, publicKey: Uint8Array): Promise<boolean>;
};

export type Check = { name: string; ok: boolean; detail: string };

/** Public data only: the identity public key, the packages and the signature. Never the secret key. */
export type PublicEvidence = {
  format: 'wisetalk.publish-envelope/v1';
  identityPublicKey: string;
  envelope: { deviceId: string; packages: string[]; lastResort: string; signature: string };
};

export type SelfTestReport = {
  ok: boolean;
  checks: Check[];
  counts: { oneTime: number; lastResort: number; parsed: number; fixtureCases: number };
  evidence: PublicEvidence;
};

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x2000) s += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// RFC 9420 section 10.1: a KeyPackage starts with ProtocolVersion (mls10 = 1) and CipherSuite;
// the ship suite MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519 is 0x0001 (section 17.1).
const MLS10_SHIP_SUITE = [0x00, 0x01, 0x00, 0x01];

const startsWithShipHeader = (b: Uint8Array) => MLS10_SHIP_SUITE.every((v, i) => b[i] === v);

type FixtureCase = {
  name: string;
  expect: 'accept' | 'reject';
  envelope: { deviceId: string; packages: string[]; lastResort: string; signature: string };
};

export async function runCryptoSelfTest(impl: CryptoImpl, opts: { count?: number } = {}): Promise<SelfTestReport> {
  const count = opts.count ?? 100;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  const keys = await impl.generateDevice();
  const oneTime = await impl.createKeyPackages(count);
  const lastResort = await impl.createLastResortKeyPackage();
  const all = [...oneTime, lastResort];

  add(
    'key-packages',
    oneTime.length === count && oneTime.every((p) => !p.lastResort) && lastResort.lastResort,
    `${oneTime.length} one-time, 1 last-resort`,
  );
  add('format', all.every((p) => startsWithShipHeader(p.bytes)), 'every package starts 00 01 00 01 (MLS 1.0, ship ciphersuite)');
  add('distinct', new Set(all.map((p) => toBase64(p.bytes))).size === all.length, 'no two packages are equal');

  let parsed = 0;
  let parseOk = true;
  for (const p of all) {
    try {
      if ((await impl.validateKeyPackage(p.bytes)) === p.lastResort) parsed += 1;
      else parseOk = false;
    } catch {
      parseOk = false;
    }
  }
  add('parse', parseOk && parsed === all.length, `${parsed}/${all.length} parse and verify; last-resort flag as built`);

  const deviceId = 'selftest-device';
  let envelope: Envelope | null = null;
  try {
    envelope = await impl.signPublish(keys, deviceId, all);
    add('envelope-sign', envelope.signature.length === 64 && (await impl.verifyEnvelope(envelope, keys.publicKey)), '64-byte signature verifies under the identity key');
    add('envelope-tamper', !(await impl.verifyEnvelope({ ...envelope, deviceId: 'other-device' }, keys.publicKey)), 'a changed device id fails verification');
  } catch (e) {
    add('envelope-sign', false, `signPublish or verifyEnvelope threw: ${e instanceof Error ? e.message : String(e)}`);
  }

  const cases = fixture.cases as FixtureCase[];
  const key = fromBase64(fixture.identityPublicKey);
  const wrong: string[] = [];
  for (const c of cases) {
    let verdict = false;
    try {
      verdict = await impl.verifyEnvelope(
        {
          deviceId: c.envelope.deviceId,
          packages: c.envelope.packages.map(fromBase64),
          lastResort: fromBase64(c.envelope.lastResort),
          signature: fromBase64(c.envelope.signature),
        },
        key,
      );
    } catch {
      verdict = false;
    }
    if (verdict !== (c.expect === 'accept')) wrong.push(c.name);
  }
  add('fixture', wrong.length === 0, wrong.length === 0 ? `${cases.length}/${cases.length} cases as declared` : `wrong verdict: ${wrong.join(',')}`);

  return {
    ok: checks.every((c) => c.ok),
    checks,
    counts: { oneTime: oneTime.length, lastResort: all.length - oneTime.length, parsed, fixtureCases: cases.length },
    evidence: {
      format: 'wisetalk.publish-envelope/v1',
      identityPublicKey: toBase64(keys.publicKey),
      envelope: {
        deviceId,
        packages: (envelope?.packages ?? []).map(toBase64),
        lastResort: envelope ? toBase64(envelope.lastResort) : '',
        signature: envelope ? toBase64(envelope.signature) : '',
      },
    },
  };
}
