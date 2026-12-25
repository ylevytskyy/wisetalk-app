import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, ContactsDatabase, type AppConfig } from './contacts.database';
import { ContactsGrpc } from './contacts.grpc';
import { ContactsMessaging, KAFKA_PUBLISHER } from './contacts.messaging';
import { ContactsValkey } from './contacts.valkey';
import { DirectoryService } from './directory/directory.service';
import { IdentityDevicesClient, noopDevicesResolver, type AccountDevicesResolver } from './directory/identity.client';
import { OprfQuotaLimiter } from './directory/quota';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';

const DEVICES_RESOLVER = Symbol('DEVICES_RESOLVER');

/** gRPC server (with internal auth + standard health service), Postgres database, Valkey quota, and outbox relay. */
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
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-contacts' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: ContactsDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [ContactsDatabase, KAFKA_PUBLISHER],
            },
            ContactsMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        ContactsValkey,
        ContactsDatabase,
        {
          provide: DEVICES_RESOLVER,
          useFactory: (): AccountDevicesResolver => {
            if (config.devicesResolver !== undefined) return config.devicesResolver;
            if (config.identityGrpcAddress !== undefined) return new IdentityDevicesClient(config.identityGrpcAddress);
            return noopDevicesResolver;
          },
        },
        {
          provide: OprfQuotaLimiter,
          useFactory: (v: ContactsValkey) =>
            new OprfQuotaLimiter({
              valkey: v.client,
              limit: config.dailyQuotaLimit,
              windowMs: config.quotaWindowMs,
            }),
          inject: [ContactsValkey],
        },
        {
          provide: DirectoryService,
          useFactory: (d: ContactsDatabase, quota: OprfQuotaLimiter, devicesResolver: AccountDevicesResolver) =>
            new DirectoryService({
              db: d.db,
              serverKey: config.oprfServerKey,
              quota,
              devicesResolver,
            }),
          inject: [ContactsDatabase, OprfQuotaLimiter, DEVICES_RESOLVER],
        },
        GrpcServerHost,
        ContactsGrpc,
        ...messaging,
      ],
    };
  }
}
