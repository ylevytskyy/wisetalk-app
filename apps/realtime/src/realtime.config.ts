export const REALTIME_CONFIG = Symbol('REALTIME_CONFIG');
export const REALTIME_VALKEY = Symbol('REALTIME_VALKEY');
export const REALTIME_SUB_VALKEY = Symbol('REALTIME_SUB_VALKEY');

export interface RealtimeConfig {
  /** `redis://` URL of Valkey for pub/sub, online presence, lastSeen, and privacy settings. */
  valkeyUrl: string;
  /** `host:port` of svc-messaging's gRPC server (AckEnvelopes, ListConversationPeers). */
  messagingGrpcAddress: string;
  /** Public keys (kid -> SPKI PEM) for verifying Device access JWTs (SESSION_PUBLIC_KEYS). */
  sessionPublicKeys?: Record<string, string>;
  /** Milliseconds to wait for an in-band `auth` frame when no Authorization header is provided. Default 5000. */
  authTimeoutMs?: number;
  /** Per-gRPC-call deadline in ms. Default 3000. */
  deadlineMs?: number;
  /** Optional Kafka/Redpanda consumer config for immediate DeviceRevoked / AccountReregistered disconnects (ADR 0008). */
  kafka?: { brokers: string[]; groupId: string };
  /** Clock override for deterministic tests. Default Date.now. */
  now?: () => number;
  /** Maximum total concurrent WebSocket connections on this instance. Default 20_000. */
  maxConnections?: number;
  /** Maximum concurrent WebSocket connections per client IP. Default 1_000. */
  maxConnectionsPerIp?: number;
  /** Maximum concurrent WebSocket connections per authenticated deviceId. Default 8. */
  maxConnectionsPerDevice?: number;
  /** Optional Origin header allowlist for WS upgrades; unset or empty allows any origin. */
  allowedOrigins?: string[];
  /** Sustained client frame rate per socket (frames/sec). Default 30. */
  frameRateLimitPerSec?: number;
  /** Burst allowance for client frames per socket. Default 60. */
  frameRateBurst?: number;
  /** WebSocket ping/pong heartbeat interval in ms (0 disables). Default 30_000. */
  heartbeatIntervalMs?: number;
  /** Max ws.bufferedAmount bytes before closing a slow consumer with 4408. Default 1 MiB. */
  maxBufferedBytes?: number;
  /** Number of trusted reverse proxies in front of realtime (TRUST_PROXY_HOPS); 0 = socket remoteAddress only. Default 0. */
  trustProxyHops?: number;
}
