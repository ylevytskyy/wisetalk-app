import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAccessTokenSigner,
  createServiceDb,
  createValkey,
  provisionServiceSchema,
  runMigrations,
  type ServiceDb,
  type Valkey,
} from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { OutboxRelay, type OutgoingMessage } from '@wisetalk/server-kafka';
import { LockService } from '../lock/lock.service';
import { NoticesService } from '../notices/notices.service';
import { DevOtpProvider } from '../otp/dev.provider';
import { DevOtpSink } from '../otp/dev-sink';
import { OtpService } from '../otp/otp.service';
import { OtpRateLimiter } from '../otp/rate-limit';
import { VerifyRateLimiter } from '../otp/verify-rate-limit';
import { SCHEMA } from '../schema';
import { SessionService } from '../session/session.service';
import { AccountsService } from './accounts.service';

let ipSeq = 0;
/** A client address no other entry in this file used: code entry is limited per address, so specs must not share one by accident. */
const ip = (): string => `198.19.${Math.floor(ipSeq / 250)}.${(ipSeq += 1) % 250}`;

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
const signAccess = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });

const publicKey = (): Buffer => {
  const der = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
  return Buffer.from(der.subarray(der.length - 32));
};

// ADR 0009: registering a number that already has an Account makes the new phone the Primary Device and revokes every earlier one.
describe('re-registration (real Postgres and Valkey)', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let valkey: Valkey;
  let service: ServiceDb;
  let seq = 0;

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

  /** An Account with a Primary and a Linked Device, each holding a refresh token, and helpers for the attempts that follow. */
  async function accountWithTwoDevices(opts: { signAccess?: typeof signAccess } = {}) {
    seq += 1;
    const phone = `+38068${String(seq).padStart(7, '0')}`;
    const sink = new DevOtpSink();
    let minutes = 0;
    // The limiter allows one request a minute per number: each code is requested "later" than the one before.
    const freshCode = async (): Promise<string> => {
      minutes += 2;
      const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey, () => Date.now() + minutes * 60_000), hmacKey: HMAC_KEY });
      await otp.requestCode({ phone, clientIp: `10.3.${seq % 250}.${minutes}`, fingerprint: `fingerprint-${seq}-${minutes}-abcdef` });
      return sink.peek(phone)!;
    };
    const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: HMAC_KEY });
    const sessions = new SessionService({ db: service.db, signAccess });
    const locks = new LockService({ db: service.db, hmacKey: HMAC_KEY, argon: { memoryKiB: 64, passes: 1, parallelism: 1 } });
    const accounts = new AccountsService({ db: service.db, otp, sessions, locks, verifyLimiter: new VerifyRateLimiter(valkey) });
    const attempt = new AccountsService({ db: service.db, otp, sessions: opts.signAccess === undefined ? sessions : new SessionService({ db: service.db, signAccess: opts.signAccess }), locks, verifyLimiter: new VerifyRateLimiter(valkey) });

    const first = await accounts.verifyCode({ clientIp: ip(), phone, code: await freshCode(), deviceName: 'Primary phone', identityPublicKey: publicKey() });
    const linkedId = (
      await service.pool.query(`insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 1, 'Tablet', $2) returning id`, [first.accountId, publicKey()])
    ).rows[0].id as string;
    const linked = await sessions.issue(service.db, { accountId: first.accountId, deviceId: linkedId });
    const register = async (code: string, pin?: string) => attempt.verifyCode({ clientIp: ip(), phone, code, deviceName: 'New phone', identityPublicKey: publicKey(), pin });
    return { phone, sink, otp, sessions, locks, accounts, freshCode, register, first, linked, linkedId };
  }

  it('revokes every earlier Device so each of their refresh tokens is refused, and the new Primary starts a live Session', async () => {
    const { sessions, freshCode, register, first, linked } = await accountWithTwoDevices();

    const result = await register(await freshCode());

    expect(result.accountId).toBe(first.accountId);
    await expect(sessions.refresh(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
    await expect(sessions.refresh(linked.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
    const live = (await pg.admin.query('select id, slot, name from identity.devices where account_id = $1 and revoked_at is null', [first.accountId])).rows;
    expect(live).toEqual([{ id: result.deviceId, slot: 0, name: 'New phone' }]);
    await expect(sessions.refresh(result.session.refreshToken)).resolves.toMatchObject({ deviceId: result.deviceId });
  });

  const outboxRows = async (accountId: string) =>
    (await pg.admin.query(`select message_id, topic, key, payload, published_at from identity.outbox where key = $1 order by id`, [accountId])).rows;

  it('writes exactly one AccountReregistered event to the outbox, naming the new Device and every revoked one', async () => {
    const { freshCode, register, first, linkedId } = await accountWithTwoDevices();
    expect(await outboxRows(first.accountId)).toEqual([]);

    const result = await register(await freshCode());

    const rows = await outboxRows(first.accountId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ topic: 'wisetalk.identity.v1.AccountReregistered', key: first.accountId, published_at: null });
    expect(rows[0].message_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0].payload).toEqual({
      accountId: first.accountId,
      newDeviceId: result.deviceId,
      revokedDeviceIds: [first.deviceId, linkedId].sort(),
      occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });
  });

  it('does all of it in one transaction: when the new Session can not be issued nothing is revoked, no event is written and the code stays usable', async () => {
    const failing: typeof signAccess = () => {
      throw new Error('signer down');
    };
    const { sessions, otp, phone, freshCode, register, first, linked } = await accountWithTwoDevices({ signAccess: failing });
    const code = await freshCode();

    await expect(register(code)).rejects.toThrow('signer down');

    expect((await pg.admin.query('select count(*)::int as n from identity.devices where account_id = $1 and revoked_at is null', [first.accountId])).rows[0].n).toBe(2);
    expect(await outboxRows(first.accountId)).toEqual([]);
    await expect(sessions.refresh(first.session.refreshToken)).resolves.toBeDefined();
    await expect(sessions.refresh(linked.refreshToken)).resolves.toBeDefined();
    expect(await otp.consume(phone, code, service.db)).toBe(true);
  });

  const notices = () => new NoticesService({ db: service.db });

  it('stores a notice for the old Primary when a new phone completes registration, and shows it only to that Device', async () => {
    const { freshCode, register, first, linkedId } = await accountWithTwoDevices();

    const result = await register(await freshCode());

    const mine = await notices().list(first.accountId, first.deviceId);
    expect(mine).toEqual([{ id: expect.any(String), outcome: 'REGISTRATION_COMPLETED', createdAt: expect.any(Number) }]);
    expect(Math.abs(mine[0]!.createdAt - Date.now() / 1000)).toBeLessThan(60);
    expect(await notices().list(first.accountId, linkedId)).toEqual([]);
    expect(await notices().list(first.accountId, result.deviceId)).toEqual([]);
  });

  describe('Registration Lock', () => {
    const PIN = '730419';
    const WRONG_PIN = '111111';

    it.each([
      { why: 'no PIN', pins: [undefined], outcome: 'REGISTRATION_REFUSED_PIN_REQUIRED', code: 'PIN_REQUIRED' },
      { why: 'a wrong PIN', pins: [WRONG_PIN], outcome: 'REGISTRATION_REFUSED_INVALID_PIN', code: 'INVALID_PIN' },
      { why: 'the 5th wrong PIN, which locks', pins: [WRONG_PIN, WRONG_PIN, WRONG_PIN, WRONG_PIN, WRONG_PIN], outcome: 'REGISTRATION_REFUSED_LOCKED', code: 'REGISTRATION_LOCKED' },
    ])(
      'stores a notice for the old Primary for an attempt the PIN blocks ($why) but revokes nothing, writes no event and leaves the code usable',
      async ({ pins, outcome, code }) => {
        const { sessions, locks, otp, phone, freshCode, register, first, linked } = await accountWithTwoDevices();
        await locks.setPin(first.accountId, first.deviceId, PIN);
        const oneTime = await freshCode();

        let last: unknown;
        for (const pin of pins) last = await register(oneTime, pin).then(() => undefined, (e: unknown) => e);

        expect(last).toMatchObject({ code });
        const mine = await notices().list(first.accountId, first.deviceId);
        expect(mine).toHaveLength(pins.length);
        expect(mine[0]).toMatchObject({ outcome });
        expect((await pg.admin.query('select count(*)::int as n from identity.devices where account_id = $1 and revoked_at is null', [first.accountId])).rows[0].n).toBe(2);
        expect(await outboxRows(first.accountId)).toEqual([]);
        await expect(sessions.refresh(first.session.refreshToken)).resolves.toBeDefined();
        await expect(sessions.refresh(linked.refreshToken)).resolves.toBeDefined();
        expect(await otp.consume(phone, oneTime, service.db)).toBe(true);
      },
    );

    it('stores no notice when the code is wrong: nothing was proven', async () => {
      const { locks, freshCode, register, first } = await accountWithTwoDevices();
      await locks.setPin(first.accountId, first.deviceId, PIN);
      const code = await freshCode();

      await expect(register(code === '000000' ? '000001' : '000000', PIN)).rejects.toMatchObject({ code: 'INVALID_CODE' });

      expect(await notices().list(first.accountId, first.deviceId)).toEqual([]);
    });

    it.each([
      { why: 'a wrong PIN', pin: WRONG_PIN, outcome: 'REGISTRATION_REFUSED_INVALID_PIN' },
      { why: 'the right PIN', pin: PIN, outcome: 'PIN_CHECKED' },
    ])('stores a notice for the old Primary when a PIN check ($why) follows a proven code, and does not spend the code or revoke anything', async ({ pin, outcome }) => {
      const { sessions, locks, accounts, otp, phone, freshCode, first } = await accountWithTwoDevices();
      await locks.setPin(first.accountId, first.deviceId, PIN);
      const code = await freshCode();

      await accounts.verifyPin({ clientIp: ip(), phone, code, pin }).catch(() => undefined);

      expect(await notices().list(first.accountId, first.deviceId)).toMatchObject([{ outcome }]);
      await expect(sessions.refresh(first.session.refreshToken)).resolves.toBeDefined();
      expect(await otp.check(phone, code, service.db)).toBe(true);
    });

    it('stores no notice for a PIN check with a wrong code', async () => {
      const { locks, accounts, phone, freshCode, first } = await accountWithTwoDevices();
      await locks.setPin(first.accountId, first.deviceId, PIN);
      const code = await freshCode();

      await expect(accounts.verifyPin({ clientIp: ip(), phone, code: code === '000000' ? '000001' : '000000', pin: PIN })).rejects.toMatchObject({ code: 'INVALID_CODE' });

      expect(await notices().list(first.accountId, first.deviceId)).toEqual([]);
    });

    it('completes with the right PIN: old Devices revoked, one event, a COMPLETED notice, and the lock stays for the new Primary', async () => {
      const { sessions, locks, freshCode, register, first } = await accountWithTwoDevices();
      await locks.setPin(first.accountId, first.deviceId, PIN);

      await register(await freshCode(), PIN);

      await expect(sessions.refresh(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
      expect(await outboxRows(first.accountId)).toHaveLength(1);
      expect(await notices().list(first.accountId, first.deviceId)).toMatchObject([{ outcome: 'REGISTRATION_COMPLETED' }]);
      // The lock belongs to the Account, not to a Device: the next re-registration needs the PIN again.
      await expect(register(await freshCode(), undefined)).rejects.toMatchObject({ code: 'PIN_REQUIRED' });
    });
  });

  it('lets exactly one of two simultaneous registrations with the same code win: one live Primary, one event', async () => {
    const { freshCode, register, first } = await accountWithTwoDevices();
    const code = await freshCode();

    const results = await Promise.allSettled([register(code), register(code), register(code)]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['INVALID_CODE', 'INVALID_CODE']);
    expect(await outboxRows(first.accountId)).toHaveLength(1);
    expect((await pg.admin.query('select count(*)::int as n from identity.devices where account_id = $1 and revoked_at is null', [first.accountId])).rows[0].n).toBe(1);
    expect(await notices().list(first.accountId, first.deviceId)).toHaveLength(1);
  });

  it('registers and stores no notice when the Account has no live Primary to tell', async () => {
    const { sessions, freshCode, register, first } = await accountWithTwoDevices();
    await sessions.revokeDevice(first.deviceId);

    const result = await register(await freshCode());

    expect(result.deviceId).toBeDefined();
    expect(await notices().list(first.accountId, first.deviceId)).toEqual([]);
    const reregRows = (await outboxRows(first.accountId)).filter((r: { topic: string }) => r.topic === 'wisetalk.identity.v1.AccountReregistered');
    expect(reregRows).toHaveLength(1);
    expect(reregRows[0]!.payload).toMatchObject({ revokedDeviceIds: [expect.any(String)] });
  });

  it('hands the relay one message for the event, once: a second sweep publishes nothing', async () => {
    const { freshCode, register, first } = await accountWithTwoDevices();
    const result = await register(await freshCode());
    const sent: OutgoingMessage[] = [];
    const relay = new OutboxRelay({ pool: service.pool, schema: SCHEMA, publisher: { publish: async (m) => void sent.push(m) } });

    await relay.sweepOnce();
    await relay.sweepOnce();

    const mine = sent.filter((m) => m.key === first.accountId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ topic: 'wisetalk.identity.v1.AccountReregistered', messageId: (await outboxRows(first.accountId))[0]!.message_id });
    expect(JSON.parse(mine[0]!.value)).toMatchObject({ accountId: first.accountId, newDeviceId: result.deviceId });
    expect((await outboxRows(first.accountId))[0]!.published_at).not.toBeNull();
  });
});
