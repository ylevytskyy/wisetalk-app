import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import { startTelemetry, SERVICE_NAME } from './telemetry';

startTelemetry();
// Inbound calls need an internal EdDSA token for `svc-groups`, and outbound calls to `svc-messaging`
// and `svc-identity` are signed with `INTERNAL_AUTH_SIGNING_KEY` (ADR 0008, ADR 0013).
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME, { requireSigningKey: true }));
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_groups role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_GROUPS_DATABASE_URL'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4209'),
    messagingGrpcAddress: optionalEnv(process.env, 'MESSAGING_GRPC_ADDRESS', '127.0.0.1:4204'),
    identityGrpcAddress: optionalEnv(process.env, 'IDENTITY_GRPC_ADDRESS', '127.0.0.1:4201'),
    callsGrpcAddress: process.env['CALLS_GRPC_ADDRESS'] || undefined,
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
