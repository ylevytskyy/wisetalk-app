import { Inject, Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common';
import { AccountReregistered, DeviceRevoked } from '@wisetalk/contracts-proto';
import { KafkaConsumerHost } from '@wisetalk/server-kafka';
import type { Valkey } from '@wisetalk/server-kernel';
import { REVOKED_DEVICE_TTL_SECONDS, revokedChannel, revokedDeviceKey } from '../devices/device-events';
import { REALTIME_CONFIG, REALTIME_VALKEY, type RealtimeConfig } from '../realtime.config';

export const DEVICE_REVOKED_TOPIC = 'wisetalk.identity.v1.DeviceRevoked';
export const ACCOUNT_REREGISTERED_TOPIC = 'wisetalk.identity.v1.AccountReregistered';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RevocationOutcome = 'applied' | 'malformed';

function parseDeviceRevoked(raw: string): DeviceRevoked | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  const { deviceId } = json as { deviceId?: unknown };
  if (typeof deviceId !== 'string' || !UUID.test(deviceId)) return undefined;
  return DeviceRevoked.fromJSON(json);
}

function parseAccountReregistered(raw: string): AccountReregistered | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  const { revokedDeviceIds } = json as { revokedDeviceIds?: unknown };
  if (
    revokedDeviceIds !== undefined &&
    (!Array.isArray(revokedDeviceIds) || !revokedDeviceIds.every((id) => typeof id === 'string' && UUID.test(id)))
  ) {
    return undefined;
  }
  return AccountReregistered.fromJSON(json);
}

/**
 * Records a short-lived Valkey revocation marker (`revoked:device:<deviceId>`, 16 min TTL)
 * and publishes a `revoked:<deviceId>` pub/sub notification so every `realtime` instance
 * immediately closes active sockets (`4401`) and blocks reconnects with unexpired JWTs (ADR 0008/0015).
 */
export async function applyRevocationEvent(
  valkey: Valkey,
  topic: typeof DEVICE_REVOKED_TOPIC | typeof ACCOUNT_REREGISTERED_TOPIC,
  rawValue: string,
): Promise<RevocationOutcome> {
  if (topic === DEVICE_REVOKED_TOPIC) {
    const event = parseDeviceRevoked(rawValue);
    if (event === undefined) return 'malformed';
    await Promise.all([
      valkey.set(revokedDeviceKey(event.deviceId), '1', 'EX', REVOKED_DEVICE_TTL_SECONDS),
      valkey.publish(revokedChannel(event.deviceId), JSON.stringify({ reason: 'DEVICE_REVOKED' })),
    ]);
    return 'applied';
  }

  const event = parseAccountReregistered(rawValue);
  if (event === undefined) return 'malformed';
  await Promise.all(
    event.revokedDeviceIds.flatMap((deviceId) => [
      valkey.set(revokedDeviceKey(deviceId), '1', 'EX', REVOKED_DEVICE_TTL_SECONDS),
      valkey.publish(revokedChannel(deviceId), JSON.stringify({ reason: 'ACCOUNT_REREGISTERED' })),
    ]),
  );
  return 'applied';
}

/**
 * Consumes `DeviceRevoked` and `AccountReregistered` from Kafka/Redpanda and fans out
 * immediate revocation disconnects across all `realtime` replicas via Valkey.
 */
@Injectable()
export class RevocationConsumer implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly log = new Logger('realtime-revocation');
  private readonly consumers: KafkaConsumerHost[];

  constructor(
    @Inject(REALTIME_CONFIG) config: RealtimeConfig,
    @Inject(REALTIME_VALKEY) valkey: Valkey,
  ) {
    if (config.kafka === undefined) {
      this.consumers = [];
      return;
    }
    const { brokers, groupId } = config.kafka;
    this.consumers = [
      new KafkaConsumerHost({
        brokers,
        groupId: `${groupId}-device-revoked`,
        topic: DEVICE_REVOKED_TOPIC,
        handler: async ({ messageId, value }) => {
          const outcome = await applyRevocationEvent(valkey, DEVICE_REVOKED_TOPIC, value);
          if (outcome === 'malformed') {
            this.log.error(`skipping ${DEVICE_REVOKED_TOPIC} ${messageId}: malformed body`);
          }
        },
      }),
      new KafkaConsumerHost({
        brokers,
        groupId: `${groupId}-account-reregistered`,
        topic: ACCOUNT_REREGISTERED_TOPIC,
        handler: async ({ messageId, value }) => {
          const outcome = await applyRevocationEvent(valkey, ACCOUNT_REREGISTERED_TOPIC, value);
          if (outcome === 'malformed') {
            this.log.error(`skipping ${ACCOUNT_REREGISTERED_TOPIC} ${messageId}: malformed body`);
          }
        },
      }),
    ];
  }

  async onApplicationBootstrap(): Promise<void> {
    await Promise.all(this.consumers.map((c) => c.start()));
  }

  async beforeApplicationShutdown(): Promise<void> {
    await Promise.allSettled(this.consumers.map((c) => c.stop()));
  }
}
