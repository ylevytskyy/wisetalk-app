import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import { DEFAULT_DAILY_QUOTA_BYTES } from './media.errors';
import { startTelemetry, SERVICE_NAME } from './telemetry';

startTelemetry();
// Inbound calls need an internal EdDSA token for `svc-media`, and outbound calls to `svc-messaging`
// (`CheckMembership`) are signed with `INTERNAL_AUTH_SIGNING_KEY` (ADR 0008, ADR 0011).
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME, { requireSigningKey: true }));
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_media role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_MEDIA_DATABASE_URL'),
    valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4206'),
    messagingGrpcAddress: optionalEnv(process.env, 'MESSAGING_GRPC_ADDRESS', '127.0.0.1:4204'),
    s3: {
      endpoint: optionalEnv(process.env, 'S3_ENDPOINT', 'http://127.0.0.1:4104'),
      publicEndpoint: process.env['S3_PUBLIC_ENDPOINT'],
      region: optionalEnv(process.env, 'S3_REGION', 'us-east-1'),
      accessKeyId: requireEnv(process.env, 'S3_ACCESS_KEY'),
      secretAccessKey: requireEnv(process.env, 'S3_SECRET_KEY'),
      bucket: optionalEnv(process.env, 'S3_MEDIA_BUCKET', 'wisetalk-media'),
    },
    dailyQuotaBytes: intEnv(process.env, 'MEDIA_DAILY_QUOTA_BYTES', DEFAULT_DAILY_QUOTA_BYTES),
    cleanupIntervalMs: intEnv(process.env, 'CLEANUP_INTERVAL_MS', 5 * 60 * 1000),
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
