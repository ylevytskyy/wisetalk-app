import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, KeysDatabase, type AppConfig } from './keys.database';
import { AccountReregisteredConsumer } from './consumers/account-reregistered';
import { KeysGrpc } from './keys.grpc';
import { KeysValkey } from './keys.valkey';
import { ClaimRateLimiter } from './packages/claim-limit';
import { PackagesService } from './packages/packages.service';
import { KeysMessaging, KAFKA_PUBLISHER } from './keys.messaging';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';

/** gRPC server (with the standard health service), service database, outbox relay. Register your gRPC services on `GrpcServerHost` from a provider's `onModuleInit`. */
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
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-keys' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: KeysDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [KeysDatabase, KAFKA_PUBLISHER],
            },
            AccountReregisteredConsumer,
            KeysMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        KeysValkey,
        {
          provide: PackagesService,
          useFactory: (d: KeysDatabase, v: KeysValkey) =>
            new PackagesService({ pool: d.pool, limiter: new ClaimRateLimiter(v.client) }),
          inject: [KeysDatabase, KeysValkey],
        },
        KeysDatabase,
        GrpcServerHost,
        KeysGrpc,
        ...messaging,
      ],
    };
  }
}
