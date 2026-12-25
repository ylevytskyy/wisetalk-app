import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventually, startPostgres, startRedpanda, type TestPostgres, type TestRedpanda } from '@wisetalk/server-testing';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '..';
import { collectMessages, createFixtureTables, type Collected } from '../test-support';

describe('OutboxRelay.sweepOnce', () => {
  let pg: TestPostgres;
  let redpanda: TestRedpanda;
  let publisher: KafkaPublisher;

  beforeAll(async () => {
    [pg, redpanda] = await Promise.all([startPostgres(), startRedpanda()]);
    await createFixtureTables(pg.admin, 'fx');
    publisher = await createKafkaPublisher({ brokers: redpanda.brokers, clientId: 'relay-spec' });
  });

  afterAll(async () => {
    await publisher?.disconnect();
    await redpanda?.stop();
    await pg?.stop();
  });

  it('publishes a pending row to its topic with the message id and marks it published', async () => {
    const reader = await collectMessages(redpanda.brokers, 'fx.single');
    const inserted = await pg.admin.query(
      `insert into fx.outbox (topic, key, payload) values ('fx.single', 'agg-1', '{"hello":"world"}') returning message_id`,
    );
    const messageId: string = inserted.rows[0].message_id;
    const relay = new OutboxRelay({ pool: pg.admin, schema: 'fx', publisher });

    const result = await relay.sweepOnce();

    expect(result).toMatchObject({ published: 1 });
    let seen: Collected[] = [];
    await eventually(() => {
      seen = reader.messages;
      expect(seen).toHaveLength(1);
    });
    expect(seen[0]).toEqual({ topic: 'fx.single', key: 'agg-1', messageId, value: '{"hello":"world"}' });
    const row = await pg.admin.query('select published_at is not null as done from fx.outbox where message_id = $1', [messageId]);
    expect(row.rows).toEqual([{ done: true }]);
    await reader.stop();
  });
  it('leaves the row pending while the broker is unreachable and delivers it after the broker is back', async () => {
    const quick = await createKafkaPublisher({ brokers: redpanda.brokers, clientId: 'relay-spec-outage', sendTimeoutMs: 2000 });
    const reader = await collectMessages(redpanda.brokers, 'fx.outage');
    const inserted = await pg.admin.query(
      `insert into fx.outbox (topic, key, payload) values ('fx.outage', 'agg-2', '{"n":2}') returning message_id`,
    );
    const messageId: string = inserted.rows[0].message_id;
    const relay = new OutboxRelay({ pool: pg.admin, schema: 'fx', publisher: quick });
    const pending = async () =>
      (await pg.admin.query('select published_at is null as pending from fx.outbox where message_id = $1', [messageId])).rows[0].pending;

    await redpanda.pause();
    let during;
    try {
      during = await relay.sweepOnce();
    } finally {
      await redpanda.unpause();
    }

    expect(during).toEqual({ published: 0, failed: true });
    expect(await pending()).toBe(true);
    await eventually(async () => {
      const r = await relay.sweepOnce();
      expect(r).toEqual({ published: 1, failed: false });
    }, 30_000, 500);
    expect(await pending()).toBe(false);
    await eventually(() => expect(reader.messages.map((m) => m.messageId)).toEqual([messageId]));
    await reader.stop();
    await quick.disconnect();
  });
  // AC-8 (c)
  it('publishes every message id exactly once when two relays sweep 100 rows concurrently', async () => {
    const reader = await collectMessages(redpanda.brokers, 'fx.bulk');
    await pg.admin.query(
      `insert into fx.outbox (topic, key, payload)
       select 'fx.bulk', 'agg-' || g, jsonb_build_object('n', g) from generate_series(1, 100) g`,
    );
    const ids = (await pg.admin.query("select message_id from fx.outbox where topic = 'fx.bulk'")).rows.map((r) => r.message_id as string);
    const drain = async (relay: OutboxRelay): Promise<number> => {
      let total = 0;
      for (;;) {
        const { published } = await relay.sweepOnce();
        if (published === 0) return total;
        total += published;
      }
    };
    const a = new OutboxRelay({ pool: pg.admin, schema: 'fx', publisher, batchSize: 5 });
    const b = new OutboxRelay({ pool: pg.admin, schema: 'fx', publisher, batchSize: 5 });

    const [fromA, fromB] = await Promise.all([drain(a), drain(b)]);

    expect(fromA + fromB).toBe(100);
    expect(Math.min(fromA, fromB), 'both relays must have taken part').toBeGreaterThan(0);
    await eventually(() => expect(reader.messages).toHaveLength(100));
    await new Promise((r) => setTimeout(r, 1000)); // a duplicate would arrive late
    const perId = new Map<string, number>();
    for (const m of reader.messages) perId.set(m.messageId ?? '?', (perId.get(m.messageId ?? '?') ?? 0) + 1);
    expect(reader.messages).toHaveLength(100);
    expect([...perId.keys()].sort()).toEqual([...ids].sort());
    expect([...perId.values()].every((n) => n === 1)).toBe(true);
    await reader.stop();
  });
});
