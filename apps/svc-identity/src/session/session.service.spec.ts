import { createHash, generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccessTokenSigner, createAccessTokenVerifier, createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AccountsService } from '../accounts/accounts.service';
import { DevOtpProvider } from '../otp/dev.provider';
import { DevOtpSink } from '../otp/dev-sink';
import { OtpService } from '../otp/otp.service';
import { OtpRateLimiter } from '../otp/rate-limit';
import { VerifyRateLimiter } from '../otp/verify-rate-limit';
import { SCHEMA } from '../schema';
import { DEVICE_REVOKED_TOPIC, REFRESH_GRACE_MS, SessionService } from './session.service';

let ipSeq = 0;
/** A client address no other entry in this file used: code entry is limited per address, so specs must not share one by accident. */
const ip = (): string => `198.19.${Math.floor(ipSeq / 250)}.${(ipSeq += 1) % 250}`;

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
const DAY = 24 * 60 * 60 * 1000;

const pair = generateKeyPairSync('ed25519');
const signAccess = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
const verifyAccess = createAccessTokenVerifier({ 'sess-1': pair.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
const sha256Hex = (v: string) => createHash('sha256').update(v).digest('hex');
const publicKey = () => {
  const der = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
  return Buffer.from(der.subarray(der.length - 32));
};

describe('sessions (real Postgres and Valkey)', () => {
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

  /** A clock the test moves; the services read it for every expiry decision. */
  function setup(opts: { signAccess?: typeof signAccess } = {}) {
    const clock = { ms: Date.UTC(2026, 9, 6, 12, 0, 0) };
    const now = () => clock.ms;
    const sink = new DevOtpSink();
    const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: HMAC_KEY });
    const sessions = new SessionService({ db: service.db, signAccess: opts.signAccess ?? signAccess, now });
    const accounts = new AccountsService({ db: service.db, otp, sessions, verifyLimiter: new VerifyRateLimiter(valkey) });
    seq += 1;
    const phone = `+38067${String(seq).padStart(7, '0')}`;
    const register = async () => {
      await otp.requestCode({ phone, clientIp: `10.2.0.${seq}`, fingerprint: `fingerprint-${seq}-abcdef` });
      return accounts.verifyCode({ clientIp: ip(), phone, code: sink.peek(phone)!, deviceName: 'Pixel', identityPublicKey: publicKey() });
    };
    return { clock, sessions, accounts, register, phone };
  }
  const refreshRows = async (deviceId: string) => (await pg.admin.query('select * from identity.refresh_tokens where device_id = $1', [deviceId])).rows;
  const refused = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string }) => e.code);

  it('issues a Session on registration: access token for the Account and Device, refresh token stored only as a hash', async () => {
    const { clock, register } = setup();

    const { accountId, deviceId, session } = await register();

    expect(verifyAccess(session.accessToken, clock.ms)).toEqual({ accountId, deviceId, exp: session.accessExpiresAt });
    expect(session).toMatchObject({ accountId, deviceId });
    expect(session.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await refreshRows(deviceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(sha256Hex(session.refreshToken));
    expect(JSON.stringify(rows)).not.toContain(session.refreshToken);
    expect(new Date(rows[0].expires_at).getTime()).toBe(clock.ms + 30 * DAY);
    expect(session.refreshExpiresAt).toBe((clock.ms + 30 * DAY) / 1000);
  });

  it('rolls registration back when the Session can not be issued, leaving no Account', async () => {
    const { register } = setup({ signAccess: () => { throw new Error('signer down'); } });
    const before = (await pg.admin.query('select count(*)::int as n from identity.accounts')).rows[0].n as number;

    await expect(register()).rejects.toThrow('signer down');

    expect((await pg.admin.query('select count(*)::int as n from identity.accounts')).rows[0].n).toBe(before);
  });

  it('rotates on refresh: a new pair for the same Device, and the old refresh token is refused after the grace window', async () => {
    const { clock, sessions, register } = setup();
    const { accountId, deviceId, session } = await register();
    clock.ms += 60_000;

    const next = await sessions.refresh(session.refreshToken);

    expect(next.refreshToken).not.toBe(session.refreshToken);
    expect(next.accessToken).not.toBe(session.accessToken);
    expect(verifyAccess(next.accessToken, clock.ms)).toMatchObject({ accountId, deviceId });
    expect(await sessions.refresh(next.refreshToken)).toMatchObject({ deviceId });
    clock.ms += REFRESH_GRACE_MS;
    expect(await refused(sessions.refresh(session.refreshToken))).toBe('INVALID_REFRESH');
  });

  it('accepts a just-rotated token within the grace window without revoking its successor, and revokes the chain once the window passes', async () => {
    const { clock, sessions, register } = setup();
    const { deviceId, session } = await register();
    const firstNext = await sessions.refresh(session.refreshToken);

    // Lost response or concurrent tab re-presents the just-rotated token within the grace window.
    clock.ms += REFRESH_GRACE_MS - 1;
    const graceNext = await sessions.refresh(session.refreshToken);
    expect(graceNext.deviceId).toBe(deviceId);
    expect(graceNext.refreshToken).not.toBe(firstNext.refreshToken);
    // Both successor tokens remain usable.
    const fromFirst = await sessions.refresh(firstNext.refreshToken);
    expect(fromFirst.deviceId).toBe(deviceId);

    // Once the grace window expires, re-presenting the original rotated token revokes the entire chain.
    clock.ms += 1;
    expect(await refused(sessions.refresh(session.refreshToken))).toBe('INVALID_REFRESH');
    expect(await refused(sessions.refresh(graceNext.refreshToken))).toBe('INVALID_REFRESH');
    expect(await refused(sessions.refresh(fromFirst.refreshToken))).toBe('INVALID_REFRESH');
  });

  it('treats a rotated token shown again after the grace window as theft: the token it was rotated into dies too', async () => {
    const { clock, sessions, register } = setup();
    const { session } = await register();
    const next = await sessions.refresh(session.refreshToken);
    clock.ms += REFRESH_GRACE_MS;

    expect(await refused(sessions.refresh(session.refreshToken))).toBe('INVALID_REFRESH');

    expect(await refused(sessions.refresh(next.refreshToken))).toBe('INVALID_REFRESH');
  });

  it('refuses an unknown or malformed refresh token', async () => {
    const { sessions } = setup();

    expect(await refused(sessions.refresh('A'.repeat(43)))).toBe('INVALID_REFRESH');
    expect(await refused(sessions.refresh(''))).toBe('INVALID_REFRESH');
    expect(await refused(sessions.refresh(undefined as unknown as string))).toBe('INVALID_REFRESH');
  });

  it('refuses a refresh token after 30 days, and accepts it the day before', async () => {
    const early = setup();
    const a = await early.register();
    early.clock.ms += 30 * DAY - 1000;
    await expect(early.sessions.refresh(a.session.refreshToken)).resolves.toBeDefined();

    const late = setup();
    const b = await late.register();
    late.clock.ms += 30 * DAY;
    expect(await refused(late.sessions.refresh(b.session.refreshToken))).toBe('INVALID_REFRESH');
  });

  it('refuses the refresh token of a revoked Device, and no access token it ever got lives past 15 minutes', async () => {
    const { clock, sessions, register } = setup();
    const { deviceId, session } = await register();
    const issuedAt = clock.ms;

    await sessions.revokeDevice(deviceId);

    expect(await refused(sessions.refresh(session.refreshToken))).toBe('INVALID_REFRESH');
    expect(session.accessExpiresAt * 1000 - issuedAt).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(verifyAccess(session.accessToken, issuedAt + 15 * 60 * 1000)).toBeUndefined();
  });

  it('revokes idempotently, writes one DeviceRevoked outbox event on first revocation only, and answers DEVICE_NOT_FOUND for an unknown Device', async () => {
    const { clock, sessions, register } = setup();
    const { accountId, deviceId } = await register();

    await sessions.revokeDevice(deviceId);
    await expect(sessions.revokeDevice(deviceId)).resolves.toBeUndefined();

    const rows = (
      await pg.admin.query('select topic, key, payload from identity.outbox where topic = $1 and key = $2', [DEVICE_REVOKED_TOPIC, accountId])
    ).rows as { topic: string; key: string; payload: { accountId: string; deviceId: string; occurredAt: string } }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ accountId, deviceId, occurredAt: new Date(clock.ms).toISOString() });

    expect(await refused(sessions.revokeDevice('00000000-0000-4000-8000-000000000000'))).toBe('DEVICE_NOT_FOUND');
    expect(await refused(sessions.revokeDevice('not-a-uuid'))).toBe('DEVICE_NOT_FOUND');
  });

  it('binds a refresh token to its own Device: another Device of the Account is untouched by its revocation', async () => {
    const { sessions, register } = setup();
    const first = await register();
    const [second] = (
      await pg.admin.query(
        `insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 1, 'Laptop', $2) returning id`,
        [first.accountId, publicKey()],
      )
    ).rows as { id: string }[];
    const secondSession = await sessions.issue(service.db, { accountId: first.accountId, deviceId: second!.id });

    expect(await sessions.refresh(secondSession.refreshToken)).toMatchObject({ accountId: first.accountId, deviceId: second!.id });
    await sessions.revokeDevice(first.deviceId);

    expect(await refused(sessions.refresh(first.session.refreshToken))).toBe('INVALID_REFRESH');
    expect(await sessions.refresh((await sessions.issue(service.db, { accountId: first.accountId, deviceId: second!.id })).refreshToken)).toMatchObject({ deviceId: second!.id });
  });

  it('refuses the refresh token of a Device flagged revoked even if its tokens were not closed', async () => {
    const { sessions, register } = setup();
    const { deviceId, session } = await register();
    await pg.admin.query('update identity.devices set revoked_at = now() where id = $1', [deviceId]);

    expect(await refused(sessions.refresh(session.refreshToken))).toBe('INVALID_REFRESH');
  });

  it('serves concurrent refreshes with the same token within the grace window without revoking the chain', async () => {
    const { sessions, register } = setup();
    const { session } = await register();

    const results = await Promise.allSettled(Array.from({ length: 8 }, () => sessions.refresh(session.refreshToken)));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(8);
  });

  it('leaves no live refresh token when revocation races a refresh, over many tries', async () => {
    for (let i = 0; i < 15; i += 1) {
      const { sessions, register } = setup();
      const { deviceId, session } = await register();

      await Promise.allSettled([sessions.refresh(session.refreshToken), sessions.revokeDevice(deviceId)]);

      const live = await pg.admin.query('select count(*)::int as n from identity.refresh_tokens where device_id = $1 and rotated_at is null and revoked_at is null', [deviceId]);
      expect(live.rows[0].n).toBe(0);
    }
  });
});
