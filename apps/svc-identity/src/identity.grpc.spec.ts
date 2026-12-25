import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext, LoggerService } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceClient } from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcServerHost, signInternalToken } from '@wisetalk/server-grpc';
import { createAccessTokenVerifier, provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import type { ContactsIndexer } from './accounts/contacts.client';
import type { Argon2Params } from './lock/argon';
import type { OtpProvider } from './otp/otp.provider';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
const CHEAP_ARGON: Argon2Params = { memoryKiB: 64, passes: 1, parallelism: 1 };
const sessionKeys = generateKeyPairSync('ed25519');
const SESSION = { kid: 'sess-1', privateKeyPem: sessionKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
const verifyAccess = createAccessTokenVerifier({ 'sess-1': sessionKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString() });

// Real Nest app, real gRPC transport and token check, real Postgres and Valkey. Only the OTP provider is the dev one (no network).
describe('IdentityService over gRPC', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let app: INestApplicationContext | undefined;
  let client: IdentityServiceClient | undefined;
  let seq = 0;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_identity', password: ROLE_PASSWORD });
  });
  afterEach(async () => {
    client?.close();
    await app?.close();
    app = client = undefined;
  });
  afterAll(async () => {
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  async function start(over: { devOtpSink?: boolean; otpProvider?: OtpProvider; pinArgon2?: Argon2Params; contactsIndexer?: ContactsIndexer; logger?: LoggerService } = {}): Promise<IdentityServiceClient> {
    const { logger, ...config } = over;
    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_identity', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
        valkeyUrl: vk.url,
        otpHmacKey: HMAC_KEY,
        session: SESSION,
        devOtpSink: true,
        pinArgon2: CHEAP_ARGON,
        ...config,
      }),
      { logger: logger ?? false },
    );
    client = new IdentityServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());
    return client;
  }

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-identity')}`);
    return m;
  };
  const number = () => `+38093${String((seq += 1)).padStart(7, '0')}`;
  const requestCode = (c: IdentityServiceClient, phone: string, over: { fingerprint?: string; clientIp?: string } = {}, m = md()) =>
    callUnary((cb) => c.requestCode({ phone, clientIp: over.clientIp ?? `198.51.100.${seq}`, fingerprint: over.fingerprint ?? `install-${seq}-abcdefgh` }, m, cb));
  const peek = (c: IdentityServiceClient, phone: string) => callUnary((cb) => c.peekDevCode({ phone }, md(), cb));
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  it('answers UNAUTHENTICATED to RequestCode with no token', async () => {
    const c = await start();

    await expect(callUnary((cb) => c.requestCode({ phone: number(), clientIp: '203.0.113.1', fingerprint: 'install-none-abcdefgh' }, cb))).rejects.toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });
  });

  it('answers PERMISSION_DENIED to RequestCode whose token names another audience', async () => {
    const c = await start();

    await expect(requestCode(c, number(), {}, md(signInternalToken('svc-keys')))).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  it('issues a 6-digit code for a +380 number, readable in the dev sink', async () => {
    const c = await start();
    const phone = number();

    await requestCode(c, phone);

    expect((await peek(c, phone)).code).toMatch(/^\d{6}$/);
  });

  const devicePublicKey = () => {
    const der = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
    return Buffer.from(der.subarray(der.length - 32));
  };
  let ipSeq = 0;
  /** A client address no other call in this file used: code entry is limited per address, so tests must not share one by accident. */
  const freshIp = () => `198.18.${Math.floor(ipSeq / 250)}.${(ipSeq += 1) % 250}`;
  const verify = (c: IdentityServiceClient, phone: string, code: string, over: { deviceName?: string; identityPublicKey?: Buffer; clientIp?: string } = {}, m = md()) =>
    callUnary((cb) => c.verifyCode({ phone, code, deviceName: over.deviceName ?? 'Pixel', identityPublicKey: over.identityPublicKey ?? devicePublicKey(), pin: '', clientIp: over.clientIp ?? freshIp() }, m, cb));

  /** An Account for `phone`, inserted directly (as the admin): the stored form is HMAC('phone:' + number) under the service key. */
  const seedAccount = (phone: string) =>
    pg.admin.query('insert into identity.accounts (phone_hash) values ($1) returning id', [createHmac('sha256', HMAC_KEY).update(`phone:${phone}`).digest('hex')]);

  it('answers RequestCode identically for a number with an Account and a number without one', async () => {
    const c = await start();
    const registered = number();
    await seedAccount(registered);
    const fresh = number();

    const withAccount = await requestCode(c, registered);
    const without = await requestCode(c, fresh);

    expect(withAccount).toEqual({});
    expect(withAccount).toEqual(without);
    // Same side effect too: a live 6-digit code in both cases.
    expect((await peek(c, registered)).code).toMatch(/^\d{6}$/);
    expect((await peek(c, fresh)).code).toMatch(/^\d{6}$/);
  });

  it('creates an Account and a Primary Device for the right code and answers their ids', async () => {
    const c = await start();
    const phone = number();
    const key = devicePublicKey();
    await requestCode(c, phone);

    const res = await verify(c, phone, (await peek(c, phone)).code, { identityPublicKey: key });

    const row = (await pg.admin.query('select d.slot, d.identity_public_key, d.account_id from identity.devices d where d.id = $1', [res.deviceId])).rows[0];
    expect(row).toMatchObject({ slot: 0, account_id: res.accountId });
    expect(Buffer.compare(row.identity_public_key, key)).toBe(0);
  });

  it.each([
    { why: 'a wrong code', code: (right: string) => (right === '000000' ? '000001' : '000000'), over: {}, grpcCode: grpc.status.INVALID_ARGUMENT, details: 'INVALID_CODE' },
    { why: 'a malformed code', code: () => 'abc', over: {}, grpcCode: grpc.status.INVALID_ARGUMENT, details: 'INVALID_CODE' },
    { why: 'a bad identity key', code: (right: string) => right, over: { identityPublicKey: Buffer.alloc(5) }, grpcCode: grpc.status.INVALID_ARGUMENT, details: 'INVALID_DEVICE' },
  ])('answers $details to VerifyCode with $why', async ({ code, over, grpcCode, details }) => {
    const c = await start();
    const phone = number();
    await requestCode(c, phone);

    const err = await failure(verify(c, phone, code((await peek(c, phone)).code), over));

    expect(err).toMatchObject({ code: grpcCode, details });
  });

  it('re-registers a number that already has an Account: the answer has the Account id and a new Device with a Session, as for a first registration', async () => {
    const c = await start();
    const phone = number();
    const accountId = (await seedAccount(phone)).rows[0].id as string;
    await requestCode(c, phone);

    const res = await verify(c, phone, (await peek(c, phone)).code);

    expect(res.accountId).toBe(accountId);
    expect(res.session).toMatchObject({ accountId, deviceId: res.deviceId });
    expect(verifyAccess(res.session!.accessToken)).toMatchObject({ accountId, deviceId: res.deviceId });
  });

  describe('code entry limits (R-03)', () => {
    const enterCode = (c: IdentityServiceClient, via: 'verifyCode' | 'verifyPin', phone: string, clientIp: string) =>
      via === 'verifyCode'
        ? callUnary((cb) => c.verifyCode({ phone, code: '123456', deviceName: 'x', identityPublicKey: devicePublicKey(), pin: '', clientIp }, md(), cb))
        : callUnary((cb) => c.verifyPin({ phone, code: '123456', pin: '', clientIp }, md(), cb));

    it.each(['verifyCode', 'verifyPin'] as const)('answers RESOURCE_EXHAUSTED RATE_LIMITED to %s from the 16th entry for one number within an hour, whatever the client address', async (via) => {
      const c = await start();
      const phone = number();

      for (let i = 0; i < 15; i += 1) expect(await failure(enterCode(c, via, phone, freshIp()))).toMatchObject({ details: 'INVALID_CODE' });

      expect(await failure(enterCode(c, via, phone, freshIp()))).toMatchObject({ code: grpc.status.RESOURCE_EXHAUSTED, details: 'RATE_LIMITED' });
    });

    it.each(['verifyCode', 'verifyPin'] as const)('answers RESOURCE_EXHAUSTED RATE_LIMITED to %s from the 61st entry from one client address within an hour, whatever the number', async (via) => {
      const c = await start();
      const ip = freshIp();

      for (let i = 0; i < 60; i += 1) expect(await failure(enterCode(c, via, number(), ip))).toMatchObject({ details: 'INVALID_CODE' });

      expect(await failure(enterCode(c, via, number(), ip))).toMatchObject({ code: grpc.status.RESOURCE_EXHAUSTED, details: 'RATE_LIMITED' });
      expect(await failure(enterCode(c, via, number(), freshIp()))).toMatchObject({ details: 'INVALID_CODE' });
    });
  });

  it('answers UNAUTHENTICATED to VerifyCode with no token', async () => {
    const c = await start();

    await expect(callUnary((cb) => c.verifyCode({ phone: number(), code: '123456', deviceName: 'x', identityPublicKey: devicePublicKey(), pin: '', clientIp: '' }, cb))).rejects.toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });
  });

  it('answers RESOURCE_EXHAUSTED with RATE_LIMITED when a number asks twice within 60 s', async () => {
    const c = await start();
    const phone = number();
    await requestCode(c, phone);

    const err = await failure(requestCode(c, phone));

    expect(err).toMatchObject({ code: grpc.status.RESOURCE_EXHAUSTED, details: 'RATE_LIMITED' });
  });

  it('answers INVALID_ARGUMENT with UNSUPPORTED_REGION for a non-+380 number and holds no code for it', async () => {
    const c = await start();
    const phone = '+14155550100';

    const err = await failure(requestCode(c, phone));

    expect(err).toMatchObject({ code: grpc.status.INVALID_ARGUMENT, details: 'UNSUPPORTED_REGION' });
    expect((await peek(c, phone)).code).toBe('');
  });

  it('answers UNIMPLEMENTED to PeekDevCode when the dev sink is not enabled', async () => {
    const calls: string[] = [];
    const c = await start({ devOtpSink: false, otpProvider: { send: async (p) => (calls.push(p), { ok: true }) } });
    const phone = number();
    await requestCode(c, phone);

    const err = await failure(peek(c, phone));

    expect(calls).toEqual([phone]);
    expect(err).toMatchObject({ code: grpc.status.UNIMPLEMENTED });
  });

  const register = async (c: IdentityServiceClient) => {
    const phone = number();
    await requestCode(c, phone);
    return verify(c, phone, (await peek(c, phone)).code);
  };
  const refresh = (c: IdentityServiceClient, refreshToken: string, m = md()) => callUnary((cb) => c.refresh({ refreshToken }, m, cb));
  const revoke = (c: IdentityServiceClient, deviceId: string, m = md()) =>
    callUnary((cb) => c.revokeDevice({ deviceId, callerAccountId: '', callerDeviceId: '' }, m, cb));

  it('answers VerifyCode with the first Session of the new Device', async () => {
    const c = await start();

    const res = await register(c);

    expect(res.session).toMatchObject({ accountId: res.accountId, deviceId: res.deviceId });
    expect(verifyAccess(res.session!.accessToken)).toMatchObject({ accountId: res.accountId, deviceId: res.deviceId });
    expect(res.session!.accessExpiresAt).toBeGreaterThan(Date.now() / 1000);
    expect(res.session!.refreshToken).not.toBe('');
  });

  it('rotates a refresh token over Refresh, allows reuse within the grace window, and answers UNAUTHENTICATED INVALID_REFRESH once the grace window passes', async () => {
    const c = await start();
    const { session, deviceId } = await register(c);

    const next = await refresh(c, session!.refreshToken);

    expect(next.session).toMatchObject({ deviceId });
    expect(next.session!.refreshToken).not.toBe(session!.refreshToken);
    // Within the grace window, re-presenting the just-rotated token still succeeds.
    expect((await refresh(c, session!.refreshToken)).session).toMatchObject({ deviceId });
    // Once the grace window has elapsed, re-presenting the spent token fails and revokes the chain.
    await pg.admin.query(`update identity.refresh_tokens set rotated_at = now() - interval '15 seconds' where device_id = $1 and rotated_at is not null`, [deviceId]);
    expect(await failure(refresh(c, session!.refreshToken))).toMatchObject({ code: grpc.status.UNAUTHENTICATED, details: 'INVALID_REFRESH' });
  });

  it('answers UNAUTHENTICATED INVALID_REFRESH to the refresh token of a revoked Device', async () => {
    const c = await start();
    const { session, deviceId } = await register(c);

    await revoke(c, deviceId);

    expect(await failure(refresh(c, session!.refreshToken))).toMatchObject({ code: grpc.status.UNAUTHENTICATED, details: 'INVALID_REFRESH' });
  });

  it('answers ReadFinalNotices with the takeover notice for the revoked old Primary\'s last refresh token once, then UNAUTHENTICATED INVALID_REFRESH', async () => {
    const c = await start();
    const phone = number();
    const accountId = (await seedAccount(phone)).rows[0].id as string;
    const deviceId = (await pg.admin.query(`insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 0, 'Old phone', $2) returning id`, [accountId, devicePublicKey()])).rows[0].id as string;
    const lastToken = 'last-refresh-token-of-the-old-primary';
    await pg.admin.query(`insert into identity.refresh_tokens (device_id, token_hash, expires_at) values ($1, $2, now() + interval '1 day')`, [deviceId, createHash('sha256').update(lastToken).digest('hex')]);
    await requestCode(c, phone);
    await verify(c, phone, (await peek(c, phone)).code);
    await expect(refresh(c, lastToken)).rejects.toMatchObject({ details: 'INVALID_REFRESH' });

    const read = await callUnary((cb) => c.readFinalNotices({ refreshToken: lastToken }, md(), cb));

    expect(read.notices).toEqual([{ id: expect.any(String), outcome: 'REGISTRATION_COMPLETED', createdAt: expect.any(Number) }]);
    expect(await failure(callUnary((cb) => c.readFinalNotices({ refreshToken: lastToken }, md(), cb)))).toMatchObject({ code: grpc.status.UNAUTHENTICATED, details: 'INVALID_REFRESH' });
    await expect(callUnary((cb) => c.readFinalNotices({ refreshToken: lastToken }, cb))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    await expect(callUnary((cb) => c.readFinalNotices({ refreshToken: lastToken }, md(signInternalToken('svc-keys')), cb))).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  describe('GetDeviceKey', () => {
    const getKey = (c: IdentityServiceClient, deviceId: string, m = md()) => callUnary((cb) => c.getDeviceKey({ deviceId }, m, cb));

    it('answers the identity public key the live Device registered', async () => {
      const c = await start();
      const key = devicePublicKey();
      const phone = number();
      await requestCode(c, phone);
      const { deviceId } = await verify(c, phone, (await peek(c, phone)).code, { identityPublicKey: key });

      const res = await getKey(c, deviceId);

      expect(Buffer.compare(Buffer.from(res.identityPublicKey), key)).toBe(0);
    });

    it('answers NOT_FOUND DEVICE_NOT_FOUND once the Device is revoked, as for a Device that never existed or an id that is no id', async () => {
      const c = await start();
      const { deviceId } = await register(c);
      await revoke(c, deviceId);

      for (const id of [deviceId, '00000000-0000-4000-8000-000000000000', 'x', '']) {
        expect(await failure(getKey(c, id))).toMatchObject({ code: grpc.status.NOT_FOUND, details: 'DEVICE_NOT_FOUND' });
      }
    });

    it('stays NOT_FOUND for the Device a re-registration revoked, while the new Primary is served', async () => {
      const c = await start();
      const phone = number();
      const accountId = (await seedAccount(phone)).rows[0].id as string;
      const old = (await pg.admin.query(`insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 0, 'Old phone', $2) returning id`, [accountId, devicePublicKey()])).rows[0].id as string;
      await requestCode(c, phone);
      const next = await verify(c, phone, (await peek(c, phone)).code);

      expect(await failure(getKey(c, old))).toMatchObject({ code: grpc.status.NOT_FOUND, details: 'DEVICE_NOT_FOUND' });
      expect((await getKey(c, next.deviceId)).identityPublicKey.length).toBe(32);
    });

    it('answers UNAUTHENTICATED with no internal token and PERMISSION_DENIED for another audience', async () => {
      const c = await start();
      const { deviceId } = await register(c);

      await expect(callUnary((cb) => c.getDeviceKey({ deviceId }, cb))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
      await expect(getKey(c, deviceId, md(signInternalToken('svc-keys')))).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    });
  });

  it('answers NOT_FOUND DEVICE_NOT_FOUND to RevokeDevice for an unknown Device', async () => {
    const c = await start();

    expect(await failure(revoke(c, '00000000-0000-4000-8000-000000000000'))).toMatchObject({ code: grpc.status.NOT_FOUND, details: 'DEVICE_NOT_FOUND' });
  });

  it('answers UNAUTHENTICATED to Refresh and RevokeDevice with no internal token, and PERMISSION_DENIED for another audience', async () => {
    const c = await start();

    await expect(callUnary((cb) => c.refresh({ refreshToken: 'x' }, cb))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    await expect(callUnary((cb) => c.revokeDevice({ deviceId: 'x' }, cb))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    await expect(revoke(c, 'x', md(signInternalToken('svc-keys')))).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  it('refuses to start with neither DEV_OTP_SINK nor a provider', async () => {
    await expect(start({ devOtpSink: false })).rejects.toThrow(/provider/i);
  });

  describe('Registration Lock', () => {
    const PIN = '730419';
    const WRONG = '111111';
    const accountIdOf = async (phone: string) =>
      (await pg.admin.query('select id from identity.accounts where phone_hash = $1', [createHmac('sha256', HMAC_KEY).update(`phone:${phone}`).digest('hex')])).rows[0].id as string;
    /** SetPin as the Account's live Device (the one `lockedNumber` seeds) unless `deviceId` is given. */
    const setPin = async (c: IdentityServiceClient, accountId: string, pin: string, currentPin = '', m = md(), deviceId?: string) => {
      const live = (await pg.admin.query('select id from identity.devices where account_id::text = $1 and revoked_at is null limit 1', [accountId])).rows[0]?.id as string | undefined;
      return callUnary((cb) => c.setPin({ accountId, deviceId: deviceId ?? live ?? '', pin, currentPin }, m, cb));
    };
    const verifyPin = (c: IdentityServiceClient, phone: string, code: string, pin = '', m = md()) => callUnary((cb) => c.verifyPin({ phone, code, pin, clientIp: freshIp() }, m, cb));
    const verifyWith = (c: IdentityServiceClient, phone: string, code: string, pin: string) =>
      callUnary((cb) => c.verifyCode({ phone, code, deviceName: 'Pixel', identityPublicKey: devicePublicKey(), pin, clientIp: freshIp() }, md(), cb));
    /** An Account for a number with a PIN set over the wire, and the number's live code. */
    async function lockedNumber(c: IdentityServiceClient) {
      const phone = number();
      await seedAccount(phone);
      const accountId = await accountIdOf(phone);
      // The Device that sets the PIN; slot 4 leaves slot 0 free for tests that add the Primary.
      await pg.admin.query(`insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 4, 'Setter', $2)`, [accountId, devicePublicKey()]);
      await setPin(c, accountId, PIN);
      await requestCode(c, phone);
      return { phone, accountId, code: (await peek(c, phone)).code };
    }

    it('answers FAILED_PRECONDITION PIN_REQUIRED to VerifyCode with the right code and no PIN, when the Account has a lock', async () => {
      const c = await start();
      const { phone, code } = await lockedNumber(c);

      expect(await failure(verifyWith(c, phone, code, ''))).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, details: 'PIN_REQUIRED' });
    });

    it('answers ListNotices with the notice an attempt blocked by the PIN left for the Primary Device, and nothing for another Device', async () => {
      const c = await start();
      const { phone, accountId, code } = await lockedNumber(c);
      const primary = (await pg.admin.query(`insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 0, 'Old phone', $2) returning id`, [accountId, devicePublicKey()])).rows[0].id as string;
      expect(await failure(verifyWith(c, phone, code, WRONG))).toMatchObject({ details: 'INVALID_PIN' });

      const mine = await callUnary((cb) => c.listNotices({ accountId, deviceId: primary }, md(), cb));
      const other = await callUnary((cb) => c.listNotices({ accountId, deviceId: '00000000-0000-4000-8000-000000000000' }, md(), cb));

      expect(mine.notices).toEqual([{ id: expect.any(String), outcome: 'REGISTRATION_REFUSED_INVALID_PIN', createdAt: expect.any(Number) }]);
      expect(other.notices).toEqual([]);
      await expect(callUnary((cb) => c.listNotices({ accountId, deviceId: primary }, cb))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    });

    it('answers INVALID_PIN for wrong PINs and REGISTRATION_LOCKED from the 5th, whatever follows', async () => {
      const c = await start();
      const { phone, code } = await lockedNumber(c);

      for (let i = 0; i < 4; i += 1) expect(await failure(verifyWith(c, phone, code, WRONG))).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, details: 'INVALID_PIN' });
      expect(await failure(verifyWith(c, phone, code, WRONG))).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, details: 'REGISTRATION_LOCKED' });
      expect(await failure(verifyWith(c, phone, code, PIN))).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, details: 'REGISTRATION_LOCKED' });
    });

    it('answers VerifyPin pinRequired true for the right PIN, and VerifyCode then re-registers with the same code', async () => {
      const c = await start();
      const { phone, code } = await lockedNumber(c);

      expect(await verifyPin(c, phone, code, PIN)).toEqual({ pinRequired: true });

      expect(await verifyWith(c, phone, code, PIN)).toMatchObject({ deviceId: expect.any(String) });
    });

    it('answers VerifyPin INVALID_CODE for a wrong code', async () => {
      const c = await start();
      const { phone, code } = await lockedNumber(c);

      expect(await failure(verifyPin(c, phone, code === '000000' ? '000001' : '000000', PIN))).toMatchObject({ code: grpc.status.INVALID_ARGUMENT, details: 'INVALID_CODE' });
    });

    it('stores only an Argon2id hash with the production cost when no cost is configured, never the PIN', async () => {
      const c = await start({ pinArgon2: undefined });
      const phone = number();
      await seedAccount(phone);
      const accountId = await accountIdOf(phone);
      await pg.admin.query(`insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 4, 'Setter', $2)`, [accountId, devicePublicKey()]);

      await setPin(c, accountId, PIN);

      const stored = (await pg.admin.query('select * from identity.registration_locks where account_id = $1', [accountId])).rows;
      expect(stored).toHaveLength(1);
      expect(stored[0].pin_hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    });

    it('answers INVALID_ARGUMENT INVALID_PIN_FORMAT to SetPin with a malformed PIN, and PIN_REQUIRED when replacing without the current one', async () => {
      const c = await start();
      const { accountId } = await lockedNumber(c);

      expect(await failure(setPin(c, accountId, '12345'))).toMatchObject({ code: grpc.status.INVALID_ARGUMENT, details: 'INVALID_PIN_FORMAT' });
      expect(await failure(setPin(c, accountId, '246810'))).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, details: 'PIN_REQUIRED' });
      expect(await setPin(c, accountId, '246810', PIN)).toEqual({});
    });

    it('answers NOT_FOUND DEVICE_NOT_FOUND to SetPin from a revoked Device and leaves the Account\'s PIN unchanged', async () => {
      const c = await start();
      const { accountId } = await lockedNumber(c);
      const setter = (await pg.admin.query('select id from identity.devices where account_id = $1 and slot = 4', [accountId])).rows[0].id as string;
      await pg.admin.query('update identity.devices set revoked_at = now() where id = $1', [setter]);
      const before = (await pg.admin.query('select pin_hash from identity.registration_locks where account_id = $1', [accountId])).rows[0].pin_hash;

      expect(await failure(setPin(c, accountId, '246810', PIN, md(), setter))).toMatchObject({ code: grpc.status.NOT_FOUND, details: 'DEVICE_NOT_FOUND' });

      expect((await pg.admin.query('select pin_hash from identity.registration_locks where account_id = $1', [accountId])).rows[0].pin_hash).toBe(before);
    });

    it('answers UNAUTHENTICATED to SetPin and VerifyPin with no internal token, and PERMISSION_DENIED for another audience', async () => {
      const c = await start();

      await expect(callUnary((cb) => c.setPin({ accountId: 'x', deviceId: 'y', pin: PIN, currentPin: '' }, cb))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
      await expect(callUnary((cb) => c.verifyPin({ phone: number(), code: '123456', pin: PIN, clientIp: '' }, cb))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
      await expect(setPin(c, 'x', PIN, '', md(signInternalToken('svc-keys')))).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    });

    it('writes neither the PIN nor a wrong PIN to the logs', async () => {
      const lines: string[] = [];
      const sink = (m: unknown) => void lines.push(JSON.stringify(m));
      const c = await start({ logger: { log: sink, error: sink, warn: sink, debug: sink, verbose: sink, fatal: sink } });
      const { phone, code, accountId } = await lockedNumber(c);

      for (let i = 0; i < 5; i += 1) await failure(verifyWith(c, phone, code, WRONG));
      await failure(setPin(c, accountId, '246810', WRONG));

      const logs = lines.join('\n');
      for (const secret of [PIN, WRONG, '246810']) expect(logs).not.toContain(secret);
    });
  });

  it('calls contactsIndexer on VerifyCode with the transient phone and serves active deviceIds over ListAccountDevices', async () => {
    const indexed: Array<{ accountId: string; phone: string }> = [];
    const c = await start({
      contactsIndexer: {
        indexAccount: async (accountId, phone) => {
          indexed.push({ accountId, phone });
        },
      },
    });

    const alicePhone = number();
    const bobPhone = number();
    await requestCode(c, alicePhone);
    await requestCode(c, bobPhone);
    const alice = await verify(c, alicePhone, (await peek(c, alicePhone)).code);
    const bob = await verify(c, bobPhone, (await peek(c, bobPhone)).code);

    expect(indexed).toEqual([
      { accountId: alice.accountId, phone: alicePhone },
      { accountId: bob.accountId, phone: bobPhone },
    ]);

    const listed = await callUnary((cb) => c.listAccountDevices({ accountIds: [alice.accountId, bob.accountId] }, md(), cb));
    const byAcc = new Map(listed.accounts.map((a) => [a.accountId, a.deviceIds]));
    expect(byAcc.get(alice.accountId)).toEqual([alice.deviceId]);
    expect(byAcc.get(bob.accountId)).toEqual([bob.deviceId]);

    // Revoking Alice's device removes it from ListAccountDevices
    await revoke(c, alice.deviceId);
    const afterRevoke = await callUnary((cb) => c.listAccountDevices({ accountIds: [alice.accountId, bob.accountId] }, md(), cb));
    const byAccAfter = new Map(afterRevoke.accounts.map((a) => [a.accountId, a.deviceIds]));
    expect(byAccAfter.get(alice.accountId)).toBeUndefined();
    expect(byAccAfter.get(bob.accountId)).toEqual([bob.deviceId]);
  });
});
