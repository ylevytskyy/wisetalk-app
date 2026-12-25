import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccessTokenSigner, createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { LockService } from '../lock/lock.service';
import { DevOtpProvider } from '../otp/dev.provider';
import { DevOtpSink } from '../otp/dev-sink';
import { OtpService } from '../otp/otp.service';
import { OtpRateLimiter } from '../otp/rate-limit';
import { VerifyRateLimiter } from '../otp/verify-rate-limit';
import { SCHEMA } from '../schema';
import { SessionService } from '../session/session.service';
import { AccountsService } from './accounts.service';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
const HOUR = 60 * 60 * 1000;
const signAccess = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });

const publicKey = (): Buffer => {
  const der = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
  return Buffer.from(der.subarray(der.length - 32));
};
const wrongOf = (code: string) => (code === '000000' ? '000001' : '000000');

// R-03: entering a code needs no Session, so entries are limited per number and per IP. Limits here are small so a test is short;
// the defaults are in verify-rate-limit.spec.ts.
describe('code entry is throttled per number and per IP (real Postgres and Valkey)', () => {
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

  function setup() {
    seq += 1;
    let clock = 1_700_000_000_000 + seq * 1000 * HOUR;
    const sink = new DevOtpSink();
    const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: HMAC_KEY });
    const locks = new LockService({ db: service.db, hmacKey: HMAC_KEY, argon: { memoryKiB: 64, passes: 1, parallelism: 1 } });
    const verifyLimiter = new VerifyRateLimiter(valkey, () => clock, { numberPerHour: 2, ipPerHour: 3 });
    const accounts = new AccountsService({ db: service.db, otp, sessions: new SessionService({ db: service.db, signAccess }), locks, verifyLimiter });
    const newNumber = async () => {
      seq += 1;
      const phone = `+38050${String(seq).padStart(7, '0')}`;
      await otp.requestCode({ phone, clientIp: `10.5.0.${seq % 250}`, fingerprint: `fingerprint-${seq}-abcdefgh` });
      return { phone, code: sink.peek(phone)! };
    };
    const enter = (phone: string, code: string, clientIp: string) => accounts.verifyCode({ phone, code, deviceName: 'x', identityPublicKey: publicKey(), clientIp });
    const attempts = async (phone: string) =>
      (await pg.admin.query(`select attempts, consumed_at from identity.codes where phone_hash = $1 order by created_at desc limit 1`, [otp.phoneHash(phone)])).rows[0] as { attempts: number; consumed_at: Date | null };
    return { accounts, newNumber, enter, attempts, advance: (ms: number) => void (clock += ms) };
  }

  it('refuses a 3rd entry for one number within an hour with RATE_LIMITED, whatever the IP, counting it against nothing and leaving the live code untouched', async () => {
    const { newNumber, enter, attempts, advance } = setup();
    const { phone, code } = await newNumber();
    await expect(enter(phone, wrongOf(code), '198.51.100.1')).rejects.toMatchObject({ code: 'INVALID_CODE' });
    await expect(enter(phone, wrongOf(code), '198.51.100.2')).rejects.toMatchObject({ code: 'INVALID_CODE' });

    await expect(enter(phone, code, '198.51.100.3')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(enter(phone, wrongOf(code), '198.51.100.4')).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    expect(await attempts(phone)).toMatchObject({ attempts: 2, consumed_at: null });
    advance(HOUR + 1000);
    await expect(enter(phone, code, '198.51.100.5')).resolves.toMatchObject({ accountId: expect.any(String) });
  });

  it('refuses a 4th entry from one IP within an hour across different numbers, and still admits another IP', async () => {
    const { newNumber, enter } = setup();
    const ip = '203.0.113.9';
    const numbers = [await newNumber(), await newNumber(), await newNumber(), await newNumber()];
    for (const n of numbers.slice(0, 3)) await expect(enter(n.phone, wrongOf(n.code), ip)).rejects.toMatchObject({ code: 'INVALID_CODE' });

    await expect(enter(numbers[3]!.phone, numbers[3]!.code, ip)).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    await expect(enter(numbers[3]!.phone, numbers[3]!.code, '203.0.113.10')).resolves.toMatchObject({ accountId: expect.any(String) });
  });

  it('counts VerifyPin entries and VerifyCode entries together, and refuses a PIN check with RATE_LIMITED without judging the code', async () => {
    const { accounts, newNumber, enter, attempts } = setup();
    const { phone, code } = await newNumber();
    await expect(accounts.verifyPin({ phone, code: wrongOf(code), pin: '', clientIp: '198.51.100.20' })).rejects.toMatchObject({ code: 'INVALID_CODE' });
    await expect(enter(phone, wrongOf(code), '198.51.100.21')).rejects.toMatchObject({ code: 'INVALID_CODE' });

    await expect(accounts.verifyPin({ phone, code, pin: '', clientIp: '198.51.100.22' })).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    expect(await attempts(phone)).toMatchObject({ attempts: 2, consumed_at: null });
  });

  it('uses up no quota for an entry that is malformed before it touches any code', async () => {
    const { accounts, newNumber, enter } = setup();
    const { phone, code } = await newNumber();
    const ip = '198.51.100.30';
    for (let i = 0; i < 6; i++) {
      await expect(enter(phone, 'abc', ip)).rejects.toMatchObject({ code: 'INVALID_CODE' });
      await expect(accounts.verifyCode({ phone, code, deviceName: '', identityPublicKey: publicKey(), clientIp: ip })).rejects.toMatchObject({ code: 'INVALID_DEVICE' });
      await expect(accounts.verifyPin({ phone, code: 'abc', clientIp: ip })).rejects.toMatchObject({ code: 'INVALID_CODE' });
    }

    await expect(enter(phone, code, ip)).resolves.toMatchObject({ accountId: expect.any(String) });
  });
});
