import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KeysServiceClient, type PublishEnvelope } from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcServerHost, signInternalToken } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

// Real Nest app, real gRPC transport and token check, real Postgres and Valkey.
describe('KeysService over gRPC', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let app: INestApplicationContext | undefined;
  let client: KeysServiceClient | undefined;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_keys', password: ROLE_PASSWORD });
  });
  afterEach(async () => {
    client?.close();
    await app?.close();
    app = client = undefined;
  });
  afterAll(async () => {
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  async function start(): Promise<KeysServiceClient> {
    app = await NestFactory.createApplicationContext(
      AppModule.register({ databaseUrl: pg.urlFor('svc_keys', ROLE_PASSWORD), grpcAddress: '127.0.0.1:0', migrationsFolder, valkeyUrl: vk.url }),
      { logger: false },
    );
    client = new KeysServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());
    return client;
  }

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-keys')}`);
    return m;
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  const newDevice = () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const der = publicKey.export({ type: 'spki', format: 'der' });
    return { deviceId: randomUUID(), publicKey: Buffer.from(der.subarray(der.length - 32)), privateKey };
  };
  const signedEnvelope = (d: ReturnType<typeof newDevice>, packages: Buffer[], lastResort: Buffer): PublishEnvelope => {
    const h = createHash('sha256');
    for (const b of [...packages, lastResort]) h.update(Buffer.concat([Buffer.from([0, 0, (b.length >> 8) & 255, b.length & 255]), b]));
    return { deviceId: d.deviceId, packages, lastResort, signature: sign(null, Buffer.concat([Buffer.from(d.deviceId), h.digest()]), d.privateKey) };
  };

  it('answers UNAUTHENTICATED to ClaimKeyPackage with no token', async () => {
    const c = await start();

    expect(await failure(callUnary((cb) => c.claimKeyPackage({ deviceId: randomUUID() }, cb)))).toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('answers PERMISSION_DENIED to a token that names another audience', async () => {
    const c = await start();

    expect(await failure(callUnary((cb) => c.countKeyPackages({ deviceId: randomUUID() }, md(signInternalToken('svc-identity')), cb)))).toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
  });

  it('publishes, counts and claims over the wire, serving the last-resort package last', async () => {
    const c = await start();
    const d = newDevice();
    const one = randomBytes(80);
    const lastResort = randomBytes(80);

    expect(await callUnary((cb) => c.publishKeyPackages({ envelope: signedEnvelope(d, [one], lastResort), identityPublicKey: d.publicKey }, md(), cb))).toEqual({ available: 1 });
    expect(await callUnary((cb) => c.countKeyPackages({ deviceId: d.deviceId }, md(), cb))).toEqual({ available: 1, hasLastResort: true });
    expect(await callUnary((cb) => c.claimKeyPackage({ deviceId: d.deviceId }, md(), cb))).toEqual({ package: one, lastResort: false });
    expect(await callUnary((cb) => c.claimKeyPackage({ deviceId: d.deviceId }, md(), cb))).toEqual({ package: lastResort, lastResort: true });
  });

  it('answers a bad signature with PERMISSION_DENIED and INVALID_SIGNATURE', async () => {
    const c = await start();
    const d = newDevice();
    const other = newDevice();

    const err = await failure(callUnary((cb) => c.publishKeyPackages({ envelope: signedEnvelope(other, [randomBytes(64)], randomBytes(64)), identityPublicKey: d.publicKey }, md(), cb)));

    expect(err).toMatchObject({ code: grpc.status.PERMISSION_DENIED, details: 'INVALID_SIGNATURE' });
  });

  it('answers the 21st claim in an hour with RESOURCE_EXHAUSTED and RATE_LIMITED', async () => {
    const c = await start();
    const d = newDevice();
    await callUnary((cb) => c.publishKeyPackages({ envelope: signedEnvelope(d, Array.from({ length: 25 }, () => randomBytes(64)), randomBytes(64)), identityPublicKey: d.publicKey }, md(), cb));
    for (let i = 0; i < 20; i += 1) await callUnary((cb) => c.claimKeyPackage({ deviceId: d.deviceId }, md(), cb));

    const err = await failure(callUnary((cb) => c.claimKeyPackage({ deviceId: d.deviceId }, md(), cb)));

    expect(err).toMatchObject({ code: grpc.status.RESOURCE_EXHAUSTED, details: 'RATE_LIMITED' });
  });

  it('answers a Device with no packages with NOT_FOUND and NO_KEY_PACKAGE', async () => {
    const c = await start();

    expect(await failure(callUnary((cb) => c.claimKeyPackage({ deviceId: randomUUID() }, md(), cb)))).toMatchObject({ code: grpc.status.NOT_FOUND, details: 'NO_KEY_PACKAGE' });
  });
});
