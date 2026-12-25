import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, type ServiceDb } from '@wisetalk/server-kernel';
import { eventually } from './eventually';
import { startPostgres, type TestPostgres } from './postgres';

const ROLE_PASSWORD = 'test-only-password';

/** Postgres answers a pg_terminate_backend with the same FATAL 57P01 a server shutdown sends. */
async function dropIdleConnection(pool: pg.Pool): Promise<void> {
  const victim = await pool.connect();
  const keeper = await pool.connect();
  const { pid } = (await victim.query('select pg_backend_pid() as pid')).rows[0];
  victim.release();
  await keeper.query('select pg_terminate_backend($1)', [pid]);
  keeper.release();
}

describe('Postgres test harness and service pool teardown', () => {
  let pg: TestPostgres;
  let service: ServiceDb;
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => uncaught.push(err);

  beforeAll(async () => {
    process.on('uncaughtException', onUncaught);
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: 'probe', role: 'svc_probe', password: ROLE_PASSWORD });
  });
  beforeEach(() => {
    uncaught.length = 0;
  });
  afterAll(async () => {
    await pg?.stop();
    process.off('uncaughtException', onUncaught);
  });

  it('keeps the admin pool alive when the server drops one of its idle connections', async () => {
    await dropIdleConnection(pg.admin);

    await eventually(() => expect(pg.admin.idleCount).toBe(1));
    await new Promise((r) => setTimeout(r, 200));
    expect(uncaught).toEqual([]);
    expect((await pg.admin.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
  });

  it('keeps a service pool alive when the server drops one of its idle connections', async () => {
    service = createServiceDb(pg.urlFor('svc_probe', ROLE_PASSWORD));
    await dropIdleConnection(service.pool);

    await eventually(() => expect(service.pool.idleCount).toBe(1));
    await new Promise((r) => setTimeout(r, 200));
    expect(uncaught).toEqual([]);
    expect((await service.pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
  });

  it('resolves pool.end() only after every connection socket has closed, so the server can stop right after', async () => {
    const sockets: Array<{ destroyed: boolean }> = [];
    service.pool.on('connect', (client) => sockets.push((client as unknown as { connection: { stream: { destroyed: boolean } } }).connection.stream));
    await Promise.all([service.pool.query('select 1'), service.pool.query('select 2'), service.pool.query('select 3')]);
    expect(sockets.length).toBeGreaterThan(0);

    await service.pool.end();

    expect(sockets.filter((s) => !s.destroyed)).toHaveLength(0);
  });
});
