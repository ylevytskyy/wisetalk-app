import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import { parseOprfServerKey } from './oprf/oprf';
import { startTelemetry, SERVICE_NAME } from './telemetry';

startTelemetry();
// Inbound calls need an internal EdDSA token for `svc-contacts` (ADR 0008); outbound calls to `svc-identity` sign with INTERNAL_AUTH_SIGNING_KEY when present.
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME));
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_contacts role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_CONTACTS_DATABASE_URL'),
    valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
    oprfServerKey: parseOprfServerKey(requireEnv(process.env, 'OPRF_SERVER_KEY')),
    identityGrpcAddress: optionalEnv(process.env, 'IDENTITY_GRPC_ADDRESS', '127.0.0.1:4201'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4203'),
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
