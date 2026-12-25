import { status } from '@grpc/grpc-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { EchoHandler } from './echo.handler';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('EchoHandler.createEcho', () => {
  let pg: TestPostgres;
  let service: ServiceDb;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_echo', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_echo', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
  });

  afterAll(async () => {
    await service?.pool.end();
    await pg?.stop();
  });

  it('returns an id that a select in schema echo finds', async () => {
    const handler = new EchoHandler(service.db);

    const { id } = await handler.createEcho({ text: 'WT-M1-SENTINEL' });

    const rows = await pg.admin.query('select text from echo.echo where id = $1', [id]);
    expect(rows.rows).toEqual([{ text: 'WT-M1-SENTINEL' }]);
  });

  it('rejects text containing a NUL character as INVALID_ARGUMENT', async () => {
    const handler = new EchoHandler(service.db);

    await expect(handler.createEcho({ text: 'a\u0000b' })).rejects.toMatchObject({ code: status.INVALID_ARGUMENT });
  });
});
