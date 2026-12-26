import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Inject, Injectable, Logger, type BeforeApplicationShutdown } from '@nestjs/common';
import type { AccessClaims } from '@wisetalk/server-kernel';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { callChannel, parseCallPubSubFrame } from '../calls/call-signaling';
import { DeliverySubscriber, mailboxChannel, typingChannel, type ChannelHandler } from '../delivery/subscriber';
import { deviceChannel, parseDevicePubSubFrame, parseRevokedPubSubMessage, revokedChannel } from '../devices/device-events';
import { PresenceService, presenceChannel } from '../presence/presence.service';
import { PrivacyService } from '../presence/privacy.service';
import { REALTIME_CONFIG, type RealtimeConfig } from '../realtime.config';
import { settleWithin } from '../settle-within';
import { extractBearerToken, WS_CLOSE_UNAUTHORIZED, WsAuthService } from './auth';
import { TokenBucket } from './rate-limit';

export const WS_CLOSE_RATE_LIMITED = 4429;
export const WS_CLOSE_BACKPRESSURE = 4408;
/** Standard "try again later": a dependency failed for this connection. Clients reconnect with backoff. */
export const WS_CLOSE_UNAVAILABLE = 1013;

/** How long clients and requests in progress get on shutdown before their sockets are dropped. */
const SHUTDOWN_GRACE_MS = 3_000;
/** How long shutdown then waits for Valkey to take the last disconnects: it may be away. */
const RELEASE_GRACE_MS = 2_000;
const WS_PATH = '/v1/ws';
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_ID_LEN = 128;
const MAX_ACK_IDS = 1_000;
const MAX_TYPING_RECIPIENTS = 64;
const MAX_TYPING_PAYLOAD_BYTES = 16 * 1024;
const MAX_PRESENCE_SUBS = 256;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LEN;
}

