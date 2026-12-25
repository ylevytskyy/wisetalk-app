import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import { startTelemetry, SERVICE_NAME } from './telemetry';

startTelemetry();
// Inbound calls need a token for `svc-keys` (ADR 0008); keys come from INTERNAL_AUTH_* (see README).
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME));
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_keys role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_KEYS_DATABASE_URL'),
    // Counters for the claim limit; the Compose Valkey needs its password in the URL.
    valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4202'),
    kafka: {
      brokers: optionalEnv(process.env, 'KAFKA_BROKERS', '127.0.0.1:4103').split(','),
      groupId: optionalEnv(process.env, 'KAFKA_GROUP_ID', SERVICE_NAME),
      relayIntervalMs: intEnv(process.env, 'RELAY_INTERVAL_MS', 500),
    },
    migrationsFolder: optionalEnv(process.env, 'MIGRATIONS_DIR', new URL('./migrations', import.meta.url).pathname),
  }),
  { logger: new RedactingLogger(SERVICE_NAME) },
);
app.enableShutdownHooks();
