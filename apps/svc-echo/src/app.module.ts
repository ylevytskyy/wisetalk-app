import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, EchoDatabase, type AppConfig } from './echo.database';
import { EchoGrpc } from './echo.grpc';
import { ECHO_DB, EchoHandler } from './echo.handler';
import { EchoMessaging, KAFKA_PUBLISHER } from './echo.messaging';
import { EchoProjector } from './echo.projector';
import { SCHEMA } from './schema';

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
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-echo' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: EchoDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [EchoDatabase, KAFKA_PUBLISHER],
            },
            EchoProjector,
            EchoMessaging,
          ];
    return {
      module: AppModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress } },
        EchoDatabase,
        { provide: ECHO_DB, useFactory: (d: EchoDatabase) => d.db, inject: [EchoDatabase] },
        GrpcServerHost,
        EchoHandler,
        EchoGrpc,
        ...messaging,
      ],
    };
  }
}
