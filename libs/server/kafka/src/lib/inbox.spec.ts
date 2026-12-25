import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { applyOnce } from '..';
import { createFixtureTables } from '../test-support';

describe('applyOnce', () => {
  let pg: TestPostgres;

  beforeAll(async () => {
    pg = await startPostgres();
    await createFixtureTables(pg.admin, 'fx');
    await pg.admin.query('create table fx.counter (n int not null)');
    await pg.admin.query('insert into fx.counter values (0)');
  });

  afterAll(async () => {
    await pg?.stop();
  });

  const bump = async (client: { query(sql: string): Promise<unknown> }) => {
    await client.query('update fx.counter set n = n + 1');
  };
  const counter = async () => (await pg.admin.query('select n from fx.counter')).rows[0].n as number;

  it('runs the effect once for a message id seen twice and reports the repeat', async () => {
    const id = randomUUID();

    const first = await applyOnce(pg.admin, 'fx', id, bump);
    const second = await applyOnce(pg.admin, 'fx', id, bump);

    expect([first, second]).toEqual([true, false]);
    expect(await counter()).toBe(1);
    const inbox = await pg.admin.query('select count(*)::int as n from fx.inbox where message_id = $1', [id]);
    expect(inbox.rows[0].n).toBe(1);
  });

  it('records nothing when the effect fails, so a redelivery can apply it', async () => {
    const id = randomUUID();
    const before = await counter();

    await expect(
      applyOnce(pg.admin, 'fx', id, async (client) => {
        await bump(client);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(await counter()).toBe(before);
    const inbox = await pg.admin.query('select count(*)::int as n from fx.inbox where message_id = $1', [id]);
    expect(inbox.rows[0].n).toBe(0);
    expect(await applyOnce(pg.admin, 'fx', id, bump)).toBe(true);
    expect(await counter()).toBe(before + 1);
  });

  it('applies concurrent deliveries of one message id once', async () => {
    const id = randomUUID();
    const before = await counter();

    const results = await Promise.all(Array.from({ length: 5 }, () => applyOnce(pg.admin, 'fx', id, bump)));

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await counter()).toBe(before + 1);
  });
});
