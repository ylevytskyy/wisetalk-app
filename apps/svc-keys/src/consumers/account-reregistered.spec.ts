import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKafkaPublisher, type KafkaPublisher } from '@wisetalk/server-kafka';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { eventually, startPostgres, startRedpanda, startValkey, type TestPostgres, type TestRedpanda, type TestValkey } from '@wisetalk/server-testing';
import { AppModule } from '../app.module';
import { SCHEMA } from '../schema';
import { ACCOUNT_REREGISTERED_TOPIC, applyAccountReregistered, applyDeviceRevoked, DEVICE_REVOKED_TOPIC } from './account-reregistered';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

/** The event exactly as svc-identity's outbox row serializes it (see apps/svc-identity/src/accounts/reregister.spec.ts). */
const event = (over: { accountId?: string; newDeviceId?: string; revokedDeviceIds?: string[] } = {}) =>
  JSON.stringify({
    accountId: over.accountId ?? randomUUID(),
    newDeviceId: over.newDeviceId ?? randomUUID(),
    revokedDeviceIds: over.revokedDeviceIds ?? [],
    occurredAt: '2026-10-06T12:00:00.000Z',
  });

describe('AccountReregistered consumer', () => {
  let pg: TestPostgres;
  let service: ServiceDb;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_keys', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_keys', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
  });
  afterAll(async () => {
    await service?.pool.end();
    await pg?.stop();
  });

  let seq = 0;
  /** Packages of one Device, inserted as the publish path stores them: one-time (one of them claimed, a tombstone) and a last-resort. */
  async function seedDevice(): Promise<string> {
    const deviceId = randomUUID();
    const rows: [string, string, boolean][] = [
      ['one_time', 'a', false],
      ['one_time', 'b', true],
      ['last_resort', 'c', false],
    ];
    for (const [kind, tag, claimed] of rows) {
      seq += 1;
      await pg.admin.query(
        `insert into keys.key_packages (device_id, kind, digest, package, expires_at, claimed_at) values ($1, $2, $3, $4, now() + interval '30 days', ${claimed ? 'now()' : 'null'})`,
        [deviceId, kind, `digest-${seq}-${tag}`, Buffer.from(`pkg-${seq}-${tag}`)],
      );
    }
    return deviceId;
  }
  const countOf = async (deviceId: string) => (await pg.admin.query('select count(*)::int as n from keys.key_packages where device_id = $1', [deviceId])).rows[0].n as number;

  it('deletes every package of every revoked Device (one-time, claimed tombstones, last-resort) and nothing else', async () => {
    const [primary, linked, other, fresh] = [await seedDevice(), await seedDevice(), await seedDevice(), await seedDevice()];

    const outcome = await applyAccountReregistered(service.pool, { messageId: randomUUID(), value: event({ revokedDeviceIds: [primary, linked], newDeviceId: fresh }) });

    expect(outcome).toBe('applied');
    expect([await countOf(primary), await countOf(linked)]).toEqual([0, 0]);
    expect([await countOf(other), await countOf(fresh)]).toEqual([3, 3]);
  });

  it('applies a redelivered event once: the second delivery of the same message id changes nothing, even for packages published since', async () => {
    const device = await seedDevice();
    const message = { messageId: randomUUID(), value: event({ revokedDeviceIds: [device] }) };
    expect(await applyAccountReregistered(service.pool, message)).toBe('applied');
    // Published again after the first delivery (as a stale client might): a replay of the same event must not wipe it.
    await pg.admin.query(
      `insert into keys.key_packages (device_id, kind, digest, package, expires_at) values ($1, 'one_time', 'late', $2, now() + interval '30 days')`,
      [device, Buffer.from('late')],
    );

    expect(await applyAccountReregistered(service.pool, message)).toBe('duplicate');

    expect(await countOf(device)).toBe(1);
    expect((await pg.admin.query('select count(*)::int as n from keys.inbox where message_id = $1', [message.messageId])).rows[0].n).toBe(1);
  });

  it('treats an event that revokes no Device as applied and deletes nothing', async () => {
    const device = await seedDevice();

    expect(await applyAccountReregistered(service.pool, { messageId: randomUUID(), value: event({ revokedDeviceIds: [] }) })).toBe('applied');

    expect(await countOf(device)).toBe(3);
  });

  it.each([
    { why: 'not JSON', value: 'not json{' },
    { why: 'JSON that is not an object', value: '[1,2]' },
    { why: 'revoked ids that are not strings', value: JSON.stringify({ accountId: 'a', newDeviceId: 'b', revokedDeviceIds: [1, 2] }) },
    { why: 'revoked ids that are not a list', value: JSON.stringify({ accountId: 'a', newDeviceId: 'b', revokedDeviceIds: 'x' }) },
  ])('skips an event with $why instead of failing, since a redelivery could never fix it', async ({ value }) => {
    const device = await seedDevice();

    expect(await applyAccountReregistered(service.pool, { messageId: randomUUID(), value })).toBe('malformed');

    expect(await countOf(device)).toBe(3);
  });

  describe('over Kafka (real Redpanda, real app)', () => {
    let redpanda: TestRedpanda;
    let vk: TestValkey;
    let app: INestApplicationContext;
    let publisher: KafkaPublisher;

    beforeAll(async () => {
      [redpanda, vk] = await Promise.all([startRedpanda(), startValkey()]);
      app = await NestFactory.createApplicationContext(
        AppModule.register({
          databaseUrl: pg.urlFor('svc_keys', ROLE_PASSWORD),
          grpcAddress: '127.0.0.1:0',
          migrationsFolder,
          valkeyUrl: vk.url,
          kafka: { brokers: redpanda.brokers, groupId: 'svc-keys-e2e', relayIntervalMs: 0 },
        }),
        { logger: false },
      );
      publisher = await createKafkaPublisher({ brokers: redpanda.brokers, clientId: 'test-identity' });
    });
    afterAll(async () => {
      await publisher?.disconnect();
      await app?.close();
      await Promise.all([redpanda?.stop(), vk?.stop()]);
    });

    it('deletes the packages of the revoked Devices when the event arrives, and a duplicate of it changes nothing', async () => {
      const [revoked, kept] = [await seedDevice(), await seedDevice()];
      const messageId = randomUUID();
      const accountId = randomUUID();
      const message = { topic: ACCOUNT_REREGISTERED_TOPIC, key: accountId, value: event({ accountId, revokedDeviceIds: [revoked] }), messageId };

      await publisher.publish(message);

      await eventually(async () => expect(await countOf(revoked)).toBe(0), 30_000, 250);
      await pg.admin.query(
        `insert into keys.key_packages (device_id, kind, digest, package, expires_at) values ($1, 'one_time', 'after-event', $2, now() + interval '30 days')`,
        [revoked, Buffer.from('x')],
      );
      await publisher.publish(message);
      await new Promise((r) => setTimeout(r, 3000)); // settle: the duplicate is delivered here
      expect(await countOf(revoked)).toBe(1);
      expect(await countOf(kept)).toBe(3);
    });

    it('deletes the packages of a single revoked Device on DeviceRevoked (and is idempotent)', async () => {
      const [revoked, kept] = [await seedDevice(), await seedDevice()];
      const messageId = randomUUID();
      const accountId = randomUUID();
      const value = JSON.stringify({ accountId, deviceId: revoked, occurredAt: '2026-12-01T12:00:00.000Z' });

      expect(await applyDeviceRevoked(service.pool, { messageId: randomUUID(), value: 'not-json' })).toBe('malformed');
      await publisher.publish({ topic: DEVICE_REVOKED_TOPIC, key: accountId, value, messageId });

      await eventually(async () => expect(await countOf(revoked)).toBe(0), 30_000, 250);
      expect(await countOf(kept)).toBe(3);
      expect(await applyDeviceRevoked(service.pool, { messageId, value })).toBe('duplicate');
    });
  });
});
