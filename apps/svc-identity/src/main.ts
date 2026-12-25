import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { devOtpSinkEnabled, intEnv, loadInternalAuthConfig, loadSessionSigningKey, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { AppModule } from './app.module';
import { resolveArgon2Params } from './lock/argon';
import { selectOtpProvider } from './otp/provider.config';
import { startTelemetry, SERVICE_NAME } from './telemetry';

startTelemetry();
// Inbound calls need a token for `svc-identity` (ADR 0008); keys come from INTERNAL_AUTH_* (see README).
configureInternalAuth(loadInternalAuthConfig(process.env, SERVICE_NAME));
const app = await NestFactory.createApplicationContext(
  AppModule.register({
    // Connection string for the svc_identity role (see provision.ts), never an admin URL.
    databaseUrl: requireEnv(process.env, 'SVC_IDENTITY_DATABASE_URL'),
    // Counters for the request limits; the Compose Valkey needs its password in the URL.
    valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
    // Key of the HMACs of numbers and codes: 32+ random characters, kept out of the database.
    otpHmacKey: requireEnv(process.env, 'OTP_HMAC_KEY'),
    // Signs the access JWTs people's Devices carry; edge checks them with SESSION_PUBLIC_KEYS. Separate from INTERNAL_AUTH_*.
    session: loadSessionSigningKey(process.env),
    // Test environments only: codes go to an in-memory sink, never to a phone. Without it (and no live provider) the service refuses to start.
    devOtpSink: devOtpSinkEnabled(process.env),
    // OTP_PROVIDER=live builds the Telegram -> TurboSMS -> Twilio chain from env credentials; unset keeps the dev provider.
    otpProvider: selectOtpProvider(process.env),
    // PIN hash cost: the production default; PIN_ARGON2_MEMORY_KIB / _PASSES / _PARALLELISM lower it only when NODE_ENV=test.
    pinArgon2: resolveArgon2Params(process.env),
    // Optional svc-contacts gRPC address for transient signup OPRF indexing (R3).
    contactsGrpcAddress: process.env['CONTACTS_GRPC_ADDRESS']?.trim() || undefined,
    grpcAddress: optionalEnv(process.env, 'GRPC_ADDRESS', '127.0.0.1:4201'),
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
