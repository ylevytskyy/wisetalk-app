import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { intEnv, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { initTelemetry, RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';

initTelemetry({ serviceName: 'svc-echo', otlpEndpoint: optionalEnv(process.env, 'OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:4106') });
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_echo role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_ECHO_DATABASE_URL'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4110'),
    kafka: {
      brokers: optionalEnv(process.env, 'KAFKA_BROKERS', '127.0.0.1:4103').split(','),
      groupId: optionalEnv(process.env, 'KAFKA_GROUP_ID', 'svc-echo'),
      relayIntervalMs: intEnv(process.env, 'RELAY_INTERVAL_MS', 500),
    },
    migrationsFolder: optionalEnv(process.env, 'MIGRATIONS_DIR', new URL('./migrations', import.meta.url).pathname),
  }),
  { logger: new RedactingLogger('svc-echo') },
);
app.enableShutdownHooks();
