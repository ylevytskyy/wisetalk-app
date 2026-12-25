import 'reflect-metadata';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { intEnv, loadInternalAuthConfig, loadSessionPublicKeys, optionalEnv, requireEnv } from '@wisetalk/server-kernel';
import { initTelemetry, RedactingLogger } from '@wisetalk/server-observability';
import { createRealtime } from './realtime.app';

initTelemetry({ serviceName: 'realtime', otlpEndpoint: optionalEnv(process.env, 'OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:4106') });
if (process.env['INTERNAL_AUTH_PUBLIC_KEYS'] !== undefined) {
  configureInternalAuth(loadInternalAuthConfig(process.env, 'realtime', { requireSigningKey: true }));
}

const brokersEnv = optionalEnv(process.env, 'KAFKA_BROKERS', '');
const kafka =
  brokersEnv.length > 0
    ? {
        brokers: brokersEnv
          .split(',')
          .map((b) => b.trim())
          .filter(Boolean),
        groupId: optionalEnv(process.env, 'KAFKA_GROUP_ID', 'realtime'),
      }
    : undefined;

const allowedOriginsEnv = optionalEnv(process.env, 'WS_ALLOWED_ORIGINS', '');
const allowedOrigins =
  allowedOriginsEnv.length > 0
    ? allowedOriginsEnv
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean)
    : undefined;

const app = await createRealtime(
  {
    valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
    messagingGrpcAddress: optionalEnv(process.env, 'MESSAGING_GRPC_ADDRESS', '127.0.0.1:4204'),
    sessionPublicKeys: loadSessionPublicKeys(process.env),
    kafka,
    maxConnections: intEnv(process.env, 'WS_MAX_CONNECTIONS', 20_000),
    maxConnectionsPerIp: intEnv(process.env, 'WS_MAX_CONNECTIONS_PER_IP', 1_000),
    maxConnectionsPerDevice: intEnv(process.env, 'WS_MAX_CONNECTIONS_PER_DEVICE', 8),
    allowedOrigins,
    frameRateLimitPerSec: intEnv(process.env, 'WS_FRAME_RATE_PER_SEC', 30),
    frameRateBurst: intEnv(process.env, 'WS_FRAME_RATE_BURST', 60),
    heartbeatIntervalMs: intEnv(process.env, 'WS_HEARTBEAT_INTERVAL_MS', 30_000),
    maxBufferedBytes: intEnv(process.env, 'WS_MAX_BUFFERED_BYTES', 1024 * 1024),
    trustProxyHops: intEnv(process.env, 'TRUST_PROXY_HOPS', 0),
  },
  { logger: new RedactingLogger('realtime') },
);

await app.listen(intEnv(process.env, 'PORT', 4205), optionalEnv(process.env, 'HOST', '127.0.0.1'));
