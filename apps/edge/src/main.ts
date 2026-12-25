import 'reflect-metadata';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { devOtpSinkEnabled, intEnv, loadInternalAuthConfig, loadSessionPublicKeys, optionalEnv } from '@wisetalk/server-kernel';
import { initTelemetry, RedactingLogger } from '@wisetalk/server-observability';
import { loadCorsOrigins } from './cors';
import { assertEdgeProductionConfig, createEdge } from './edge.app';
import { loadTrustProxyHops } from './trust-proxy';

initTelemetry({ serviceName: 'edge', otlpEndpoint: optionalEnv(process.env, 'OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:4106') });
assertEdgeProductionConfig(process.env);
// Internal calls carry an EdDSA token signed with INTERNAL_AUTH_SIGNING_KEY (ADR 0008).
// Optional until M3 routes need it, so the echo-only runs (stack e2e) still start; a call to svc-identity without keys throws. With public keys set the signing key is required (edge only signs).
if (process.env['INTERNAL_AUTH_PUBLIC_KEYS'] !== undefined) configureInternalAuth(loadInternalAuthConfig(process.env, 'edge', { requireSigningKey: true }));
// Edge only talks to services over gRPC.
const app = await createEdge(
  {
    echoGrpcAddress: optionalEnv(process.env, 'ECHO_GRPC_ADDRESS', '127.0.0.1:4110'),
    identityGrpcAddress: optionalEnv(process.env, 'IDENTITY_GRPC_ADDRESS', '127.0.0.1:4201'),
    keysGrpcAddress: optionalEnv(process.env, 'KEYS_GRPC_ADDRESS', '127.0.0.1:4202'),
    contactsGrpcAddress: optionalEnv(process.env, 'CONTACTS_GRPC_ADDRESS', '127.0.0.1:4203'),
    messagingGrpcAddress: optionalEnv(process.env, 'MESSAGING_GRPC_ADDRESS', '127.0.0.1:4204'),
    mediaGrpcAddress: optionalEnv(process.env, 'MEDIA_GRPC_ADDRESS', '127.0.0.1:4206'),
    callsGrpcAddress: optionalEnv(process.env, 'CALLS_GRPC_ADDRESS', '127.0.0.1:4207'),
    notificationsGrpcAddress: optionalEnv(process.env, 'NOTIFICATIONS_GRPC_ADDRESS', '127.0.0.1:4208'),
    groupsGrpcAddress: optionalEnv(process.env, 'GROUPS_GRPC_ADDRESS', '127.0.0.1:4209'),
    realtimeUrl: optionalEnv(process.env, 'REALTIME_URL', 'http://127.0.0.1:4205'),
    valkeyUrl: optionalEnv(process.env, 'VALKEY_URL', '') || undefined,
    trustProxyHops: loadTrustProxyHops(process.env),
    // Development only: browser origins (the Expo web dev server) that may call edge with credentials. Refused in production.
    corsOrigins: loadCorsOrigins(process.env),
    // Access-token verification keys (kid -> PEM); without them every authenticated route answers 401.
    sessionPublicKeys: loadSessionPublicKeys(process.env),
    // Test environments only: exposes POST /v1/dev/otp-sink.
    devOtpSink: devOtpSinkEnabled(process.env),
    rateLimitEnabled: process.env['EDGE_RATE_LIMIT_ENABLED'] !== '0',
  },
  { logger: new RedactingLogger('edge') },
);
await app.listen(intEnv(process.env, 'PORT', 3105), optionalEnv(process.env, 'HOST', '127.0.0.1'));
