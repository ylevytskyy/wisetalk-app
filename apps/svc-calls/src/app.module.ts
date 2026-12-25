import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, CallsDatabase, type AppConfig } from './calls.database';
import { DEFAULT_ACTIVE_LOCK_TTL_MS, DEFAULT_CALL_RING_TIMEOUT_MS, DEFAULT_CALL_SWEEP_INTERVAL_MS } from './calls.errors';
import { CallsGrpc } from './calls.grpc';
import { CallsMessaging, KAFKA_PUBLISHER } from './calls.messaging';
import { CallsService } from './calls.service';
import { CallsValkey } from './calls.valkey';
import { LiveKitService } from './livekit.service';
import { CallsMessagingClient } from './messaging.client';
import { CallsNotificationsClient } from './notifications.client';
import { RingTimeoutSweeper } from './ring-timeout-sweeper';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';

/** gRPC server (with internal auth + standard health service), Postgres, Valkey, LiveKit, ring sweeper, and outbox relay. */
@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    const { kafka } = config;
    const messaging: Provider[] =
      kafka === undefined
        ? []
        : [
            {
              provide: KAFKA_PUBLISHER,
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-calls' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: CallsDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [CallsDatabase, KAFKA_PUBLISHER],
            },
            CallsMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        CallsDatabase,
        CallsValkey,
        CallsMessagingClient,
        CallsNotificationsClient,
        {
          provide: LiveKitService,
          useFactory: () => new LiveKitService(config.livekit),
        },
        {
          provide: CallsService,
          useFactory: (
            d: CallsDatabase,
            vk: CallsValkey,
            msg: CallsMessagingClient,
            notif: CallsNotificationsClient,
            lk: LiveKitService,
          ) =>
            new CallsService({
              pool: d.pool,
              valkey: vk.client,
              messaging: msg,
              notifications: notif,
              livekit: lk,
              ringTimeoutMs: config.ringTimeoutMs ?? DEFAULT_CALL_RING_TIMEOUT_MS,
              activeLockTtlMs: config.activeLockTtlMs ?? DEFAULT_ACTIVE_LOCK_TTL_MS,
            }),
          inject: [CallsDatabase, CallsValkey, CallsMessagingClient, CallsNotificationsClient, LiveKitService],
        },
        {
          provide: RingTimeoutSweeper,
          useFactory: (calls: CallsService) =>
            new RingTimeoutSweeper({
              calls,
              intervalMs: config.sweepIntervalMs ?? DEFAULT_CALL_SWEEP_INTERVAL_MS,
            }),
          inject: [CallsService],
        },
        GrpcServerHost,
        CallsGrpc,
        ...messaging,
      ],
    };
  }
}
