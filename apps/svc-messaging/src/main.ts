import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import { startTelemetry, SERVICE_NAME } from './telemetry';

startTelemetry();
// Inbound calls need an internal EdDSA token for `svc-messaging` (ADR 0008).
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME));
const brokersRaw = optionalEnv(process.env, 'KAFKA_BROKERS', '127.0.0.1:4103');
const kafka =
  brokersRaw === 'none'
    ? undefined
    : {
        brokers: brokersRaw.split(','),
        groupId: optionalEnv(process.env, 'KAFKA_GROUP_ID', SERVICE_NAME),
        relayIntervalMs: intEnv(process.env, 'RELAY_INTERVAL_MS', 500),
      };

const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_messaging role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_MESSAGING_DATABASE_URL'),
    valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4204'),
    cleanupIntervalMs: intEnv(process.env, 'CLEANUP_INTERVAL_MS', 5 * 60 * 1000),
    kafka,
    migrationsFolder: optionalEnv(process.env, 'MIGRATIONS_DIR', new URL('./migrations', import.meta.url).pathname),
  }),
  { logger: new RedactingLogger(SERVICE_NAME) },
);
app.enableShutdownHooks();
