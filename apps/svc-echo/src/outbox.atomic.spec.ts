import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { EchoHandler } from './echo.handler';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

// AC-8 (a): the business row and its outbox row commit or roll back together.
describe('EchoHandler.createEcho and the outbox', () => {
  let pg: TestPostgres;
  let service: ServiceDb;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_echo', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_echo', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
  });

  beforeEach(async () => {
    await pg.admin.query('drop trigger if exists fail_outbox on echo.outbox');
    await pg.admin.query('truncate echo.echo, echo.outbox');
  });

  afterAll(async () => {
    await service?.pool.end();
    await pg?.stop();
  });

  const counts = async () => {
    const r = await pg.admin.query('select (select count(*)::int from echo.echo) as echoes, (select count(*)::int from echo.outbox) as outbox');
    return r.rows[0] as { echoes: number; outbox: number };
  };

  it('writes the echo row and one echo.created.v1 outbox row about it', async () => {
    const { id } = await new EchoHandler(service.db).createEcho({ text: 'WT-M1-SENTINEL' });

    const rows = await pg.admin.query('select topic, key, payload, published_at, message_id from echo.outbox');
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({ topic: 'echo.created.v1', key: id, payload: { echoId: id }, published_at: null });
    expect(rows.rows[0].message_id).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('leaves neither row when the outbox insert fails after the echo insert', async () => {
    await pg.admin.query(`create or replace function echo.fail_now() returns trigger language plpgsql as $$ begin raise exception 'forced failure'; end $$`);
    await pg.admin.query('create trigger fail_outbox before insert on echo.outbox for each row execute function echo.fail_now()');

    await expect(new EchoHandler(service.db).createEcho({ text: 'WT-M1-SENTINEL' })).rejects.toThrow();

    expect(await counts()).toEqual({ echoes: 0, outbox: 0 });
  });

  it('leaves neither row when the commit itself fails', async () => {
    await pg.admin.query(`create or replace function echo.fail_now() returns trigger language plpgsql as $$ begin raise exception 'forced failure'; end $$`);
    await pg.admin.query('create constraint trigger fail_outbox after insert on echo.outbox deferrable initially deferred for each row execute function echo.fail_now()');

    await expect(new EchoHandler(service.db).createEcho({ text: 'WT-M1-SENTINEL' })).rejects.toThrow();

    expect(await counts()).toEqual({ echoes: 0, outbox: 0 });
  });
});
