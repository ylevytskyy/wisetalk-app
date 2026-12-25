import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import type { PushProviderConfig } from './notifications.database';
import { startTelemetry, SERVICE_NAME } from './telemetry';

function loadPushProviderConfig(env: NodeJS.ProcessEnv): PushProviderConfig {
  const mode = optionalEnv(env, 'PUSH_PROVIDER', 'capture');
  if (mode === 'capture') {
    return { mode: 'capture' };
  }
  if (mode !== 'live') {
    throw new Error(`Invalid PUSH_PROVIDER="${mode}" (expected "capture" or "live")`);
  }

  const apns =
    env['APNS_TEAM_ID'] !== undefined
      ? {
          teamId: requireEnv(env, 'APNS_TEAM_ID'),
          keyId: requireEnv(env, 'APNS_KEY_ID'),
          privateKeyPem: requireEnv(env, 'APNS_PRIVATE_KEY_PEM').replace(/\\n/g, '\n'),
          defaultBundleId: optionalEnv(env, 'APNS_BUNDLE_ID', 'app.wisetalk.mobile'),
          endpoint: env['APNS_ENDPOINT'],
        }
      : undefined;

  const fcm =
    env['FCM_PROJECT_ID'] !== undefined
      ? {
          projectId: requireEnv(env, 'FCM_PROJECT_ID'),
          clientEmail: requireEnv(env, 'FCM_CLIENT_EMAIL'),
          privateKeyPem: requireEnv(env, 'FCM_PRIVATE_KEY_PEM').replace(/\\n/g, '\n'),
          tokenUri: env['FCM_TOKEN_URI'],
          endpoint: env['FCM_ENDPOINT'],
        }
      : undefined;

  return { mode: 'live', apns, fcm };
}

startTelemetry();
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME));
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_notifications role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_NOTIFICATIONS_DATABASE_URL'),
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4208'),
    push: loadPushProviderConfig(process.env),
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
