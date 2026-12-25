import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  IdentityServiceService,
  KeysServiceService,
  type ClaimKeyPackageRequest,
  type CountKeyPackagesRequest,
  type GetDeviceKeyRequest,
  type PublishKeyPackagesRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

interface FixtureEnvelope {
  deviceId: string;
  packages: string[];
  lastResort: string;
  signature: string;
}
const fixture = JSON.parse(readFileSync(new URL('../../../../libs/client/crypto/fixtures/envelope.v1.json', import.meta.url), 'utf8')) as {
  identityPublicKey: string;
  cases: { name: string; expect: 'accept' | 'reject'; envelope: FixtureEnvelope }[];
};
const VALID = fixture.cases.find((c) => c.name === 'valid')!.envelope;
const REGISTERED_KEY = Buffer.from(fixture.identityPublicKey, 'base64');

const ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000001';
const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
/** The access token of `deviceId`, as `svc-identity` would have issued it. */
const bearer = (deviceId: string) => ({ authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId }).token}` });
const bytes = (b64: string) => Buffer.from(b64, 'base64');

interface Fakes {
  getDeviceKey?: (req: GetDeviceKeyRequest) => Promise<object>;
  publish?: (req: PublishKeyPackagesRequest) => Promise<object>;
  count?: (req: CountKeyPackagesRequest) => Promise<object>;
  claim?: (req: ClaimKeyPackageRequest) => Promise<object>;
}

// Real HTTP in, real gRPC and internal-token check out; the fakes stand in for svc-identity and svc-keys at the far end of the wires.
describe('KeyPackage routes of edge', () => {
  let app: INestApplication | undefined;
  const hosts: GrpcServerHost[] = [];

  beforeAll(() => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
  });
  afterEach(async () => {
    await app?.close();
    await Promise.all(hosts.splice(0).map((h) => h.stop()));
    app = undefined;
  });

  /** Calls the fakes see, in order, across both services. */
  let calls: string[];

  async function startEdge(fakes: Fakes = {}): Promise<string> {
    calls = [];
    const identity = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    identity.addService(IdentityServiceService, {
      getDeviceKey: unary(async (req: GetDeviceKeyRequest) => (calls.push(`identity.getDeviceKey:${req.deviceId}`), (fakes.getDeviceKey ?? (async () => ({ identityPublicKey: REGISTERED_KEY })))(req))),
    });
    const keys = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-keys' });
    keys.addService(KeysServiceService, {
      publishKeyPackages: unary(async (req: PublishKeyPackagesRequest) => (calls.push('keys.publish'), (fakes.publish ?? (async () => ({ available: 100 })))(req))),
      countKeyPackages: unary(async (req: CountKeyPackagesRequest) => (calls.push(`keys.count:${req.deviceId}`), (fakes.count ?? (async () => ({ available: 42, hasLastResort: true })))(req))),
      claimKeyPackage: unary(
        async (req: ClaimKeyPackageRequest) => (calls.push(`keys.claim:${req.deviceId}`), (fakes.claim ?? (async () => ({ package: bytes(VALID.packages[0]!), lastResort: false })))(req)),
      ),
    });
    hosts.push(identity, keys);
    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        identityGrpcAddress: `127.0.0.1:${await identity.start()}`,
        keysGrpcAddress: `127.0.0.1:${await keys.start()}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const put = (url: string, payload: unknown, headers: Record<string, string>) =>
    fetch(`${url}/v1/keys`, { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  const count = (url: string, headers: Record<string, string>, query = '') => fetch(`${url}/v1/keys/count${query}`, { headers });
  const claim = (url: string, payload: unknown, headers: Record<string, string>) =>
    fetch(`${url}/v1/keys/claim`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });

  describe('PUT /v1/keys', () => {
    it('hands the envelope bytes unchanged to svc-keys, with the identity key svc-identity holds for the Device, and answers how many packages are available', async () => {
      const seen: PublishKeyPackagesRequest[] = [];
      const url = await startEdge({ publish: async (req) => (seen.push(req), { available: 100 }) });

      const res = await put(url, VALID, bearer(VALID.deviceId));

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ available: 100 });
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(calls).toEqual([`identity.getDeviceKey:${VALID.deviceId}`, 'keys.publish']);
      expect(seen).toHaveLength(1);
      const e = seen[0]!.envelope!;
      expect(e.deviceId).toBe(VALID.deviceId);
      expect(e.packages.map((p) => Buffer.from(p).toString('base64'))).toEqual(VALID.packages);
      expect(Buffer.from(e.lastResort).toString('base64')).toBe(VALID.lastResort);
      expect(Buffer.from(e.signature).toString('base64')).toBe(VALID.signature);
      expect(Buffer.compare(Buffer.from(seen[0]!.identityPublicKey), REGISTERED_KEY)).toBe(0);
    });

    it.each(fixture.cases.map((c) => [c.name, c.envelope] as const))('leaves the verdict on case %s to svc-keys and forwards its bytes untouched, lastResort included', async (_name, envelope) => {
      const seen: PublishKeyPackagesRequest[] = [];
      const url = await startEdge({ publish: async (req) => (seen.push(req), { available: 1 }) });

      const res = await put(url, envelope, bearer(envelope.deviceId));

      expect(res.status).toBe(200);
      const e = seen[0]!.envelope!;
      expect(e.packages.map((p) => Buffer.from(p).toString('base64'))).toEqual(envelope.packages);
      expect(Buffer.from(e.lastResort).toString('base64')).toBe(envelope.lastResort);
      expect(Buffer.from(e.signature).toString('base64')).toBe(envelope.signature);
    });

    it('ignores an identity key sent in the body: the key is the one svc-identity holds', async () => {
      const seen: PublishKeyPackagesRequest[] = [];
      const url = await startEdge({ publish: async (req) => (seen.push(req), { available: 1 }) });
      const attacker = Buffer.alloc(32, 9).toString('base64');

      await put(url, { ...VALID, identityPublicKey: attacker }, bearer(VALID.deviceId));

      expect(Buffer.compare(Buffer.from(seen[0]!.identityPublicKey), REGISTERED_KEY)).toBe(0);
    });

    it('answers 401 to a request with no access token, a tampered one or an expired one, and calls nobody', async () => {
      const url = await startEdge();
      const good = bearer(VALID.deviceId).authorization;
      const expired = `Bearer ${signer({ accountId: ACCOUNT, deviceId: VALID.deviceId }, Date.now() - 20 * 60_000).token}`;

      for (const headers of [{}, { authorization: `${good}x` }, { authorization: expired }]) {
        expect((await put(url, VALID, headers)).status).toBe(401);
      }

      expect(calls).toEqual([]);
    });

    it('answers 403 DEVICE_MISMATCH for an envelope of another Device than the one in the token, and calls nobody', async () => {
      const url = await startEdge();

      const res = await put(url, { ...VALID, deviceId: '5b0f6c0e-0000-4000-8000-0000000000ff' }, bearer(VALID.deviceId));

      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ statusCode: 403, code: 'DEVICE_MISMATCH' });
      expect(calls).toEqual([]);
    });

    it('answers 401 and never calls svc-keys when svc-identity no longer knows the Device as live (revoked, access token not yet expired)', async () => {
      const url = await startEdge({
        getDeviceKey: async () => {
          throw new GrpcError(grpc.status.NOT_FOUND, 'DEVICE_NOT_FOUND');
        },
      });

      const res = await put(url, VALID, bearer(VALID.deviceId));

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ statusCode: 401, code: 'UNAUTHENTICATED' });
      expect(calls).toEqual([`identity.getDeviceKey:${VALID.deviceId}`]);
    });

    it.each([
      { why: 'no body', payload: undefined },
      { why: 'an envelope with no packages array', payload: { ...VALID, packages: 'AAAA' } },
      { why: 'more than 100 packages', payload: { ...VALID, packages: Array.from({ length: 101 }, () => VALID.packages[0]) } },
      { why: 'a package that is not base64', payload: { ...VALID, packages: ['not base64!'] } },
      { why: 'a package that is not canonical base64', payload: { ...VALID, packages: ['AAB='] } },
      { why: 'an empty package', payload: { ...VALID, packages: [''] } },
      { why: 'a package over 16 KiB', payload: { ...VALID, packages: [Buffer.alloc(16 * 1024 + 1).toString('base64')] } },
      { why: 'no last-resort package', payload: { ...VALID, lastResort: undefined } },
      { why: 'an empty last-resort package', payload: { ...VALID, lastResort: '' } },
      { why: 'a signature that is not base64', payload: { ...VALID, signature: '***' } },
      { why: 'a signature over 128 bytes', payload: { ...VALID, signature: Buffer.alloc(129).toString('base64') } },
      { why: 'a device id that is not a string', payload: { ...VALID, deviceId: 7 } },
    ])('answers 400 INVALID_ENVELOPE for $why and calls nobody', async ({ payload }) => {
      const url = await startEdge();

      const res = await put(url, payload, bearer(VALID.deviceId));

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ statusCode: 400, code: 'INVALID_ENVELOPE' });
      expect(calls).toEqual([]);
    });

    it('accepts a full pool of 100 KeyPackages of 304 bytes plus the last-resort package although the body is over 16 KiB', async () => {
      const seen: PublishKeyPackagesRequest[] = [];
      const url = await startEdge({ publish: async (req) => (seen.push(req), { available: 100 }) });
      const packages = Array.from({ length: 100 }, (_, i) => Buffer.alloc(304, i).toString('base64'));

      const res = await put(url, { ...VALID, packages }, bearer(VALID.deviceId));

      expect(res.status).toBe(200);
      expect(seen[0]!.envelope!.packages).toHaveLength(100);
    });

    it.each([
      { grpcCode: grpc.status.INVALID_ARGUMENT, details: 'INVALID_ENVELOPE', http: 400 },
      { grpcCode: grpc.status.PERMISSION_DENIED, details: 'INVALID_SIGNATURE', http: 403 },
      { grpcCode: grpc.status.FAILED_PRECONDITION, details: 'POOL_FULL', http: 409 },
    ])('answers $http $details when svc-keys refuses the publish so', async ({ grpcCode, details, http }) => {
      const url = await startEdge({
        publish: async () => {
          throw new GrpcError(grpcCode, details);
        },
      });

      const res = await put(url, VALID, bearer(VALID.deviceId));

      expect(res.status).toBe(http);
      expect(await res.json()).toEqual({ statusCode: http, code: details });
    });

    it('answers 502 when svc-keys refuses edge\'s own internal token, never a 403 a client would take for a bad signature', async () => {
      const url = await startEdge({
        publish: async () => {
          throw new GrpcError(grpc.status.PERMISSION_DENIED, 'wrong audience');
        },
      });

      expect((await put(url, VALID, bearer(VALID.deviceId))).status).toBe(502);
    });

    it('answers a plain upstream error, with no downstream text, when svc-keys fails', async () => {
      const url = await startEdge({
        publish: async () => {
          throw new GrpcError(grpc.status.INTERNAL, 'insert into keys.key_packages exploded');
        },
      });

      const res = await put(url, VALID, bearer(VALID.deviceId));

      expect(res.status).toBe(500);
      expect(await res.text()).not.toContain('exploded');
    });
  });

  describe('GET /v1/keys/count', () => {
    it('asks svc-keys for the Device in the access token, ignoring any in the query, and answers the counts', async () => {
      const seen: CountKeyPackagesRequest[] = [];
      const url = await startEdge({ count: async (req) => (seen.push(req), { available: 42, hasLastResort: true }) });

      const res = await count(url, bearer('device-a'), '?deviceId=device-b');

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ available: 42, hasLastResort: true });
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(seen).toEqual([{ deviceId: 'device-a' }]);
    });

    it('answers 401 to a request with no access token or a tampered one, and calls nobody', async () => {
      const url = await startEdge();

      expect((await count(url, {})).status).toBe(401);
      expect((await count(url, { authorization: `${bearer('device-a').authorization}x` })).status).toBe(401);

      expect(calls).toEqual([]);
    });

    it('answers the mapped upstream status when svc-keys is down', async () => {
      const url = await startEdge({
        count: async () => {
          throw new GrpcError(grpc.status.UNAVAILABLE, 'down');
        },
      });

      expect((await count(url, bearer('device-a'))).status).toBe(503);
    });
  });

  describe('POST /v1/keys/claim', () => {
    it('claims one KeyPackage for the target Device and returns standard base64 with Cache-Control: no-store', async () => {
      const seen: ClaimKeyPackageRequest[] = [];
      const url = await startEdge({
        claim: async (req) => {
          seen.push(req);
          return { package: bytes(VALID.lastResort), lastResort: true };
        },
      });

      const res = await claim(url, { deviceId: 'peer-device-1' }, bearer('caller-device'));

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ package: VALID.lastResort, lastResort: true });
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(seen).toEqual([{ deviceId: 'peer-device-1' }]);
    });

    it('answers 401 when unauthenticated and calls nobody', async () => {
      const url = await startEdge();

      expect((await claim(url, { deviceId: 'peer-device-1' }, {})).status).toBe(401);
      expect((await claim(url, { deviceId: 'peer-device-1' }, { authorization: `${bearer('device-a').authorization}x` })).status).toBe(401);
      expect(calls).toEqual([]);
    });

    it.each([
      { why: 'missing deviceId', payload: {} },
      { why: 'empty deviceId', payload: { deviceId: '' } },
      { why: 'non-string deviceId', payload: { deviceId: 42 } },
      { why: 'overlong deviceId', payload: { deviceId: 'x'.repeat(129) } },
    ])('answers 400 INVALID_REQUEST for $why and calls nobody', async ({ payload }) => {
      const url = await startEdge();

      const res = await claim(url, payload, bearer('caller-device'));

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ statusCode: 400, code: 'INVALID_REQUEST' });
      expect(calls).toEqual([]);
    });

    it.each([
      { grpcCode: grpc.status.NOT_FOUND, details: 'NO_KEY_PACKAGE', http: 404 },
      { grpcCode: grpc.status.RESOURCE_EXHAUSTED, details: 'RATE_LIMITED', http: 429 },
    ])('maps $details ($grpcCode) to $http $details', async ({ grpcCode, details, http }) => {
      const url = await startEdge({
        claim: async () => {
          throw new GrpcError(grpcCode, details);
        },
      });

      const res = await claim(url, { deviceId: 'peer-device-1' }, bearer('caller-device'));

      expect(res.status).toBe(http);
      expect(await res.json()).toEqual({ statusCode: http, code: details });
    });

    it('maps UNAVAILABLE to 503', async () => {
      const url = await startEdge({
        claim: async () => {
          throw new GrpcError(grpc.status.UNAVAILABLE, 'down');
        },
      });

      expect((await claim(url, { deviceId: 'peer-device-1' }, bearer('caller-device'))).status).toBe(503);
    });
  });

  // The edge JSON limit stays small for every route but the publish, which carries up to 101 KeyPackages.
  describe('request body limit', () => {
    it('still refuses a body over 16 KiB on another route', async () => {
      const url = await startEdge();

      const res = await fetch(`${url}/v1/auth/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '+380501234567', pad: 'x'.repeat(20 * 1024) }) });

      expect(res.status).toBe(413);
    });

    it('refuses a publish body over its own limit of 128 KiB', async () => {
      const url = await startEdge();

      const res = await put(url, { ...VALID, pad: 'x'.repeat(130 * 1024) }, bearer(VALID.deviceId));

      expect(res.status).toBe(413);
      expect(calls).toEqual([]);
    });
  });
});
