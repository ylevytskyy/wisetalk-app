import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { SCHEMA } from '../schema';
import { ClaimRateLimiter } from './claim-limit';
import { KeysError, PackagesService } from './packages.service';
import type { PublishEnvelope } from './verify-envelope';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

interface TestDevice {
  deviceId: string;
  publicKey: Buffer;
  secretKey: KeyObject;
}
const newDevice = (): TestDevice => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return { deviceId: randomUUID(), publicKey: der.subarray(der.length - 32), secretKey: privateKey };
};
// Opaque stand-ins: the server never parses a package, so random bytes are as good as MLS here.
const pkg = () => randomBytes(64);

/** Signs per the fixture README, written out independently of verify-envelope.ts. */
function signed(d: TestDevice, packages: Buffer[], lastResort: Buffer = pkg()): PublishEnvelope {
  const h = createHash('sha256');
  for (const b of [...packages, lastResort]) h.update(Buffer.concat([Buffer.from([(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255]), b]));
  const signature = sign(null, Buffer.concat([Buffer.from(d.deviceId, 'utf8'), h.digest()]), d.secretKey);
  return { deviceId: d.deviceId, packages, lastResort, signature };
}

describe('PackagesService (real Postgres)', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let valkey: Valkey;
  let service: ServiceDb;
  let pool: Pool;
  let clock = Date.now();

  beforeAll(async () => {
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    valkey = createValkey(vk.url);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_keys', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_keys', ROLE_PASSWORD));
    pool = service.pool;
    await runMigrations(pool, { migrationsFolder, schema: SCHEMA });
  });
  afterAll(async () => {
    await pool?.end();
    valkey?.disconnect();
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  const make = () => new PackagesService({ pool, now: () => clock });
  const makeLimited = () => new PackagesService({ pool, now: () => clock, limiter: new ClaimRateLimiter(valkey, { now: () => clock }) });
  const code = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => (e instanceof KeysError ? e.code : e));

  describe('publish', () => {
    it('rejects an envelope whose signature is bad and stores nothing', async () => {
      const svc = make();
      const d = newDevice();
      const env = signed(d, [pkg(), pkg()]);
      env.signature = Buffer.from(env.signature);
      env.signature[0] = env.signature[0]! ^ 1;

      expect(await code(svc.publish(env, d.publicKey))).toBe('INVALID_SIGNATURE');
      expect(await svc.count(d.deviceId)).toEqual({ available: 0, hasLastResort: false });
    });

    it('rejects an envelope signed by another Device key', async () => {
      const svc = make();
      const d = newDevice();
      const other = newDevice();

      expect(await code(svc.publish(signed(other, [pkg()]), d.publicKey))).toBe('INVALID_SIGNATURE');
    });

    it('accepts a valid envelope and counts its one-time packages', async () => {
      const svc = make();
      const d = newDevice();

      expect(await svc.publish(signed(d, [pkg(), pkg(), pkg()]), d.publicKey)).toEqual({ available: 3 });
      expect(await svc.count(d.deviceId)).toEqual({ available: 3, hasLastResort: true });
    });
  });

  describe('claim', () => {
    const hex = (b: Buffer) => b.toString('hex');

    it('issues every one of 100 published packages exactly once to 100 concurrent claims', async () => {
      const svc = make();
      const d = newDevice();
      const packages = Array.from({ length: 100 }, pkg);
      await svc.publish(signed(d, packages), d.publicKey);

      const claims = await Promise.all(Array.from({ length: 100 }, () => svc.claim(d.deviceId)));

      expect(claims.every((c) => !c.lastResort)).toBe(true);
      expect(new Set(claims.map((c) => hex(c.package))).size).toBe(100);
      expect(new Set(claims.map((c) => hex(c.package)))).toEqual(new Set(packages.map(hex)));
      expect((await svc.count(d.deviceId)).available).toBe(0);
    });

    it('serves the last-resort package when the pool is empty and keeps it', async () => {
      const svc = make();
      const d = newDevice();
      const lastResort = pkg();
      const one = pkg();
      await svc.publish(signed(d, [one], lastResort), d.publicKey);

      const first = await svc.claim(d.deviceId);
      const second = await svc.claim(d.deviceId);
      const third = await svc.claim(d.deviceId);

      expect(first).toEqual({ package: one, lastResort: false });
      expect(second).toEqual({ package: lastResort, lastResort: true });
      expect(third).toEqual({ package: lastResort, lastResort: true });
      expect(await svc.count(d.deviceId)).toEqual({ available: 0, hasLastResort: true });
    });

    it('does not serve the last-resort package while one-time packages remain', async () => {
      const svc = make();
      const d = newDevice();
      const lastResort = pkg();
      await svc.publish(signed(d, [pkg(), pkg()], lastResort), d.publicKey);

      const claims = [await svc.claim(d.deviceId), await svc.claim(d.deviceId)];

      expect(claims.map((c) => c.lastResort)).toEqual([false, false]);
      expect(claims.some((c) => c.package.equals(lastResort))).toBe(false);
    });

    it('refuses a Device that never published', async () => {
      expect(await code(make().claim(randomUUID()))).toBe('NO_KEY_PACKAGE');
    });

    it('refuses packages older than 30 days and purges them', async () => {
      const svc = make();
      const d = newDevice();
      const published = clock;
      await svc.publish(signed(d, [pkg(), pkg()]), d.publicKey);

      clock = published + 30 * 24 * 60 * 60 * 1000 + 1;
      try {
        expect(await code(svc.claim(d.deviceId))).toBe('NO_KEY_PACKAGE');
        expect(await svc.count(d.deviceId)).toEqual({ available: 0, hasLastResort: false });
        const { rows } = await pool.query(`select count(*)::int as n from keys.key_packages where device_id = $1 and claimed_at is null`, [d.deviceId]);
        expect(rows[0].n).toBe(0);
      } finally {
        clock = published;
      }
    });

    it('serves a package that is 29 days old', async () => {
      const svc = make();
      const d = newDevice();
      const published = clock;
      const one = pkg();
      await svc.publish(signed(d, [one]), d.publicKey);

      clock = published + 29 * 24 * 60 * 60 * 1000;
      try {
        expect((await svc.claim(d.deviceId)).package).toEqual(one);
      } finally {
        clock = published;
      }
    });
  });

  describe('claim limit', () => {
    it('refuses the 21st claim against one target within an hour with RATE_LIMITED and spends no package on it', async () => {
      const svc = makeLimited();
      const d = newDevice();
      await svc.publish(signed(d, Array.from({ length: 30 }, pkg)), d.publicKey);

      for (let i = 0; i < 20; i += 1) await svc.claim(d.deviceId);

      expect(await code(svc.claim(d.deviceId))).toBe('RATE_LIMITED');
      expect((await svc.count(d.deviceId)).available).toBe(10);
    });

    it('limits each target on its own', async () => {
      const svc = makeLimited();
      const a = newDevice();
      const b = newDevice();
      await svc.publish(signed(a, Array.from({ length: 25 }, pkg)), a.publicKey);
      await svc.publish(signed(b, [pkg()]), b.publicKey);
      for (let i = 0; i < 20; i += 1) await svc.claim(a.deviceId);

      expect((await svc.claim(b.deviceId)).lastResort).toBe(false);
    });

    it('admits claims again once the hour has passed', async () => {
      const svc = makeLimited();
      const d = newDevice();
      const start = clock;
      await svc.publish(signed(d, Array.from({ length: 30 }, pkg)), d.publicKey);
      for (let i = 0; i < 20; i += 1) await svc.claim(d.deviceId);

      clock = start + 60 * 60 * 1000 + 1;
      try {
        expect((await svc.claim(d.deviceId)).lastResort).toBe(false);
      } finally {
        clock = start;
      }
    });
  });

  describe('pool', () => {
    it('refuses a publish that would take the pool past 100 one-time packages', async () => {
      const svc = make();
      const d = newDevice();
      await svc.publish(signed(d, Array.from({ length: 100 }, pkg)), d.publicKey);

      expect(await code(svc.publish(signed(d, [pkg()]), d.publicKey))).toBe('POOL_FULL');
      expect((await svc.count(d.deviceId)).available).toBe(100);
    });

    it('does not bring a claimed package back when its envelope is replayed', async () => {
      const svc = make();
      const d = newDevice();
      const env = signed(d, [pkg()]);
      await svc.publish(env, d.publicKey);
      await svc.claim(d.deviceId);

      await svc.publish(env, d.publicKey);

      expect((await svc.count(d.deviceId)).available).toBe(0);
    });

    it('replaces the last-resort package on a later publish', async () => {
      const svc = make();
      const d = newDevice();
      const newer = pkg();
      await svc.publish(signed(d, [], pkg()), d.publicKey);
      await svc.publish(signed(d, [], newer), d.publicKey);

      expect((await svc.claim(d.deviceId)).package).toEqual(newer);
    });

    it('rejects an envelope with an empty package or no Device id', async () => {
      const svc = make();
      const d = newDevice();

      expect(await code(svc.publish(signed(d, [Buffer.alloc(0)]), d.publicKey))).toBe('INVALID_ENVELOPE');
      expect(await code(svc.publish({ ...signed(d, [pkg()]), deviceId: '' }, d.publicKey))).toBe('INVALID_ENVELOPE');
    });
  });
});
