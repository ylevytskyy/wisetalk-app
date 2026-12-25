import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import { DEFAULT_ACTIVE_LOCK_TTL_MS, DEFAULT_CALL_RING_TIMEOUT_MS, DEFAULT_CALL_SWEEP_INTERVAL_MS } from './calls.errors';
import { startTelemetry, SERVICE_NAME } from './telemetry';

startTelemetry();
// Inbound calls need an internal EdDSA token for `svc-calls`, and outbound calls to `svc-messaging`
// and `svc-notifications` are signed with `INTERNAL_AUTH_SIGNING_KEY` (ADR 0008, ADR 0012).
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME, { requireSigningKey: true }));
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_calls role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_CALLS_DATABASE_URL'),
    valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4207'),
    messagingGrpcAddress: optionalEnv(process.env, 'MESSAGING_GRPC_ADDRESS', '127.0.0.1:4204'),
    notificationsGrpcAddress: optionalEnv(process.env, 'NOTIFICATIONS_GRPC_ADDRESS', '127.0.0.1:4208'),
    livekit: {
      url: optionalEnv(process.env, 'LIVEKIT_URL', 'ws://127.0.0.1:4105'),
      apiUrl: process.env['LIVEKIT_API_URL'],
      apiKey: requireEnv(process.env, 'LIVEKIT_API_KEY'),
      apiSecret: requireEnv(process.env, 'LIVEKIT_API_SECRET'),
    },
    ringTimeoutMs: intEnv(process.env, 'CALL_RING_TIMEOUT_MS', DEFAULT_CALL_RING_TIMEOUT_MS),
    sweepIntervalMs: intEnv(process.env, 'CALL_SWEEP_INTERVAL_MS', DEFAULT_CALL_SWEEP_INTERVAL_MS),
    activeLockTtlMs: intEnv(process.env, 'CALL_ACTIVE_LOCK_TTL_MS', DEFAULT_ACTIVE_LOCK_TTL_MS),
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
