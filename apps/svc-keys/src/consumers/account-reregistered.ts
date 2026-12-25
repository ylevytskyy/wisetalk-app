import { Inject, Injectable, Logger } from '@nestjs/common';
import type pg from 'pg';
import { AccountReregistered, DeviceRevoked } from '@wisetalk/contracts-proto';
import { applyOnce, KafkaConsumerHost } from '@wisetalk/server-kafka';
import { APP_CONFIG, KeysDatabase, type AppConfig } from '../keys.database';
import { SCHEMA } from '../schema';

/** Event of svc-identity (ADR 0009): a number was registered again and every earlier Device of its Account was revoked. */
export const ACCOUNT_REREGISTERED_TOPIC = 'wisetalk.identity.v1.AccountReregistered';
/** Event of svc-identity (ADR 0015): a single Linked Device was revoked via RevokeDevice. */
export const DEVICE_REVOKED_TOPIC = 'wisetalk.identity.v1.DeviceRevoked';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ApplyOutcome = 'applied' | 'duplicate' | 'malformed';

/** The event body checked strictly (the proto3 JSON mapping, `AccountReregistered`), or undefined when it is not one. */
function parse(value: string): AccountReregistered | undefined {
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  const { revokedDeviceIds } = json as { revokedDeviceIds?: unknown };
  // proto3 JSON leaves an empty list out.
  if (revokedDeviceIds !== undefined && (!Array.isArray(revokedDeviceIds) || !revokedDeviceIds.every((id) => typeof id === 'string' && UUID.test(id)))) return undefined;
  return AccountReregistered.fromJSON(json);
}

function parseDeviceRevoked(value: string): DeviceRevoked | undefined {
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  const { deviceId } = json as { deviceId?: unknown };
  if (typeof deviceId !== 'string' || !UUID.test(deviceId)) return undefined;
  return DeviceRevoked.fromJSON(json);
}

/**
 * Deletes every KeyPackage (one-time, claimed tombstones, last-resort) of the Devices the event revoked, in one transaction with
 * the inbox row of `messageId`: a redelivery of the same event changes nothing (so packages the Device publishes later, or a
 * replay after the new Primary registered, are never wiped by a stale copy). The new Device is never in the list. svc-keys
 * knows Devices, not Accounts, so the Device ids in the event are the Account's packages.
 *
 * A body that is not an AccountReregistered can never succeed on retry; it is reported by the caller and skipped, never thrown,
 * so it can not stall the partition.
 */
export async function applyAccountReregistered(pool: pg.Pool, message: { messageId: string; value: string }): Promise<ApplyOutcome> {
  const event = parse(message.value);
  if (event === undefined) return 'malformed';
  const applied = await applyOnce(pool, SCHEMA, message.messageId, async (tx) => {
    if (event.revokedDeviceIds.length > 0) await tx.query('DELETE FROM keys.key_packages WHERE device_id = ANY($1::text[])', [event.revokedDeviceIds]);
  });
  return applied ? 'applied' : 'duplicate';
}

/** Deletes every KeyPackage of a single revoked Device in one transaction with the inbox row of `messageId`. */
export async function applyDeviceRevoked(pool: pg.Pool, message: { messageId: string; value: string }): Promise<ApplyOutcome> {
  const event = parseDeviceRevoked(message.value);
  if (event === undefined) return 'malformed';
  const applied = await applyOnce(pool, SCHEMA, message.messageId, async (tx) => {
    await tx.query('DELETE FROM keys.key_packages WHERE device_id = $1', [event.deviceId]);
  });
  return applied ? 'applied' : 'duplicate';
}

/** Consumes AccountReregistered and DeviceRevoked from Kafka and deletes the revoked Devices' KeyPackages. */
@Injectable()
export class AccountReregisteredConsumer {
  private readonly log = new Logger('account-reregistered');
  private readonly reregConsumer: KafkaConsumerHost;
  private readonly revokedConsumer: KafkaConsumerHost;

  constructor(@Inject(APP_CONFIG) config: AppConfig, @Inject(KeysDatabase) database: KeysDatabase) {
    if (config.kafka === undefined) throw new Error('AccountReregisteredConsumer needs the kafka config');
    this.reregConsumer = new KafkaConsumerHost({
      brokers: config.kafka.brokers,
      groupId: config.kafka.groupId,
      topic: ACCOUNT_REREGISTERED_TOPIC,
      handler: async ({ messageId, value }) => {
        const outcome = await applyAccountReregistered(database.pool, { messageId, value });
        // Name only, never the body: it carries Device ids.
        if (outcome === 'malformed') this.log.error(`skipping ${ACCOUNT_REREGISTERED_TOPIC} ${messageId}: body is not an AccountReregistered`);
      },
    });
    this.revokedConsumer = new KafkaConsumerHost({
      brokers: config.kafka.brokers,
      groupId: `${config.kafka.groupId}-device-revoked`,
      topic: DEVICE_REVOKED_TOPIC,
      handler: async ({ messageId, value }) => {
        const outcome = await applyDeviceRevoked(database.pool, { messageId, value });
        if (outcome === 'malformed') this.log.error(`skipping ${DEVICE_REVOKED_TOPIC} ${messageId}: body is not a DeviceRevoked`);
      },
    });
  }

  async start(): Promise<void> {
    await Promise.all([this.reregConsumer.start(), this.revokedConsumer.start()]);
  }

  async stop(): Promise<void> {
    await Promise.allSettled([this.reregConsumer.stop(), this.revokedConsumer.stop()]);
  }
}
