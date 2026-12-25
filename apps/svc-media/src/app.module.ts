import { Inject, Injectable, Module, type DynamicModule, type OnApplicationShutdown, type OnModuleInit, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, MediaDatabase, type AppConfig } from './media.database';
import { MediaGrpc } from './media.grpc';
import { MediaMessaging, KAFKA_PUBLISHER } from './media.messaging';
import { MediaS3 } from './media.s3';
import { MediaService } from './media.service';
import { MediaValkey } from './media.valkey';
import { MessagingMembershipClient } from './messaging.client';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';
import { TransferService } from './transfer.service';
import { TtlCleanupService } from './ttl-cleanup';

/** NestJS lifecycle wrapper for MediaS3: ensures bucket + CORS on startup and destroys client on shutdown. */
@Injectable()
class MediaS3Provider implements OnModuleInit, OnApplicationShutdown {
  readonly s3: MediaS3;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.s3 = new MediaS3(config.s3);
  }

  async onModuleInit(): Promise<void> {
    await this.s3.ensureBucket();
  }

  onApplicationShutdown(): void {
    this.s3.close();
  }
}

/** gRPC server (with internal auth + standard health service), Postgres, Valkey, S3, CheckMembership client, TTL cleanup, and outbox relay. */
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
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-media' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: MediaDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [MediaDatabase, KAFKA_PUBLISHER],
            },
            MediaMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        MediaDatabase,
        MediaValkey,
        MediaS3Provider,
        MessagingMembershipClient,
        {
          provide: MediaService,
          useFactory: (d: MediaDatabase, v: MediaValkey, s3p: MediaS3Provider, m: MessagingMembershipClient) =>
            new MediaService({
              pool: d.pool,
              valkey: v.client,
              s3: s3p.s3,
              membership: m,
              dailyQuotaBytes: config.dailyQuotaBytes,
            }),
          inject: [MediaDatabase, MediaValkey, MediaS3Provider, MessagingMembershipClient],
        },
        {
          provide: TransferService,
          useFactory: (d: MediaDatabase, s3p: MediaS3Provider) => new TransferService({ pool: d.pool, s3: s3p.s3 }),
          inject: [MediaDatabase, MediaS3Provider],
        },
        {
          provide: TtlCleanupService,
          useFactory: (d: MediaDatabase, s3p: MediaS3Provider) =>
            new TtlCleanupService({
              pool: d.pool,
              s3: s3p.s3,
              intervalMs: config.cleanupIntervalMs ?? 0,
            }),
          inject: [MediaDatabase, MediaS3Provider],
        },
        GrpcServerHost,
        MediaGrpc,
        ...messaging,
      ],
    };
  }
}
