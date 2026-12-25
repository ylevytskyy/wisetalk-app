import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { DeviceRevokedConsumer } from './consumers/device-revoked.consumer';
import { ConversationsService } from './conversations/conversations.service';
import { MailboxService } from './mailbox/mailbox.service';
import { TtlCleanupService } from './mailbox/ttl-cleanup';
import { APP_CONFIG, MessagingDatabase, type AppConfig } from './messaging.database';
import { MessagingGrpc } from './messaging.grpc';
import { MessagingMessaging, KAFKA_PUBLISHER } from './messaging.messaging';
import { MessagingValkey } from './messaging.valkey';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';

/** gRPC server (with internal auth + standard health service), Postgres database, Valkey pub/sub, TTL cleanup, and outbox relay. */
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
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-messaging' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: MessagingDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [MessagingDatabase, KAFKA_PUBLISHER],
            },
            DeviceRevokedConsumer,
            MessagingMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        MessagingValkey,
        MessagingDatabase,
        {
          provide: MailboxService,
          useFactory: (d: MessagingDatabase, v: MessagingValkey) => new MailboxService({ pool: d.pool, valkey: v.client }),
          inject: [MessagingDatabase, MessagingValkey],
        },
        {
          provide: ConversationsService,
          useFactory: (d: MessagingDatabase, m: MailboxService) => new ConversationsService({ pool: d.pool, mailbox: m }),
          inject: [MessagingDatabase, MailboxService],
        },
        {
          provide: TtlCleanupService,
          useFactory: (d: MessagingDatabase) => new TtlCleanupService({ pool: d.pool, intervalMs: config.cleanupIntervalMs ?? 0 }),
          inject: [MessagingDatabase],
        },
        GrpcServerHost,
        MessagingGrpc,
        ...messaging,
      ],
    };
  }
}
