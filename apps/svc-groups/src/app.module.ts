import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, GroupsDatabase, type AppConfig } from './groups.database';
import { GroupsGrpc } from './groups.grpc';
import { GroupsMessaging, KAFKA_PUBLISHER } from './groups.messaging';
import { GroupsService } from './groups.service';
import { GroupsCallsClient } from './calls.client';
import { GroupsIdentityClient } from './identity.client';
import { GroupsMessagingClient } from './messaging.client';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';

/** gRPC server (with internal auth + standard health service), Postgres, upstream messaging/identity clients, and outbox relay. */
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
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-groups' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: GroupsDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [GroupsDatabase, KAFKA_PUBLISHER],
            },
            GroupsMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        GroupsDatabase,
        GroupsMessagingClient,
        GroupsIdentityClient,
        GroupsCallsClient,
        {
          provide: GroupsService,
          useFactory: (
            d: GroupsDatabase,
            msg: GroupsMessagingClient,
            id: GroupsIdentityClient,
            calls: GroupsCallsClient,
          ) => new GroupsService({ pool: d.pool, messaging: msg, identity: id, calls }),
          inject: [GroupsDatabase, GroupsMessagingClient, GroupsIdentityClient, GroupsCallsClient],
        },
        GrpcServerHost,
        GroupsGrpc,
        ...messaging,
      ],
    };
  }
}
