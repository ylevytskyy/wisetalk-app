import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, provisionServiceSchema, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { SCHEMA } from '../schema';
import {
  ACCOUNT_REREGISTERED_TOPIC,
  applyRevokedPushTokenPurge,
  DEVICE_REVOKED_TOPIC,
} from './device-revoked.consumer';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('svc-notifications DeviceRevoked / AccountReregistered consumer', () => {
  let pg: TestPostgres;
  let service: ServiceDb;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_notifications', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_notifications', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
  }, 60_000);

  afterAll(async () => {
    await service?.pool.end();
    await pg?.stop();
  });

  async function seedToken(deviceId: string, accountId: string): Promise<void> {
    await service.pool.query(
      `INSERT INTO notifications.push_tokens (device_id, account_id, platform, token_kind, token)
       VALUES ($1, $2, 'ios', 'apns_voip', 'tok-1'), ($1, $2, 'ios', 'apns_alert', 'tok-2')`,
      [deviceId, accountId],
    );
  }

  async function countTokens(deviceId: string): Promise<number> {
    const res = await service.pool.query<{ c: string }>('SELECT count(*) AS c FROM notifications.push_tokens WHERE device_id = $1', [deviceId]);
    return Number(res.rows[0].c);
  }

  it('deletes push tokens for a revoked device and is idempotent by messageId', async () => {
    const accountId = randomUUID();
    const revoked = randomUUID();
    const kept = randomUUID();
    await seedToken(revoked, accountId);
    await seedToken(kept, accountId);

    const messageId = randomUUID();
    const value = JSON.stringify({ accountId, deviceId: revoked, occurredAt: '2026-12-01T12:00:00.000Z' });

    expect(await applyRevokedPushTokenPurge(service.pool, DEVICE_REVOKED_TOPIC, { messageId, value })).toBe('applied');
    expect(await countTokens(revoked)).toBe(0);
    expect(await countTokens(kept)).toBe(2);

    expect(await applyRevokedPushTokenPurge(service.pool, DEVICE_REVOKED_TOPIC, { messageId, value })).toBe('duplicate');
  });

  it('deletes push tokens for all revoked devices in AccountReregistered and skips malformed payloads', async () => {
    const accountId = randomUUID();
    const d1 = randomUUID();
    const d2 = randomUUID();
    const kept = randomUUID();
    await seedToken(d1, accountId);
    await seedToken(d2, accountId);
    await seedToken(kept, accountId);

    expect(await applyRevokedPushTokenPurge(service.pool, DEVICE_REVOKED_TOPIC, { messageId: randomUUID(), value: '{}' })).toBe('malformed');
    const value = JSON.stringify({
      accountId,
      newDeviceId: kept,
      revokedDeviceIds: [d1, d2],
      occurredAt: '2026-12-01T12:00:00.000Z',
    });
    expect(await applyRevokedPushTokenPurge(service.pool, ACCOUNT_REREGISTERED_TOPIC, { messageId: randomUUID(), value })).toBe('applied');
    expect(await countTokens(d1)).toBe(0);
    expect(await countTokens(d2)).toBe(0);
    expect(await countTokens(kept)).toBe(2);
  });
});
