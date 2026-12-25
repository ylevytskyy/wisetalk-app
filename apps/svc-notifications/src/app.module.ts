import { Inject, Injectable, Module, type DynamicModule, type OnApplicationShutdown, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { DeviceRevokedConsumer } from './consumers/device-revoked.consumer';
import { APP_CONFIG, NotificationsDatabase, type AppConfig } from './notifications.database';
import { NotificationsGrpc } from './notifications.grpc';
import { NotificationsMessaging, KAFKA_PUBLISHER } from './notifications.messaging';
import { NotificationsService } from './notifications.service';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';

/** Closes provider HTTP/2 sessions cleanly on application shutdown. */
@Injectable()
class NotificationsLifecycle implements OnApplicationShutdown {
  constructor(@Inject(NotificationsService) private readonly service: NotificationsService) {}

  async onApplicationShutdown(): Promise<void> {
    await this.service.close();
  }
}

/** gRPC server (with internal auth + standard health service), Postgres, push providers, and outbox relay. */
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
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-notifications' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: NotificationsDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [NotificationsDatabase, KAFKA_PUBLISHER],
            },
            DeviceRevokedConsumer,
            NotificationsMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        NotificationsDatabase,
        {
          provide: NotificationsService,
          useFactory: (d: NotificationsDatabase) => new NotificationsService(d.pool, config.push),
          inject: [NotificationsDatabase],
        },
        NotificationsLifecycle,
        GrpcServerHost,
        NotificationsGrpc,
        ...messaging,
      ],
    };
  }
}
