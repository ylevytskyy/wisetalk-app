import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { SCHEMA } from '../schema';
import type { Argon2Params } from './argon';
import { LockError, LockService } from './lock.service';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
const CHEAP: Argon2Params = { memoryKiB: 64, passes: 1, parallelism: 1 };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PIN = '730419';
const WRONG = '111111';

describe('LockService (real Postgres)', () => {
  let pg: TestPostgres;
  let service: ServiceDb;
  let clock = Date.now();

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_identity', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_identity', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
  });
  afterAll(async () => {
    await service?.pool.end();
    await pg?.stop();
  });

  /** A fresh Account with one Device and one refresh token (its first Session), as registration leaves it. */
  async function seedAccount(): Promise<string> {
    const acc = await pg.admin.query('insert into identity.accounts (phone_hash) values ($1) returning id', [randomBytes(16).toString('hex')]);
    const accountId = acc.rows[0].id as string;
    const dev = await pg.admin.query('insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 0, $2, $3) returning id', [accountId, 'Pixel', randomBytes(32)]);
    await pg.admin.query("insert into identity.refresh_tokens (device_id, token_hash, expires_at) values ($1, $2, now() + interval '30 days')", [dev.rows[0].id, randomBytes(16).toString('hex')]);
    return accountId;
  }
  /** The live Device `seedAccount` made. */
  const deviceOf = async (accountId: string): Promise<string> => (await pg.admin.query('select id from identity.devices where account_id = $1 and revoked_at is null', [accountId])).rows[0].id as string;
  /** Pretends every Session event of the Account (and the Account itself) happened `ms` ago. */
  async function ageAccount(accountId: string, ms: number): Promise<void> {
    const ago = `now() - (${ms / 1000} * interval '1 second')`;
    await pg.admin.query(`update identity.refresh_tokens set created_at = ${ago} where device_id in (select id from identity.devices where account_id = $1)`, [accountId]);
    await pg.admin.query(`update identity.accounts set created_at = ${ago} where id = $1`, [accountId]);
  }
  /** The Account's Device refreshes its token at the (fake) current time: a Session event, so the Account counts as active. */
  const touch = (accountId: string) =>
    pg.admin.query(
      "insert into identity.refresh_tokens (device_id, token_hash, expires_at, created_at) select id, $2, now() + interval '30 days', to_timestamp($3::double precision / 1000) from identity.devices where account_id = $1 and slot = 0",
      [accountId, randomBytes(16).toString('hex'), clock],
    );
  function setup() {
    clock = Date.now();
    const locks = new LockService({ db: service.db, hmacKey: HMAC_KEY, argon: CHEAP, now: () => clock });
    const attempt = (accountId: string, pin?: string) => service.db.transaction((tx) => locks.gate(tx, accountId, pin));
    return { locks, attempt };
  }
  const row = async (accountId: string) => (await pg.admin.query('select * from identity.registration_locks where account_id = $1', [accountId])).rows[0];
  const lockedFor = async (accountId: string) => (new Date((await row(accountId)).locked_until).getTime() - clock) / HOUR;

  it('stores only an Argon2id hash of the PIN, with its own salt per Account', async () => {
    const { locks } = setup();
    const a = await seedAccount();
    const b = await seedAccount();

    await locks.setPin(a, await deviceOf(a), PIN);
    await locks.setPin(b, await deviceOf(b), PIN);

    const [ra, rb] = [await row(a), await row(b)];
    const phc = /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;
    expect(ra.pin_hash).toMatch(phc);
    expect(rb.pin_hash).toMatch(phc);
    expect(ra.pin_hash.split('$')[4]).not.toBe(rb.pin_hash.split('$')[4]);
    // No other column of any table holds the PIN: everything but the hash string itself is searched.
    const { pin_hash: _a, ...restA } = ra;
    const others = await Promise.all(['accounts', 'devices', 'refresh_tokens', 'codes', 'outbox'].map(async (t) => (await pg.admin.query(`select * from identity.${t}`)).rows));
    expect(JSON.stringify([restA, others])).not.toContain(PIN);
  });

  it('lets registration through when the Account has no lock', async () => {
    const { attempt } = setup();
    const id = await seedAccount();

    expect(await attempt(id, undefined)).toEqual({ kind: 'open' });
  });

  it('refuses a registration that has no PIN when a lock exists, without counting it as a wrong try', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);

    expect(await attempt(id, undefined)).toEqual({ kind: 'refused', code: 'PIN_REQUIRED' });
    expect((await row(id)).failed_attempts).toBe(0);
  });

  it('passes the right PIN', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);

    expect(await attempt(id, PIN)).toEqual({ kind: 'passed' });
  });

  it('answers INVALID_PIN to the first 4 wrong PINs and locks registration for 24 h at the 5th', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);

    for (let i = 0; i < 4; i += 1) expect(await attempt(id, WRONG)).toEqual({ kind: 'refused', code: 'INVALID_PIN' });
    expect(await attempt(id, WRONG)).toEqual({ kind: 'refused', code: 'REGISTRATION_LOCKED' });

    expect(await lockedFor(id)).toBe(24);
  });

  it('refuses even the right PIN for the whole 24 h, then takes it', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);
    for (let i = 0; i < 5; i += 1) await attempt(id, WRONG);

    clock += 24 * HOUR - 1000;
    expect(await attempt(id, PIN)).toEqual({ kind: 'refused', code: 'REGISTRATION_LOCKED' });
    clock += 1000;
    expect(await attempt(id, PIN)).toEqual({ kind: 'passed' });
  });

  it('does not count tries made while locked', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);
    for (let i = 0; i < 5; i += 1) await attempt(id, WRONG);

    for (let i = 0; i < 10; i += 1) await attempt(id, WRONG);

    expect(await lockedFor(id)).toBe(24);
    expect((await row(id)).lock_level).toBe(1);
  });

  it('locks for 24 h, then 48 h, 96 h and at most 7 days (168 h) from then on', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);
    const seen: number[] = [];

    for (let lock = 0; lock < 5; lock += 1) {
      for (let i = 0; i < 5; i += 1) await attempt(id, WRONG);
      seen.push(await lockedFor(id));
      clock += (await lockedFor(id)) * HOUR; // wait the lock out
      await touch(id); // the Device refreshes meanwhile, so the Account stays active
    }

    expect(seen).toEqual([24, 48, 96, 168, 168]);
  });

  it('forgets earlier wrong tries after a correct PIN', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);
    for (let i = 0; i < 4; i += 1) await attempt(id, WRONG);
    expect(await attempt(id, PIN)).toEqual({ kind: 'passed' });

    for (let i = 0; i < 4; i += 1) expect(await attempt(id, WRONG)).toEqual({ kind: 'refused', code: 'INVALID_PIN' });
  });

  it('counts at most 5 wrong tries when they arrive at once', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);

    const results = await Promise.all(Array.from({ length: 12 }, () => attempt(id, WRONG)));

    expect(results.filter((r) => r.kind === 'refused' && r.code === 'INVALID_PIN')).toHaveLength(4);
    expect(results.filter((r) => r.kind === 'refused' && r.code === 'REGISTRATION_LOCKED')).toHaveLength(8);
    expect((await row(id)).lock_level).toBe(1);
  });

  it('lets the lock lapse once the Account has been inactive for 7 days, and not before', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);

    clock += 7 * DAY - HOUR;
    expect(await attempt(id, undefined)).toEqual({ kind: 'refused', code: 'PIN_REQUIRED' });
    clock += 2 * HOUR;
    expect(await attempt(id, undefined)).toEqual({ kind: 'open' });
  });

  it('lets a lock lapse even in the middle of a lockout', async () => {
    const { locks, attempt } = setup();
    const id = await seedAccount();
    await locks.setPin(id, await deviceOf(id), PIN);
    for (let i = 0; i < 5; i += 1) await attempt(id, WRONG);
    for (let lock = 0; lock < 2; lock += 1) {
      clock += (await lockedFor(id)) * HOUR;
      await touch(id);
      for (let i = 0; i < 5; i += 1) await attempt(id, WRONG);
    }
    expect(await lockedFor(id)).toBe(96);
    expect(await attempt(id, PIN)).toEqual({ kind: 'refused', code: 'REGISTRATION_LOCKED' });

    clock += 8 * DAY;

    expect(await attempt(id, undefined)).toEqual({ kind: 'open' });
  });

  it('counts a Session event on any Device of the Account as activity, and wrong PINs as none', async () => {
    const { locks, attempt } = setup();
    const quiet = await seedAccount();
    const active = await seedAccount();
    await locks.setPin(quiet, await deviceOf(quiet), PIN);
    await locks.setPin(active, await deviceOf(active), PIN);
    await ageAccount(quiet, 8 * DAY);
    await ageAccount(active, 8 * DAY);
    // The Account also holds a second Device whose refresh token was rotated yesterday.
    const second = await pg.admin.query('insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, 1, $2, $3) returning id', [active, 'Tablet', randomBytes(32)]);
    await pg.admin.query("insert into identity.refresh_tokens (device_id, token_hash, expires_at, created_at) values ($1, $2, now() + interval '30 days', now() - interval '1 day')", [second.rows[0].id, randomBytes(16).toString('hex')]);

    expect(await attempt(quiet, WRONG)).toEqual({ kind: 'open' });
    expect(await attempt(active, undefined)).toEqual({ kind: 'refused', code: 'PIN_REQUIRED' });
  });

  describe('setPin', () => {
    it('refuses a revoked Device, leaving the Account without a PIN (a re-registered number\'s old token can not set one)', async () => {
      const { locks } = setup();
      const id = await seedAccount();
      const device = await deviceOf(id);
      await pg.admin.query('update identity.devices set revoked_at = now() where id = $1', [device]);

      await expect(locks.setPin(id, device, PIN)).rejects.toMatchObject({ code: 'DEVICE_NOT_FOUND' });

      expect(await row(id)).toBeUndefined();
    });

    it('refuses a Device that belongs to another Account', async () => {
      const { locks } = setup();
      const id = await seedAccount();
      const other = await deviceOf(await seedAccount());

      await expect(locks.setPin(id, other, PIN)).rejects.toMatchObject({ code: 'DEVICE_NOT_FOUND' });

      expect(await row(id)).toBeUndefined();
    });

    it('refuses an id that is not a Device', async () => {
      const { locks } = setup();
      const id = await seedAccount();

      await expect(locks.setPin(id, 'not-a-uuid', PIN)).rejects.toMatchObject({ code: 'DEVICE_NOT_FOUND' });
    });

    it('refuses a PIN that is not exactly 6 digits', async () => {
      const { locks } = setup();
      const id = await seedAccount();

      for (const bad of ['12345', '1234567', 'abcdef', '12 456', '١٢٣٤٥٦', '']) {
        await expect(locks.setPin(id, await deviceOf(id), bad)).rejects.toMatchObject({ code: 'INVALID_PIN_FORMAT' });
      }
      expect(await row(id)).toBeUndefined();
    });

    it('needs the current PIN to replace a PIN, and counts a wrong one like any wrong try', async () => {
      const { locks, attempt } = setup();
      const id = await seedAccount();
      await locks.setPin(id, await deviceOf(id), PIN);

      await expect(locks.setPin(id, await deviceOf(id), '246810')).rejects.toMatchObject({ code: 'PIN_REQUIRED' });
      await expect(locks.setPin(id, await deviceOf(id), '246810', WRONG)).rejects.toMatchObject({ code: 'INVALID_PIN' });
      expect((await row(id)).failed_attempts).toBe(1);
      await locks.setPin(id, await deviceOf(id), '246810', PIN);

      expect(await attempt(id, '246810')).toEqual({ kind: 'passed' });
      expect(await attempt(id, PIN)).toEqual({ kind: 'refused', code: 'INVALID_PIN' });
    });

    it('does not replace a PIN while registration is locked, even with the right current PIN', async () => {
      const { locks, attempt } = setup();
      const id = await seedAccount();
      await locks.setPin(id, await deviceOf(id), PIN);
      for (let i = 0; i < 5; i += 1) await attempt(id, WRONG);

      await expect(locks.setPin(id, await deviceOf(id), '246810', PIN)).rejects.toBeInstanceOf(LockError);
      await expect(locks.setPin(id, await deviceOf(id), '246810', PIN)).rejects.toMatchObject({ code: 'REGISTRATION_LOCKED' });
    });
  });
});
