import { generateKeyPairSync } from 'node:crypto';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { DevOtpProvider } from '../otp/dev.provider';
import { DevOtpSink } from '../otp/dev-sink';
import { OtpService } from '../otp/otp.service';
import { OtpRateLimiter } from '../otp/rate-limit';
import { VerifyRateLimiter } from '../otp/verify-rate-limit';
import { LockService } from '../lock/lock.service';
import { SCHEMA } from '../schema';
import { SessionService } from '../session/session.service';
import { AccountsService } from './accounts.service';

let ipSeq = 0;
/** A client address no other entry in this file used: code entry is limited per address, so specs must not share one by accident. */
const ip = (): string => `198.19.${Math.floor(ipSeq / 250)}.${(ipSeq += 1) % 250}`;

const signAccess = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';

/** A real Ed25519 public key, raw 32 bytes. */
function publicKey(): Buffer {
  const der = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
  return der.subarray(der.length - 32);
}

describe('AccountsService.verifyCode (real Postgres and Valkey)', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let valkey: Valkey;
  let service: ServiceDb;
  let seq = 0;
  let lockClock = Date.now();

  beforeAll(async () => {
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_identity', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_identity', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
    valkey = createValkey(vk.url);
  });
  afterAll(async () => {
    valkey?.disconnect();
    await service?.pool.end();
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  function setup() {
    const sink = new DevOtpSink();
    const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: HMAC_KEY });
    lockClock = Date.now();
    const locks = new LockService({ db: service.db, hmacKey: HMAC_KEY, argon: { memoryKiB: 64, passes: 1, parallelism: 1 }, now: () => lockClock });
    const accounts = new AccountsService({ db: service.db, otp, sessions: new SessionService({ db: service.db, signAccess }), locks, verifyLimiter: new VerifyRateLimiter(valkey) });
    seq += 1;
    const phone = `+38066${String(seq).padStart(7, '0')}`;
    const request = () => otp.requestCode({ phone, clientIp: `10.1.0.${seq}`, fingerprint: `fingerprint-${seq}-abcdef` });
    return { sink, otp, accounts, locks, phone, request };
  }

  it('creates an Account and a Primary Device holding the identity key, and stores no clear phone or code', async () => {
    const { sink, accounts, phone, request } = setup();
    await request();
    const code = sink.peek(phone)!;
    const key = publicKey();

    const result = await accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: 'Моя Pixel', identityPublicKey: key });

    const acc = (await pg.admin.query('select * from identity.accounts where id = $1', [result.accountId])).rows;
    expect(acc).toHaveLength(1);
    const dev = (await pg.admin.query('select * from identity.devices where id = $1', [result.deviceId])).rows;
    expect(dev).toHaveLength(1);
    expect(dev[0]).toMatchObject({ account_id: result.accountId, slot: 0, name: 'Моя Pixel' });
    expect(Buffer.compare(dev[0].identity_public_key, key)).toBe(0);
    const dump = JSON.stringify([acc, (await pg.admin.query('select * from identity.codes')).rows, (await pg.admin.query('select * from identity.outbox')).rows]);
    expect(acc[0].phone_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(dump).not.toContain(phone);
    expect(dump).not.toContain(phone.slice(1));
    expect(dump).not.toContain(`"${code}"`);
  });

  const count = async (table: 'accounts' | 'devices') => (await pg.admin.query(`select count(*)::int as n from identity.${table}`)).rows[0].n as number;
  const wrongOf = (code: string) => (code === '000000' ? '000001' : '000000');

  it('refuses a wrong code with INVALID_CODE and creates nothing', async () => {
    const { sink, accounts, phone, request } = setup();
    await request();
    const [a, d] = [await count('accounts'), await count('devices')];

    await expect(accounts.verifyCode({ clientIp: ip(), phone, code: wrongOf(sink.peek(phone)!), deviceName: 'x', identityPublicKey: publicKey() })).rejects.toMatchObject({ code: 'INVALID_CODE' });

    expect([await count('accounts'), await count('devices')]).toEqual([a, d]);
  });

  it('retires the code after 5 wrong entries: the 6th try with the right code is refused and creates nothing', async () => {
    const { sink, accounts, phone, request } = setup();
    await request();
    const code = sink.peek(phone)!;
    const before = await count('accounts');
    for (let i = 0; i < 5; i++) {
      await expect(accounts.verifyCode({ clientIp: ip(), phone, code: wrongOf(code), deviceName: 'x', identityPublicKey: publicKey() })).rejects.toMatchObject({ code: 'INVALID_CODE' });
    }

    await expect(accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: 'x', identityPublicKey: publicKey() })).rejects.toMatchObject({ code: 'INVALID_CODE' });

    expect(await count('accounts')).toBe(before);
  });

  it('accepts the right code after 4 wrong entries', async () => {
    const { sink, accounts, phone, request } = setup();
    await request();
    const code = sink.peek(phone)!;
    for (let i = 0; i < 4; i++) await accounts.verifyCode({ clientIp: ip(), phone, code: wrongOf(code), deviceName: 'x', identityPublicKey: publicKey() }).catch(() => undefined);

    await expect(accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: 'x', identityPublicKey: publicKey() })).resolves.toMatchObject({ accountId: expect.any(String) });
  });

  it('uses the code once: a second verification with it is refused', async () => {
    const { sink, accounts, phone, request } = setup();
    await request();
    const code = sink.peek(phone)!;
    await accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: 'x', identityPublicKey: publicKey() });
    const devicesBefore = await count('devices');

    await expect(accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: 'y', identityPublicKey: publicKey() })).rejects.toMatchObject({ code: 'INVALID_CODE' });

    expect(await count('devices')).toBe(devicesBefore);
  });

  it('re-registers a number that already has an Account: the same Account, a new Primary Device, the code spent (ADR 0009; the revocation itself is in reregister.spec.ts)', async () => {
    const { sink, accounts, phone, request, otp } = setup();
    await request();
    const first = await accounts.verifyCode({ clientIp: ip(), phone, code: sink.peek(phone)!, deviceName: 'first', identityPublicKey: publicKey() });
    // The limiter allows one request a minute per number: move past it with a second service clock.
    const later = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey, () => Date.now() + 120_000), hmacKey: HMAC_KEY });
    await later.requestCode({ phone, clientIp: '10.9.9.9', fingerprint: 'fingerprint-again-abcdef' });
    const code = sink.peek(phone)!;

    const second = await accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: 'second', identityPublicKey: publicKey() });

    expect(second.accountId).toBe(first.accountId);
    expect(second.deviceId).not.toBe(first.deviceId);
    expect(await otp.consume(phone, code, service.db)).toBe(false);
  });

  it.each([
    { why: 'an empty name', name: '   ', key: publicKey() },
    { why: 'a name over 64 characters', name: 'x'.repeat(65), key: publicKey() },
    { why: 'a 31-byte key', name: 'ok', key: Buffer.alloc(31, 1) },
    { why: 'a 33-byte key', name: 'ok', key: Buffer.alloc(33, 1) },
  ])('refuses $why with INVALID_DEVICE and leaves the code unused', async ({ name, key }) => {
    const { sink, accounts, phone, request } = setup();
    await request();
    const code = sink.peek(phone)!;

    await expect(accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: name, identityPublicKey: key })).rejects.toMatchObject({ code: 'INVALID_DEVICE' });

    await expect(accounts.verifyCode({ clientIp: ip(), phone, code, deviceName: 'ok', identityPublicKey: publicKey() })).resolves.toBeDefined();
  });

  it('refuses a non-+380 number with UNSUPPORTED_REGION', async () => {
    const { accounts } = setup();

    await expect(accounts.verifyCode({ clientIp: ip(), phone: '+14155550100', code: '123456', deviceName: 'x', identityPublicKey: publicKey() })).rejects.toMatchObject({ code: 'UNSUPPORTED_REGION' });
  });

  describe('Registration Lock', () => {
    const PIN = '730419';
    const WRONG_PIN = '111111';
    const HOUR = 3_600_000;
    const DAY = 24 * HOUR;

    /** A registered Account with a PIN, and a fresh code for its number (a second request, past the 60 s limit). */
    async function lockedAccount() {
      const ctx = setup();
      await ctx.request();
      const first = await ctx.accounts.verifyCode({ clientIp: ip(), phone: ctx.phone, code: ctx.sink.peek(ctx.phone)!, deviceName: 'first', identityPublicKey: publicKey() });
      await ctx.locks.setPin(first.accountId, first.deviceId, PIN);
      const later = new OtpService({ provider: new DevOtpProvider(ctx.sink), db: service.db, limiter: new OtpRateLimiter(valkey, () => Date.now() + 120_000), hmacKey: HMAC_KEY });
      await later.requestCode({ phone: ctx.phone, clientIp: '10.9.9.9', fingerprint: `fingerprint-again-${seq}-abcdef` });
      const code = ctx.sink.peek(ctx.phone)!;
      const register = (pin?: string) => ctx.accounts.verifyCode({ clientIp: ip(), phone: ctx.phone, code, deviceName: 'second', identityPublicKey: publicKey(), pin });
      const lockRow = async () => (await pg.admin.query('select * from identity.registration_locks where account_id = $1', [first.accountId])).rows[0];
      return { ...ctx, accountId: first.accountId, code, register, lockRow, devices: () => count('devices') };
    }

    it('refuses a registration that has the right code but no PIN when a lock exists, and adds no Device', async () => {
      const { register, devices } = await lockedAccount();
      const before = await devices();

      await expect(register(undefined)).rejects.toMatchObject({ code: 'PIN_REQUIRED' });

      expect(await devices()).toBe(before);
    });

    it('keeps the code usable after a refusal for the PIN, and counts a missing PIN as no wrong try', async () => {
      const { register, lockRow, otp, phone, code } = await lockedAccount();

      await expect(register(undefined)).rejects.toMatchObject({ code: 'PIN_REQUIRED' });
      await expect(register(WRONG_PIN)).rejects.toMatchObject({ code: 'INVALID_PIN' });

      expect((await lockRow()).failed_attempts).toBe(1);
      expect(await otp.consume(phone, code, service.db)).toBe(true);
    });

    it('does not touch the PIN counter for a wrong code: the PIN is judged only after the code is proven', async () => {
      const { accounts, phone, code, lockRow } = await lockedAccount();

      for (let i = 0; i < 6; i += 1) {
        await expect(accounts.verifyCode({ clientIp: ip(), phone, code: wrongOf(code), deviceName: 'x', identityPublicKey: publicKey(), pin: WRONG_PIN })).rejects.toMatchObject({ code: 'INVALID_CODE' });
      }

      expect((await lockRow()).failed_attempts).toBe(0);
    });

    it('locks registration for 24 h after 5 wrong PINs and for 48 h after the next 5', async () => {
      const { register, lockRow } = await lockedAccount();
      const start = lockClock;
      for (let i = 0; i < 4; i += 1) await expect(register(WRONG_PIN)).rejects.toMatchObject({ code: 'INVALID_PIN' });

      await expect(register(WRONG_PIN)).rejects.toMatchObject({ code: 'REGISTRATION_LOCKED' });
      expect(new Date((await lockRow()).locked_until).getTime()).toBe(start + 24 * HOUR);
      lockClock = start + 24 * HOUR - 1000;
      await expect(register(PIN)).rejects.toMatchObject({ code: 'REGISTRATION_LOCKED' });

      lockClock = start + 24 * HOUR;
      for (let i = 0; i < 4; i += 1) await expect(register(WRONG_PIN)).rejects.toMatchObject({ code: 'INVALID_PIN' });
      await expect(register(WRONG_PIN)).rejects.toMatchObject({ code: 'REGISTRATION_LOCKED' });
      expect(new Date((await lockRow()).locked_until).getTime()).toBe(start + 24 * HOUR + 48 * HOUR);
    });

    it('takes the right PIN, resets the counters and completes the re-registration, spending the code', async () => {
      const { register, lockRow, devices, otp, phone, code, accountId } = await lockedAccount();
      await expect(register(WRONG_PIN)).rejects.toMatchObject({ code: 'INVALID_PIN' });
      const before = await devices();

      await expect(register(PIN)).resolves.toMatchObject({ accountId });

      expect((await lockRow()).failed_attempts).toBe(0);
      expect(await devices()).toBe(before + 1);
      expect(await otp.consume(phone, code, service.db)).toBe(false);
    });

    it('stops asking for the PIN once the Account has been inactive for 7 days, and not before', async () => {
      const { register } = await lockedAccount();

      lockClock += 7 * DAY - HOUR;
      await expect(register(undefined)).rejects.toMatchObject({ code: 'PIN_REQUIRED' });
      lockClock += 2 * HOUR;
      await expect(register(undefined)).resolves.toMatchObject({ deviceId: expect.any(String) });
    });

    it('ignores a PIN sent for a number with no lock, and registers a new number as usual', async () => {
      const { sink, accounts, phone, request } = setup();
      await request();

      await expect(accounts.verifyCode({ clientIp: ip(), phone, code: sink.peek(phone)!, deviceName: 'x', identityPublicKey: publicKey(), pin: PIN })).resolves.toMatchObject({ accountId: expect.any(String) });
    });

    it.each(['12345', '1234567', 'abcdef', '12 456'])('refuses the malformed PIN %j with INVALID_PIN_FORMAT before judging anything', async (bad) => {
      const { register, lockRow } = await lockedAccount();

      await expect(register(bad)).rejects.toMatchObject({ code: 'INVALID_PIN_FORMAT' });

      expect((await lockRow()).failed_attempts).toBe(0);
    });

    describe('verifyPin', () => {
      it('answers pinRequired true for the right PIN and leaves the code unused', async () => {
        const { accounts, otp, phone, code } = await lockedAccount();

        await expect(accounts.verifyPin({ clientIp: ip(), phone, code, pin: PIN })).resolves.toEqual({ pinRequired: true });

        expect(await otp.check(phone, code, service.db)).toBe(true);
      });

      it('answers pinRequired false for a number whose Account has no lock', async () => {
        const { sink, accounts, phone, request } = setup();
        await request();

        await expect(accounts.verifyPin({ clientIp: ip(), phone, code: sink.peek(phone)!, pin: undefined })).resolves.toEqual({ pinRequired: false });
      });

      it('answers PIN_REQUIRED without a PIN, INVALID_PIN for a wrong one, and locks at the 5th', async () => {
        const { accounts, lockRow, phone, code } = await lockedAccount();

        await expect(accounts.verifyPin({ clientIp: ip(), phone, code, pin: undefined })).rejects.toMatchObject({ code: 'PIN_REQUIRED' });
        for (let i = 0; i < 4; i += 1) await expect(accounts.verifyPin({ clientIp: ip(), phone, code, pin: WRONG_PIN })).rejects.toMatchObject({ code: 'INVALID_PIN' });
        await expect(accounts.verifyPin({ clientIp: ip(), phone, code, pin: WRONG_PIN })).rejects.toMatchObject({ code: 'REGISTRATION_LOCKED' });

        expect((await lockRow()).lock_level).toBe(1);
      });

      it('answers INVALID_CODE for a wrong code and does not count the PIN', async () => {
        const { accounts, lockRow, phone, code } = await lockedAccount();

        await expect(accounts.verifyPin({ clientIp: ip(), phone, code: wrongOf(code), pin: WRONG_PIN })).rejects.toMatchObject({ code: 'INVALID_CODE' });

        expect((await lockRow()).failed_attempts).toBe(0);
      });
    });
  });
});
