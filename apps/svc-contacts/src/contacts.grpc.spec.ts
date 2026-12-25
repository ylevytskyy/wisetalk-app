import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext, LoggerService } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ContactsServiceClient } from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcServerHost, signInternalToken } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { oprfBlindForTest, oprfFinalizeForTest, tokenPrefixHex } from './oprf/oprf';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const SERVER_KEY = randomBytes(32);

describe('ContactsService over gRPC', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let app: INestApplicationContext | undefined;
  let client: ContactsServiceClient | undefined;
  let capturedLogs: string[];

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_contacts', password: ROLE_PASSWORD });
  });

  afterEach(async () => {
    client?.close();
    await app?.close();
    app = client = undefined;
  });

  afterAll(async () => {
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  async function start(devicesMap: Map<string, string[]> = new Map()): Promise<ContactsServiceClient> {
    capturedLogs = [];
    const capturingLogger: LoggerService = {
      log: (m) => capturedLogs.push(String(m)),
      error: (m) => capturedLogs.push(String(m)),
      warn: (m) => capturedLogs.push(String(m)),
      debug: (m) => capturedLogs.push(String(m)),
      verbose: (m) => capturedLogs.push(String(m)),
    };

    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_contacts', ROLE_PASSWORD),
        valkeyUrl: vk.url,
        oprfServerKey: SERVER_KEY,
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
        devicesResolver: {
          listAccountDevices: async (ids) => {
            const out = new Map<string, string[]>();
            for (const id of ids) {
              const devs = devicesMap.get(id);
              if (devs !== undefined) out.set(id, devs);
            }
            return out;
          },
        },
      }),
      { logger: capturingLogger },
    );
    client = new ContactsServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());
    return client;
  }

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-contacts')}`);
    return m;
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  it('answers UNAUTHENTICATED with no token and PERMISSION_DENIED for wrong audience', async () => {
    const c = await start();

    expect(await failure(callUnary((cb) => c.evaluateBlinded({ accountId: randomUUID(), blindedElements: [] }, cb)))).toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });
    expect(
      await failure(
        callUnary((cb) => c.evaluateBlinded({ accountId: randomUUID(), blindedElements: [] }, md(signInternalToken('svc-keys')), cb)),
      ),
    ).toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
  });

  it('indexes Bob without storing his plaintext phone, discovers Bob via OPRF blind->evaluate->finalize->lookup, and omits unregistered numbers', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const bobDev = randomUUID();
    const bobPhone = '+380501234567';
    const unregisteredPhone = '+380509876543';

    const c = await start(new Map([[bobAcc, [bobDev]]]));

    // Index Bob (simulating svc-identity VerifyCode hook)
    await callUnary((cb) => c.indexAccount({ accountId: bobAcc, phone: bobPhone }, md(), cb));

    // Alice blinds Bob's number + an unregistered number locally
    const { blinded, states } = await oprfBlindForTest([bobPhone, unregisteredPhone]);

    // Alice calls EvaluateBlinded
    const evalRes = await callUnary((cb) =>
      c.evaluateBlinded(
        { accountId: aliceAcc, blindedElements: blinded.map((b) => Buffer.from(b)) },
        md(),
        cb,
      ),
    );
    expect(evalRes.evaluatedElements).toHaveLength(2);

    // Alice finalizes locally
    const tokens = await oprfFinalizeForTest(
      states,
      evalRes.evaluatedElements.map((e) => new Uint8Array(e)),
    );
    const bobToken = Buffer.from(tokens[0]!);
    const unregisteredToken = Buffer.from(tokens[1]!);
    const prefixes = [tokenPrefixHex(bobToken), tokenPrefixHex(unregisteredToken)];

    // Alice queries prefix buckets
    const lookupRes = await callUnary((cb) => c.lookupPrefixBuckets({ accountId: aliceAcc, prefixes }, md(), cb));
    const matchedBob = lookupRes.entries.find((e) => Buffer.from(e.token).equals(bobToken));
    const matchedUnreg = lookupRes.entries.find((e) => Buffer.from(e.token).equals(unregisteredToken));

    expect(matchedBob).toBeDefined();
    expect(matchedBob!.accountId).toBe(bobAcc);
    expect(matchedBob!.deviceIds).toEqual([bobDev]);
    expect(matchedUnreg).toBeUndefined();

    // Sentinel leak check: DB dump and service logs contain ZERO occurrences of Bob's plaintext phone
    const dbDump = await pg.admin.query('SELECT account_id, token_prefix, encode(token, \'hex\') AS token_hex, updated_at FROM contacts.directory');
    const serializedDb = JSON.stringify(dbDump.rows);
    const serializedLogs = capturedLogs.join('\n');
    for (const needle of [bobPhone, '380501234567', '501234567']) {
      expect(serializedDb).not.toContain(needle);
      expect(serializedLogs).not.toContain(needle);
    }
  });

  it('rejects batch > 500 with BATCH_TOO_LARGE and > 2,000 elements/24h with RATE_LIMITED', async () => {
    const c = await start();
    const accountId = randomUUID();
    const { blinded } = await oprfBlindForTest(['+380501112233']);
    const validBlinded = Buffer.from(blinded[0]!);

    // > 500 elements in one batch -> BATCH_TOO_LARGE (INVALID_ARGUMENT)
    const tooLarge = Array.from({ length: 501 }, () => validBlinded);
    expect(
      await failure(callUnary((cb) => c.evaluateBlinded({ accountId, blindedElements: tooLarge }, md(), cb))),
    ).toMatchObject({
      code: grpc.status.INVALID_ARGUMENT,
      details: 'BATCH_TOO_LARGE',
    });

    // 4 batches of 500 = 2,000 elements succeed
    const batch500 = Array.from({ length: 500 }, () => validBlinded);
    for (let i = 0; i < 4; i++) {
      const res = await callUnary((cb) => c.evaluateBlinded({ accountId, blindedElements: batch500 }, md(), cb));
      expect(res.evaluatedElements).toHaveLength(500);
    }

    // 2,001st element fails with RATE_LIMITED (RESOURCE_EXHAUSTED)
    expect(
      await failure(callUnary((cb) => c.evaluateBlinded({ accountId, blindedElements: [validBlinded] }, md(), cb))),
    ).toMatchObject({
      code: grpc.status.RESOURCE_EXHAUSTED,
      details: 'RATE_LIMITED',
    });
  });
});
