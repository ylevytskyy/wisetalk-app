import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { EchoServiceClient, type CreateEchoResponse } from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';

export const EDGE_CONFIG = Symbol('EDGE_CONFIG');

export interface EdgeConfig {
  /** host:port of svc-echo's gRPC server. */
  echoGrpcAddress: string;
  /** host:port of svc-identity's gRPC server; required only for calls to it. */
  identityGrpcAddress?: string;
  /** host:port of svc-keys' gRPC server; required only for the KeyPackage routes. */
  keysGrpcAddress?: string;
  /** host:port of svc-contacts' gRPC server; required only for the contact discovery routes. */
  contactsGrpcAddress?: string;
  /** host:port of svc-messaging's gRPC server; required only for the messaging and mailbox routes. */
  messagingGrpcAddress?: string;
  /** host:port of svc-media's gRPC server; required only for the media blob routes. */
  mediaGrpcAddress?: string;
  /** host:port of svc-notifications's gRPC server; required only for push-token routes. */
  notificationsGrpcAddress?: string;
  /** host:port of svc-calls's gRPC server; required only for call signaling routes. */
  callsGrpcAddress?: string;
  /** host:port of svc-groups's gRPC server; required only for group routes. */
  groupsGrpcAddress?: string;
  /** HTTP base URL of realtime (e.g. http://127.0.0.1:4205); required only for privacy settings routes. */
  realtimeUrl?: string;
  /** Optional Valkey URL for immediate AuthGuard revocation checks (`revoked:device:<id>` -> 401 DEVICE_REVOKED). */
  valkeyUrl?: string;
  /** Public keys (kid -> SPKI PEM) that access tokens are checked with (SESSION_PUBLIC_KEYS). Without them AuthGuard refuses every request. */
  sessionPublicKeys?: Record<string, string>;
  /** DEV_OTP_SINK=1: serves POST /v1/dev/otp-sink, which reads codes from the dev provider's sink. Test environments only. */
  devOtpSink?: boolean;
  /** Number of trusted reverse proxies in front of edge (TRUST_PROXY_HOPS); 0 or unset = req.ip is the socket address. */
  trustProxyHops?: number;
  /** Browser origins allowed to call edge with credentials (EDGE_CORS_ORIGINS, development only); empty or unset = none. */
  corsOrigins?: string[];
  /** Per-call deadline; defaults to 3000 ms. */
  deadlineMs?: number;
  /** Deadline of RequestCode alone (it waits for the OTP provider chain); default 20 s. */
  requestCodeDeadlineMs?: number;
  /** Explicit production mode flag (defaults to NODE_ENV === 'production'). Disables /v1/echo and enables HSTS. */
  isProduction?: boolean;
  /** Enables edge-level HTTP rate limiting (defaults to true; set false only for single-IP load tests). */
  rateLimitEnabled?: boolean;
  /** Optional rate limit overrides for testing or tuning. */
  rateLimitOverrides?: {
    linkCompletePerMin?: number;
    apiPerMin?: number;
    windowSec?: number;
  };
}

@Injectable()
export class EchoClient implements OnApplicationShutdown {
  private readonly client: EchoServiceClient;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {
    // dev only: insecure gRPC, no auth/mTLS until M3
    this.client = new EchoServiceClient(config.echoGrpcAddress, grpc.credentials.createInsecure());
  }

  createEcho(text: string): Promise<CreateEchoResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.echo.v1.EchoService/CreateEcho', (metadata, cb) => this.client.createEcho({ text }, metadata, { deadline }, cb));
  }

  onApplicationShutdown(): void {
    this.client.close();
  }
}