function isValidBase64(value: unknown, maxBytes: number): value is string {
  if (typeof value !== 'string' || value.length === 0 || !BASE64.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length >= 1 && bytes.length <= maxBytes && bytes.toString('base64') === value;
}

function clientIpOf(req: IncomingMessage, trustProxyHops: number): string {
  const remote = req.socket?.remoteAddress ?? 'unknown';
  if (trustProxyHops <= 0) return remote;
  const rawXff = req.headers['x-forwarded-for'];
  const xffStr = Array.isArray(rawXff) ? rawXff.join(',') : rawXff;
  if (!xffStr) return remote;
  const hops = xffStr
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (hops.length === 0) return remote;
  // Walk `trustProxyHops` entries from the right (mirrors Express `trust proxy` hop count).
  const idx = Math.max(0, hops.length - trustProxyHops);
  return hops[idx] ?? remote;
}

interface ConnectionState {
  readonly id: string;
  readonly ws: WebSocket;
  readonly ip: string;
  readonly limiter: TokenBucket;
  claims?: AccessClaims;
  authInFlight: boolean;
  alive: boolean;
  authTimer?: ReturnType<typeof setTimeout>;
  expiryTimer?: ReturnType<typeof setTimeout>;
  mailboxHandler?: ChannelHandler;
  typingHandler?: ChannelHandler;
  callHandler?: ChannelHandler;
  deviceHandler?: ChannelHandler;
  revokedHandler?: ChannelHandler;
  readonly presenceHandlers: Map<string, ChannelHandler>;
  closed: boolean;
}

/**
 * WebSocket gateway mounted at `/v1/ws` on the NestJS HTTP server.
 * Handles Device JWT auth (header or in-band `auth` frame), `auth.refresh`,
 * online `envelope.deliver`/`envelope.ack`, ephemeral `typing.send`/`typing.deliver`,
 * and authorized `presence.subscribe`/`presence.update`.
 */
@Injectable()
export class RealtimeGateway implements BeforeApplicationShutdown {
  private readonly log = new Logger('realtime-gateway');
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  private readonly connections = new Set<ConnectionState>();
  /** Disconnects still releasing their channels and presence in Valkey. */
  private readonly cleanups = new Set<Promise<void>>();
  private readonly ipConnections = new Map<string, number>();
  private readonly deviceConnections = new Map<string, number>();
  private readonly authTimeoutMs: number;
  private readonly now: () => number;
  private readonly maxConnections: number;
  private readonly maxConnectionsPerIp: number;
  private readonly maxConnectionsPerDevice: number;
  private readonly allowedOrigins: Set<string> | undefined;
  private readonly frameRateLimitPerSec: number;
  private readonly frameRateBurst: number;
  private readonly heartbeatIntervalMs: number;
  private readonly maxBufferedBytes: number;
  private readonly trustProxyHops: number;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private httpServer: HttpServer | undefined;
  private upgradeHandler: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | undefined;

  constructor(
    @Inject(REALTIME_CONFIG) config: RealtimeConfig,
    @Inject(WsAuthService) private readonly auth: WsAuthService,
    @Inject(DeliverySubscriber) private readonly subscriber: DeliverySubscriber,
    @Inject(PresenceService) private readonly presence: PresenceService,
    @Inject(PrivacyService) private readonly privacy: PrivacyService,
  ) {
    this.authTimeoutMs = config.authTimeoutMs ?? 5_000;
    this.now = config.now ?? Date.now;
    this.maxConnections = config.maxConnections ?? 20_000;
    this.maxConnectionsPerIp = config.maxConnectionsPerIp ?? 1_000;
    this.maxConnectionsPerDevice = config.maxConnectionsPerDevice ?? 8;
    this.allowedOrigins =
      config.allowedOrigins !== undefined && config.allowedOrigins.length > 0 ? new Set(config.allowedOrigins) : undefined;
    this.frameRateLimitPerSec = config.frameRateLimitPerSec ?? 30;
    this.frameRateBurst = config.frameRateBurst ?? 60;
    this.heartbeatIntervalMs = config.heartbeatIntervalMs ?? 30_000;
    this.maxBufferedBytes = config.maxBufferedBytes ?? 1024 * 1024;
    this.trustProxyHops = Math.max(0, config.trustProxyHops ?? 0);

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    if (this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => this.sweepHeartbeat(), this.heartbeatIntervalMs);
      this.heartbeatTimer.unref?.();
    }
  }

  attach(httpServer: HttpServer): void {
    if (this.httpServer === httpServer) return;
    this.httpServer = httpServer;
    this.upgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      // The address is whatever the caller sent; an exception thrown here would stop the process.
      const url = URL.parse(req.url ?? '/', 'http://localhost');
      if (url === null) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      if (url.pathname !== WS_PATH) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      if (this.allowedOrigins !== undefined) {
        const origin = req.headers['origin'];
        if (typeof origin === 'string' && !this.allowedOrigins.has(origin)) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      }
      const ip = clientIpOf(req, this.trustProxyHops);
      const ipCount = this.ipConnections.get(ip) ?? 0;
      if (this.connections.size >= this.maxConnections || ipCount >= this.maxConnectionsPerIp) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    };
    httpServer.on('upgrade', this.upgradeHandler);
  }

  private sweepHeartbeat(): void {
    for (const conn of [...this.connections]) {
      if (conn.closed) continue;
      if (!conn.alive) {
        conn.ws.terminate();
        void this.cleanup(conn);
        continue;
      }
      conn.alive = false;
      if (conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.ping();
      }
    }
  }

  private sendRaw(conn: ConnectionState, payload: string): void {
    if (conn.closed || conn.ws.readyState !== WebSocket.OPEN) return;
    if (conn.ws.bufferedAmount > this.maxBufferedBytes) {
      conn.ws.close(WS_CLOSE_BACKPRESSURE, 'BACKPRESSURE');
      void this.cleanup(conn);
      return;
    }
    conn.ws.send(payload);
  }

  private sendJson(conn: ConnectionState, frame: object): void {
    this.sendRaw(conn, JSON.stringify(frame));
  }

  /**
   * Closes one connection after a dependency failed for it (Valkey is away). The client reconnects with backoff and then
   * reads its mailbox. An error that escaped here would be an unhandled rejection, which stops the whole process.
   */
  private failConnection(conn: ConnectionState, err: unknown): void {
    if (conn.closed) return;
    // By class only: a Valkey error can carry the connection URL.
    this.log.warn(`closing a connection: ${err instanceof Error ? err.name : 'unknown error'}`);
    conn.ws.close(WS_CLOSE_UNAVAILABLE, 'UNAVAILABLE');
    void this.cleanup(conn);
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const ip = clientIpOf(req, this.trustProxyHops);
    const conn: ConnectionState = {
      id: randomUUID(),
      ws,
      ip,
      limiter: new TokenBucket(this.frameRateLimitPerSec, this.frameRateBurst, this.now()),
      authInFlight: false,
      alive: true,
      presenceHandlers: new Map(),
      closed: false,
    };
    this.connections.add(conn);
    this.ipConnections.set(ip, (this.ipConnections.get(ip) ?? 0) + 1);

    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('close', () => {
      void this.cleanup(conn);
    });
    ws.on('error', () => {
      void this.cleanup(conn);
    });
    ws.on('message', (data: RawData) => {
      conn.alive = true;
      this.handleMessage(conn, data).catch((err: unknown) => this.failConnection(conn, err));
    });

    const headerAuth = req.headers['authorization'];
    if (headerAuth !== undefined) {
      conn.authInFlight = true;
      this.authenticate(conn, extractBearerToken(headerAuth)).catch((err: unknown) => this.failConnection(conn, err));
      return;
    }

    // Browser WebSocket fallback: await initial `{ type: 'auth', token }` frame.
    conn.authTimer = setTimeout(() => {
      if (conn.claims !== undefined || conn.closed) return;
      if (conn.authInFlight) {
        // The client did send its token; checking it is what takes too long.
        this.failConnection(conn, new Error('auth check timed out'));
        return;
      }
      ws.close(WS_CLOSE_UNAUTHORIZED, 'AUTH_TIMEOUT');
    }, this.authTimeoutMs);
  }

  /** Checks the token and the revocation marker; a failed check rejects, so the device is never let in unchecked. */
  private async authenticate(conn: ConnectionState, token: unknown): Promise<void> {
    const claims = this.auth.verifyToken(token);
    if (claims === undefined) {
      conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'UNAUTHENTICATED');
      return;
    }
    if (await this.auth.isDeviceRevoked(claims.deviceId)) {
      this.sendJson(conn, { type: 'auth.revoked', reason: 'DEVICE_REVOKED' });
      conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'DEVICE_REVOKED');
      return;
    }
    await this.completeAuth(conn, claims);
  }

  private scheduleExpiry(conn: ConnectionState, claims: AccessClaims): void {
    if (conn.expiryTimer !== undefined) {
      clearTimeout(conn.expiryTimer);
      conn.expiryTimer = undefined;
    }
    const ms = this.auth.msUntilExpiry(claims);
    conn.expiryTimer = setTimeout(() => {
      if (!conn.closed) {
        conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'TOKEN_EXPIRED');
      }
    }, ms);
  }

  private async completeAuth(conn: ConnectionState, claims: AccessClaims): Promise<void> {
    if (conn.closed) return;
    if (conn.authTimer !== undefined) {
      clearTimeout(conn.authTimer);
      conn.authTimer = undefined;
    }
    const currentDeviceConns = this.deviceConnections.get(claims.deviceId) ?? 0;
    if (currentDeviceConns >= this.maxConnectionsPerDevice) {
      conn.ws.close(WS_CLOSE_RATE_LIMITED, 'TOO_MANY_CONNECTIONS');
      return;
    }
    conn.claims = claims;
    this.deviceConnections.set(claims.deviceId, currentDeviceConns + 1);
    this.scheduleExpiry(conn, claims);

    // Fast path: wrap non-empty JSON object pub/sub payload without JSON.parse/stringify of large base64 ciphertext.
    const mailboxHandler: ChannelHandler = (raw) => {
      if (conn.closed) return;
      if (raw.length > 2 && raw.startsWith('{') && raw.endsWith('}')) {
        this.sendRaw(conn, `{"type":"envelope.deliver",${raw.slice(1)}`);
        return;
      }
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        this.sendJson(conn, { type: 'envelope.deliver', ...parsed });
      } catch {
        // Ignore malformed internal pub/sub message.
      }
    };
    const typingHandler: ChannelHandler = (raw) => {
      if (conn.closed) return;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        this.sendJson(conn, { type: 'typing.deliver', ...parsed });
      } catch {
        // Ignore malformed internal pub/sub message.
      }
    };
    const callHandler: ChannelHandler = (raw) => {
      if (conn.closed) return;
      const frame = parseCallPubSubFrame(raw);
      if (frame !== null) {
        this.sendJson(conn, frame);
      }
    };
    const deviceHandler: ChannelHandler = (raw) => {
      if (conn.closed) return;
      const frame = parseDevicePubSubFrame(raw);
      if (frame !== null) {
        this.sendJson(conn, frame);
      }
    };
    const revokedHandler: ChannelHandler = (raw) => {
      if (conn.closed) return;
      const { reason } = parseRevokedPubSubMessage(raw);
      this.sendJson(conn, { type: 'auth.revoked', reason });
      conn.ws.close(WS_CLOSE_UNAUTHORIZED, reason);
    };

    conn.mailboxHandler = mailboxHandler;
    conn.typingHandler = typingHandler;
    conn.callHandler = callHandler;
    conn.deviceHandler = deviceHandler;
    conn.revokedHandler = revokedHandler;

    await this.subscriber.subscribeMany([
      { channel: mailboxChannel(claims.deviceId), handler: mailboxHandler },
      { channel: typingChannel(claims.deviceId), handler: typingHandler },
      { channel: callChannel(claims.deviceId), handler: callHandler },
      { channel: deviceChannel(claims.deviceId), handler: deviceHandler },
      { channel: revokedChannel(claims.deviceId), handler: revokedHandler },
    ]);

    if (conn.closed) {
      await this.cleanup(conn);
      return;
    }

    // Re-check revocation after subscribing to close any race between auth check and subscription.
    if (await this.auth.isDeviceRevoked(claims.deviceId)) {
      this.sendJson(conn, { type: 'auth.revoked', reason: 'DEVICE_REVOKED' });
      conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'DEVICE_REVOKED');
      return;
    }

    await this.presence.onConnect(claims.accountId, conn.id);

    this.sendJson(conn, {
      type: 'auth.ok',
      accountId: claims.accountId,
      deviceId: claims.deviceId,
      expiresAt: claims.exp,
    });
  }

  private async handleMessage(conn: ConnectionState, data: RawData): Promise<void> {
    if (conn.closed) return;
    let parsed: unknown;
    try {
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8');
      parsed = JSON.parse(text);
    } catch {
      if (conn.claims === undefined) {
        conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'UNAUTHENTICATED');
      } else {
        this.sendJson(conn, { type: 'error', code: 'INVALID_FRAME' });
      }
      return;
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      if (conn.claims === undefined) {
        conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'UNAUTHENTICATED');
      } else {
        this.sendJson(conn, { type: 'error', code: 'INVALID_FRAME' });
      }
      return;
    }

    const frame = parsed as Record<string, unknown>;
    const type = frame['type'];

    // Unauthenticated state: only accept one initial `auth` frame (authInFlight closes the concurrent-auth race).
    if (conn.claims === undefined) {
      if (conn.authInFlight) {
        conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'UNAUTHENTICATED');
        return;
      }
      if (type !== 'auth') {
        conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'UNAUTHENTICATED');
        return;
      }
      conn.authInFlight = true;
      await this.authenticate(conn, frame['token']);
      return;
    }

    if (!conn.limiter.allow(this.now())) {
      conn.ws.close(WS_CLOSE_RATE_LIMITED, 'RATE_LIMITED');
      return;
    }

    const claims = conn.claims;

    switch (type) {
      case 'auth.refresh': {
        const nextClaims = this.auth.verifyToken(frame['token']);
        if (nextClaims === undefined || nextClaims.accountId !== claims.accountId || nextClaims.deviceId !== claims.deviceId) {
          conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'UNAUTHENTICATED');
          return;
        }
        if (await this.auth.isDeviceRevoked(nextClaims.deviceId)) {
          this.sendJson(conn, { type: 'auth.revoked', reason: 'DEVICE_REVOKED' });
          conn.ws.close(WS_CLOSE_UNAUTHORIZED, 'DEVICE_REVOKED');
          return;
        }
        conn.claims = nextClaims;
        this.scheduleExpiry(conn, nextClaims);
        this.sendJson(conn, {
          type: 'auth.ok',
          accountId: nextClaims.accountId,
          deviceId: nextClaims.deviceId,
          expiresAt: nextClaims.exp,
        });
        return;
      }

      case 'envelope.ack': {
        const envelopeIds = frame['envelopeIds'];
        if (!Array.isArray(envelopeIds) || envelopeIds.length === 0 || envelopeIds.length > MAX_ACK_IDS || !envelopeIds.every(isValidId)) {
          this.sendJson(conn, { type: 'error', code: 'INVALID_FRAME' });
          return;
        }
        try {
          const { deletedCount } = await this.subscriber.ackEnvelopes(claims.deviceId, envelopeIds);
          this.sendJson(conn, { type: 'envelope.ack.ok', envelopeIds, deletedCount });
        } catch {
          this.sendJson(conn, { type: 'error', code: 'ACK_FAILED' });
        }
        return;
      }

      case 'typing.send': {
        const conversationId = frame['conversationId'];
        const recipientDeviceIds = frame['recipientDeviceIds'];
        const payload = frame['payload'];
        if (
          !isValidId(conversationId) ||
          !Array.isArray(recipientDeviceIds) ||
          recipientDeviceIds.length === 0 ||
          recipientDeviceIds.length > MAX_TYPING_RECIPIENTS ||
          !recipientDeviceIds.every(isValidId) ||
          !isValidBase64(payload, MAX_TYPING_PAYLOAD_BYTES)
        ) {
          this.sendJson(conn, { type: 'error', code: 'INVALID_FRAME' });
          return;
        }
        try {
          const authorizedDevices = await this.privacy.getPeerDeviceIds(claims.accountId);
          const sentAtMs = this.now();
          const uniqueTargets = [...new Set(recipientDeviceIds)].filter((d) => authorizedDevices.has(d));
          await Promise.all(
            uniqueTargets.map((recipientDeviceId) =>
              this.subscriber.publishTyping(recipientDeviceId, {
                conversationId,
                senderDeviceId: claims.deviceId,
                payload,
                sentAtMs,
              }),
            ),
          );
        } catch {
          // Ephemeral typing is best-effort; never fail the connection.
        }
        return;
      }

      case 'presence.subscribe': {
        const accountIds = frame['accountIds'];
        if (!Array.isArray(accountIds) || accountIds.length > MAX_PRESENCE_SUBS || !accountIds.every(isValidId)) {
          this.sendJson(conn, { type: 'error', code: 'INVALID_FRAME' });
          return;
        }
        await this.updatePresenceSubscriptions(conn, claims.accountId, [...new Set(accountIds)]);
        return;
      }

      default:
        this.sendJson(conn, { type: 'error', code: 'UNKNOWN_FRAME_TYPE' });
    }
  }

  private async updatePresenceSubscriptions(conn: ConnectionState, subscriberAccountId: string, requestedIds: string[]): Promise<void> {
    const requestedSet = new Set(requestedIds);

    // Unsubscribe removed targets.
    const toRemove: Array<{ channel: string; handler: ChannelHandler }> = [];
    for (const [accountId, handler] of [...conn.presenceHandlers.entries()]) {
      if (!requestedSet.has(accountId)) {
        conn.presenceHandlers.delete(accountId);
        toRemove.push({ channel: presenceChannel(accountId), handler });
      }
    }
    if (toRemove.length > 0) {
      await this.subscriber.unsubscribeMany(toRemove);
    }

    // Authorize & subscribe new targets.
    for (const targetAccountId of requestedIds) {
      if (conn.closed) return;
      if (conn.presenceHandlers.has(targetAccountId)) continue;

      let authorized = false;
      try {
        authorized = await this.privacy.isAuthorizedPeer(subscriberAccountId, targetAccountId);
      } catch {
        authorized = false;
      }
      if (!authorized || conn.closed) continue;

      const handler: ChannelHandler = (raw) => {
        if (conn.closed) return;
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          this.sendJson(conn, { type: 'presence.update', ...parsed });
        } catch {
          // Ignore malformed internal pub/sub message.
        }
      };
      conn.presenceHandlers.set(targetAccountId, handler);
      await this.subscriber.subscribe(presenceChannel(targetAccountId), handler);

      if (conn.closed) return;
      const snapshot = await this.presence.getPresence(targetAccountId);
      this.sendJson(conn, { type: 'presence.update', ...snapshot });
    }
  }

  private cleanup(conn: ConnectionState): Promise<void> {
    const done = this.release(conn).finally(() => this.cleanups.delete(done));
    this.cleanups.add(done);
    return done;
  }

  private async release(conn: ConnectionState): Promise<void> {
    if (conn.closed) return;
    conn.closed = true;
    this.connections.delete(conn);

    const ipCount = (this.ipConnections.get(conn.ip) ?? 1) - 1;
    if (ipCount <= 0) this.ipConnections.delete(conn.ip);
    else this.ipConnections.set(conn.ip, ipCount);

    if (conn.authTimer !== undefined) {
      clearTimeout(conn.authTimer);
      conn.authTimer = undefined;
    }
    if (conn.expiryTimer !== undefined) {
      clearTimeout(conn.expiryTimer);
      conn.expiryTimer = undefined;
    }

    const claims = conn.claims;
    if (claims !== undefined) {
      const devCount = (this.deviceConnections.get(claims.deviceId) ?? 1) - 1;
      if (devCount <= 0) this.deviceConnections.delete(claims.deviceId);
      else this.deviceConnections.set(claims.deviceId, devCount);
    }

    const unsubEntries: Array<{ channel: string; handler: ChannelHandler }> = [];
    if (claims !== undefined && conn.mailboxHandler !== undefined) {
      unsubEntries.push({ channel: mailboxChannel(claims.deviceId), handler: conn.mailboxHandler });
    }
    if (claims !== undefined && conn.typingHandler !== undefined) {
      unsubEntries.push({ channel: typingChannel(claims.deviceId), handler: conn.typingHandler });
    }
    if (claims !== undefined && conn.callHandler !== undefined) {
      unsubEntries.push({ channel: callChannel(claims.deviceId), handler: conn.callHandler });
    }
    if (claims !== undefined && conn.deviceHandler !== undefined) {
      unsubEntries.push({ channel: deviceChannel(claims.deviceId), handler: conn.deviceHandler });
    }
    if (claims !== undefined && conn.revokedHandler !== undefined) {
      unsubEntries.push({ channel: revokedChannel(claims.deviceId), handler: conn.revokedHandler });
    }
    for (const [accountId, handler] of conn.presenceHandlers.entries()) {
      unsubEntries.push({ channel: presenceChannel(accountId), handler });
    }
    conn.presenceHandlers.clear();

    if (unsubEntries.length > 0) {
      await this.subscriber.unsubscribeMany(unsubEntries).catch(() => undefined);
    }

    if (claims !== undefined) {
      await this.presence.onDisconnect(claims.accountId, conn.id).catch(() => undefined);
    }
  }

  /**
   * Runs before the HTTP server closes: that waits for every open socket, WebSockets included, so closing them any later
   * would never happen.
   */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (this.httpServer !== undefined && this.upgradeHandler !== undefined) {
      this.httpServer.off('upgrade', this.upgradeHandler);
    }
    for (const conn of [...this.connections]) {
      conn.ws.close(1001, 'SHUTDOWN');
      void this.cleanup(conn);
    }
    // Repeats until the HTTP server has closed: a half-sent request that arrives meanwhile would keep it open too.
    const dropOpen = setInterval(() => {
      for (const ws of this.wss.clients) ws.terminate();
      this.httpServer?.closeAllConnections();
    }, SHUTDOWN_GRACE_MS);
    dropOpen.unref();
    this.httpServer?.once('close', () => clearInterval(dropOpen));

    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    // Also those of clients that left just before: Valkey is closed right after this.
    await settleWithin(Promise.all(this.cleanups), RELEASE_GRACE_MS);
  }
}
