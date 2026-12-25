import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { SCHEMA } from '../schema';
import {
  ACCOUNT_REREGISTERED_TOPIC,
  applyRevokedMailboxPurge,
  DEVICE_REVOKED_TOPIC,
} from './device-revoked.consumer';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('svc-messaging DeviceRevoked / AccountReregistered consumer', () => {
  let pg: TestPostgres;
  let service: ServiceDb;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_messaging', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_messaging', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
  }, 60_000);

  afterAll(async () => {
    await service?.pool.end();
    await pg?.stop();
  });

  async function seedMailboxRow(deviceId: string): Promise<void> {
    const convId = randomUUID();
    const envId = randomUUID();
    await service.pool.query(
      `INSERT INTO messaging.conversations (conversation_id, kind, epoch) VALUES ($1, 'dm', 0) ON CONFLICT DO NOTHING`,
      [convId],
    );
    await service.pool.query(
      `INSERT INTO messaging.mailbox (device_id, envelope_id, conversation_id, sender_device_id, kind, payload, expires_at)
       VALUES ($1, $2, $3, $4, 'application', $5, now() + interval '7 days')`,
      [deviceId, envId, convId, randomUUID(), Buffer.from('ciphertext')],
    );
  }

  async function countMailbox(deviceId: string): Promise<number> {
    const res = await service.pool.query<{ c: string }>('SELECT count(*) AS c FROM messaging.mailbox WHERE device_id = $1', [deviceId]);
    return Number(res.rows[0].c);
  }

  it('purges undelivered mailbox rows for a revoked device and is idempotent by messageId', async () => {
    const revoked = randomUUID();
    const kept = randomUUID();
    await seedMailboxRow(revoked);
    await seedMailboxRow(revoked);
    await seedMailboxRow(kept);

    const messageId = randomUUID();
    const value = JSON.stringify({ accountId: randomUUID(), deviceId: revoked, occurredAt: '2026-12-01T12:00:00.000Z' });

    expect(await applyRevokedMailboxPurge(service.pool, DEVICE_REVOKED_TOPIC, { messageId, value })).toBe('applied');
    expect(await countMailbox(revoked)).toBe(0);
    expect(await countMailbox(kept)).toBe(1);

    // Duplicate delivery is a no-op.
    await seedMailboxRow(revoked);
    expect(await applyRevokedMailboxPurge(service.pool, DEVICE_REVOKED_TOPIC, { messageId, value })).toBe('duplicate');
    expect(await countMailbox(revoked)).toBe(1);
  });

  it('purges mailbox rows for all devices in AccountReregistered and skips malformed payloads', async () => {
    const d1 = randomUUID();
    const d2 = randomUUID();
    const kept = randomUUID();
    await seedMailboxRow(d1);
    await seedMailboxRow(d2);
    await seedMailboxRow(kept);

    expect(await applyRevokedMailboxPurge(service.pool, DEVICE_REVOKED_TOPIC, { messageId: randomUUID(), value: 'bad' })).toBe('malformed');
    const value = JSON.stringify({
      accountId: randomUUID(),
      newDeviceId: kept,
      revokedDeviceIds: [d1, d2],
      occurredAt: '2026-12-01T12:00:00.000Z',
    });
    expect(await applyRevokedMailboxPurge(service.pool, ACCOUNT_REREGISTERED_TOPIC, { messageId: randomUUID(), value })).toBe('applied');
    expect(await countMailbox(d1)).toBe(0);
    expect(await countMailbox(d2)).toBe(0);
    expect(await countMailbox(kept)).toBe(1);
  });
});
