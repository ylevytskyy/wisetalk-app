import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccessTokenSigner, createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AccountsService } from '../accounts/accounts.service';
import { LockService } from '../lock/lock.service';
import { DevOtpProvider } from '../otp/dev.provider';
import { DevOtpSink } from '../otp/dev-sink';
import { OtpService } from '../otp/otp.service';
import { OtpRateLimiter } from '../otp/rate-limit';
import { VerifyRateLimiter } from '../otp/verify-rate-limit';
import { SCHEMA } from '../schema';
import { REFRESH_TTL_MS } from '../session/tokens';
import { SessionService } from '../session/session.service';
import { NoticesService } from './notices.service';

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

// R-01 (user decision, ADR 0009): a Device revoked by a completed re-registration reads its Notices once with its last refresh
// token, because its access token (15 min) will long be dead by the time the old phone is switched on.
describe('final read of Notices with the last refresh token (real Postgres and Valkey)', () => {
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

  /** An Account with a Primary Device (and its first refresh token) plus a Linked one, and the means to take the number over. */
  async function account() {
    seq += 1;
    const phone = `+38067${String(seq).padStart(7, '0')}`;
    const sink = new DevOtpSink();
    let minutes = 0;
    const freshCode = async (): Promise<string> => {
      minutes += 2;
      const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey, () => Date.now() + minutes * 60_000), hmacKey: HMAC_KEY });
      await otp.requestCode({ phone, clientIp: `10.4.${seq % 250}.${minutes}`, fingerprint: `fingerprint-${seq}-${minutes}-abcdef` });
      return sink.peek(phone)!;
    };
    const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: HMAC_KEY });
    const sessions = new SessionService({ db: service.db, signAccess });
    const locks = new LockService({ db: service.db, hmacKey: HMAC_KEY, argon: { memoryKiB: 64, passes: 1, parallelism: 1 } });
    const accounts = new AccountsService({ db: service.db, otp, sessions, locks, verifyLimiter: new VerifyRateLimiter(valkey) });
    const first = await accounts.verifyCode({ clientIp: ip(), phone, code: await freshCode(), deviceName: 'Primary phone', identityPublicKey: publicKey() });
    const linkedId = (
      await service.pool.query(`insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 1, 'Tablet', $2) returning id`, [first.accountId, publicKey()])
    ).rows[0].id as string;
    const linked = await sessions.issue(service.db, { accountId: first.accountId, deviceId: linkedId });
    const takeOver = async () => accounts.verifyCode({ clientIp: ip(), phone, code: await freshCode(), deviceName: 'New phone', identityPublicKey: publicKey() });
    return { sessions, accounts, freshCode, takeOver, first, linked, linkedId };
  }

  const notices = (now?: () => number) => new NoticesService({ db: service.db, now });

  it('gives the old Primary the notice of the completed re-registration when it presents its last refresh token, though that token no longer refreshes', async () => {
    const { sessions, takeOver, first } = await account();
    await takeOver();
    await expect(sessions.refresh(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });

    const read = await notices().readFinal(first.session.refreshToken);

    expect(read).toEqual([{ id: expect.any(String), outcome: 'REGISTRATION_COMPLETED', createdAt: expect.any(Number) }]);
  });

  it('refuses a second read with the same token: the notice is readable once', async () => {
    const { takeOver, first } = await account();
    await takeOver();
    await notices().readFinal(first.session.refreshToken);

    await expect(notices().readFinal(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
  });

  it('serves exactly one of several simultaneous reads of the same token', async () => {
    const { takeOver, first } = await account();
    await takeOver();

    const results = await Promise.allSettled([1, 2, 3, 4].map(() => notices().readFinal(first.session.refreshToken)));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['INVALID_REFRESH', 'INVALID_REFRESH', 'INVALID_REFRESH']);
  });

  it('refuses the token of a Device that is still live, and leaves that token usable', async () => {
    const { sessions, first } = await account();

    await expect(notices().readFinal(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });

    await expect(sessions.refresh(first.session.refreshToken)).resolves.toMatchObject({ deviceId: first.deviceId });
  });

  it('refuses the token of a Device revoked by RevokeDevice, which is no re-registration and carries no notice', async () => {
    const { sessions, first } = await account();
    await sessions.revokeDevice(first.deviceId);

    await expect(notices().readFinal(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
  });

  it('refuses the token of a Linked Device revoked by the re-registration: the notice was addressed to the Primary only', async () => {
    const { takeOver, linked } = await account();
    await takeOver();

    await expect(notices().readFinal(linked.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
  });

  it('refuses a token that was rotated before the takeover and serves the newest one', async () => {
    const { sessions, takeOver, first } = await account();
    const rotated = await sessions.refresh(first.session.refreshToken);
    await takeOver();

    await expect(notices().readFinal(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
    await expect(notices().readFinal(rotated.refreshToken)).resolves.toMatchObject([{ outcome: 'REGISTRATION_COMPLETED' }]);
  });

  it('refuses a token past its 30-day expiry', async () => {
    const { takeOver, first } = await account();
    await takeOver();

    await expect(notices(() => Date.now() + REFRESH_TTL_MS + 60_000).readFinal(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
  });

  it.each(['', 'not-a-token', 'x'.repeat(100)])('refuses a token that was never issued (%j)', async (token) => {
    await expect(notices().readFinal(token)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
  });

  it('does not let the spent token refresh or come back to life', async () => {
    const { sessions, takeOver, first } = await account();
    await takeOver();
    await notices().readFinal(first.session.refreshToken);

    await expect(sessions.refresh(first.session.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH' });
    expect((await pg.admin.query('select count(*)::int as n from identity.devices where id = $1 and revoked_at is not null', [first.deviceId])).rows[0].n).toBe(1);
  });
});
