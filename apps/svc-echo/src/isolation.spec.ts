import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

// AC-7: database-per-service isolation, connecting as the real service role.
describe('svc_echo role isolation', () => {
  let pgc: TestPostgres;
  let asService: pg.Pool;

  beforeAll(async () => {
    pgc = await startPostgres();
    await provisionServiceSchema(pgc.admin, { schema: SCHEMA, role: 'svc_echo', password: ROLE_PASSWORD });
    // A second service's schema, owned by someone else and holding data.
    await pgc.admin.query('create schema other_fixture');
    await pgc.admin.query('create table other_fixture.secret (v text)');
    await pgc.admin.query("insert into other_fixture.secret values ('not-for-svc-echo')");
    asService = createServiceDb(pgc.urlFor('svc_echo', ROLE_PASSWORD)).pool;
    await runMigrations(asService, { migrationsFolder, schema: SCHEMA });
  });

  afterAll(async () => {
    await asService?.end();
    await pgc?.stop();
  });

  it('can read and write its own schema', async () => {
    await asService.query("insert into echo.echo (text) values ('mine')");
    const rows = await asService.query("select text from echo.echo where text = 'mine'");
    expect(rows.rows).toEqual([{ text: 'mine' }]);
  });

  it('is denied a select on another schema', async () => {
    await expect(asService.query('select * from other_fixture.secret')).rejects.toMatchObject({
      code: '42501',
      message: 'permission denied for schema other_fixture',
    });
  });

  it.each(['other_fixture', 'public'])('is denied creating a table in schema %s', async (schema) => {
    await expect(asService.query(`create table ${schema}.sneaky (v text)`)).rejects.toMatchObject({
      code: '42501',
      message: `permission denied for schema ${schema}`,
    });
  });

  it('is not a superuser and cannot create schemas in the database', async () => {
    const me = await asService.query('select rolsuper from pg_roles where rolname = current_user');
    expect(me.rows).toEqual([{ rolsuper: false }]);
    await expect(asService.query('create schema sneaky')).rejects.toMatchObject({ code: '42501' });
  });
});
