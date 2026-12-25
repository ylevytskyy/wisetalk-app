import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { SCHEMA } from '../schema';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const KEY = (n: number) => Buffer.alloc(32, n);

// The cap lives in the schema, so these go around the service code on purpose: raw SQL as the service role.
describe('identity.devices constraints (real Postgres)', () => {
  let pg: TestPostgres;
  let service: ServiceDb;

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

  let seq = 0;
  async function account(): Promise<string> {
    seq += 1;
    return (await service.pool.query('insert into identity.accounts (phone_hash) values ($1) returning id', [`hash-${seq}`])).rows[0].id;
  }
  const device = (accountId: string, slot: number, key = KEY(slot + 1)) =>
    service.pool.query('insert into identity.devices (account_id, slot, name, identity_public_key) values ($1, $2, $3, $4)', [accountId, slot, `device ${slot}`, key]);

  it('rejects a 6th Device for an Account that already has 5', async () => {
    const id = await account();
    for (let slot = 0; slot < 5; slot++) await device(id, slot);

    await expect(device(id, 5)).rejects.toThrow(/violates check constraint/);
    expect((await service.pool.query('select count(*)::int as n from identity.devices where account_id = $1', [id])).rows[0].n).toBe(5);
  });

  it('rejects a second Device in a slot already taken, so there is exactly one Primary (slot 0)', async () => {
    const id = await account();
    await device(id, 0);

    await expect(device(id, 0, KEY(99))).rejects.toThrow(/unique/);
  });

  it('frees a slot when its Device is revoked, so a new Primary can take slot 0, and still holds at most 5 live Devices', async () => {
    const id = await account();
    for (let slot = 0; slot < 5; slot++) await device(id, slot);
    await service.pool.query('update identity.devices set revoked_at = now() where account_id = $1', [id]);

    for (let slot = 0; slot < 5; slot++) await device(id, slot, KEY(slot + 50));

    await expect(device(id, 0, KEY(98))).rejects.toThrow(/unique/);
    await expect(device(id, 5, KEY(97))).rejects.toThrow(/violates check constraint/);
    expect((await service.pool.query('select count(*)::int as n from identity.devices where account_id = $1 and revoked_at is null', [id])).rows[0].n).toBe(5);
  });

  it('rejects an identity public key that is not 32 bytes', async () => {
    const id = await account();

    await expect(device(id, 0, Buffer.alloc(31))).rejects.toThrow(/violates check constraint/);
  });

  it('rejects a second Account for the same phone hash', async () => {
    await service.pool.query('insert into identity.accounts (phone_hash) values ($1)', ['same-hash']);

    await expect(service.pool.query('insert into identity.accounts (phone_hash) values ($1)', ['same-hash'])).rejects.toThrow(/unique/);
  });

  it('allows 5 Devices for each of two Accounts', async () => {
    const a = await account();
    const b = await account();
    for (let slot = 0; slot < 5; slot++) {
      await device(a, slot);
      await device(b, slot);
    }

    expect((await service.pool.query('select count(*)::int as n from identity.devices where account_id in ($1, $2)', [a, b])).rows[0].n).toBe(10);
  });
});
