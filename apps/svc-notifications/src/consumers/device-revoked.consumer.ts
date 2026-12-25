import { Inject, Injectable, Logger } from '@nestjs/common';
import type pg from 'pg';
import { AccountReregistered, DeviceRevoked } from '@wisetalk/contracts-proto';
import { applyOnce, KafkaConsumerHost } from '@wisetalk/server-kafka';
import { APP_CONFIG, NotificationsDatabase, type AppConfig } from '../notifications.database';
import { SCHEMA } from '../schema';

export const DEVICE_REVOKED_TOPIC = 'wisetalk.identity.v1.DeviceRevoked';
export const ACCOUNT_REREGISTERED_TOPIC = 'wisetalk.identity.v1.AccountReregistered';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ApplyOutcome = 'applied' | 'duplicate' | 'malformed';

function parseDeviceIds(topic: typeof DEVICE_REVOKED_TOPIC | typeof ACCOUNT_REREGISTERED_TOPIC, value: string): string[] | undefined {
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  if (topic === DEVICE_REVOKED_TOPIC) {
    const { deviceId } = json as { deviceId?: unknown };
    if (typeof deviceId !== 'string' || !UUID.test(deviceId)) return undefined;
    return [DeviceRevoked.fromJSON(json).deviceId];
  }
  const { revokedDeviceIds } = json as { revokedDeviceIds?: unknown };
  if (
    revokedDeviceIds !== undefined &&
    (!Array.isArray(revokedDeviceIds) || !revokedDeviceIds.every((id) => typeof id === 'string' && UUID.test(id)))
  ) {
    return undefined;
  }
  return AccountReregistered.fromJSON(json).revokedDeviceIds;
}

/**
 * Deletes registered push tokens of revoked Devices in one transaction with the inbox row of `messageId`.
 */
export async function applyRevokedPushTokenPurge(
  pool: pg.Pool,
  topic: typeof DEVICE_REVOKED_TOPIC | typeof ACCOUNT_REREGISTERED_TOPIC,
  message: { messageId: string; value: string },
): Promise<ApplyOutcome> {
  const deviceIds = parseDeviceIds(topic, message.value);
  if (deviceIds === undefined) return 'malformed';
  const applied = await applyOnce(pool, SCHEMA, message.messageId, async (tx) => {
    if (deviceIds.length > 0) {
      await tx.query('DELETE FROM notifications.push_tokens WHERE device_id = ANY($1::text[])', [deviceIds]);
    }
  });
  return applied ? 'applied' : 'duplicate';
}

/** Consumes DeviceRevoked and AccountReregistered to delete push tokens of revoked Devices. */
@Injectable()
export class DeviceRevokedConsumer {
  private readonly log = new Logger('notifications-device-revoked');
  private readonly consumers: KafkaConsumerHost[];

  constructor(@Inject(APP_CONFIG) config: AppConfig, @Inject(NotificationsDatabase) database: NotificationsDatabase) {
    if (config.kafka === undefined) throw new Error('DeviceRevokedConsumer needs the kafka config');
    this.consumers = [
      new KafkaConsumerHost({
        brokers: config.kafka.brokers,
        groupId: `${config.kafka.groupId}-device-revoked`,
        topic: DEVICE_REVOKED_TOPIC,
        handler: async ({ messageId, value }) => {
          const outcome = await applyRevokedPushTokenPurge(database.pool, DEVICE_REVOKED_TOPIC, { messageId, value });
          if (outcome === 'malformed') this.log.error(`skipping ${DEVICE_REVOKED_TOPIC} ${messageId}: malformed body`);
        },
      }),
      new KafkaConsumerHost({
        brokers: config.kafka.brokers,
        groupId: `${config.kafka.groupId}-account-reregistered`,
        topic: ACCOUNT_REREGISTERED_TOPIC,
        handler: async ({ messageId, value }) => {
          const outcome = await applyRevokedPushTokenPurge(database.pool, ACCOUNT_REREGISTERED_TOPIC, { messageId, value });
          if (outcome === 'malformed') this.log.error(`skipping ${ACCOUNT_REREGISTERED_TOPIC} ${messageId}: malformed body`);
        },
      }),
    ];
  }

  async start(): Promise<void> {
    await Promise.all(this.consumers.map((c) => c.start()));
  }

  async stop(): Promise<void> {
    await Promise.allSettled(this.consumers.map((c) => c.stop()));
  }
}
