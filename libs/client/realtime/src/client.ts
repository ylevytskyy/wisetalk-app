import {
  parseServerFrame,
  WS_CLOSE_UNAUTHORIZED,
  type AuthOkFrame,
  type AuthRevokedFrame,
  type CallServerFrame,
  type ClientFrame,
  type DeviceServerFrame,
  type EnvelopeAckOkFrame,
  type EnvelopeDeliverFrame,
  type ErrorFrame,
  type PresenceUpdateFrame,
  type TypingDeliverFrame,
} from './protocol';

export type CallFrameListener = (frame: CallServerFrame) => void;
export type DeviceFrameListener = (frame: DeviceServerFrame) => void;
export type AuthRevokedListener = (frame: AuthRevokedFrame) => void;

export type RealtimeConnectionState = 'disconnected' | 'connecting' | 'authenticating' | 'connected';

/** Minimal browser/React Native/Node-compatible WebSocket interface. */
export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeClientHandlers {
  onConnected?: (info: { accountId: string; deviceId: string; expiresAt: number; isReconnect: boolean }) => void;
  onDisconnected?: (info: { code: number; reason: string; willReconnect: boolean }) => void;
  onEnvelope?: (frame: EnvelopeDeliverFrame) => void;
  onEnvelopeAckOk?: (frame: EnvelopeAckOkFrame) => void;
  onTyping?: (frame: TypingDeliverFrame) => void;
  onPresence?: (frame: PresenceUpdateFrame) => void;
  onAuthRevoked?: (frame: AuthRevokedFrame) => void;
  onError?: (frame: ErrorFrame) => void;
  onStateChange?: (state: RealtimeConnectionState) => void;
}

export interface RealtimeClientOptions {
  /** WebSocket endpoint URL, e.g. `wss://api.wisetalk.example/v1/ws`. */
  url: string;
  /** Returns the current Device access JWT. */
  getAccessToken: () => Promise<string>;
  /** Refreshes and returns a new Device access JWT (called proactively before expiry and on close 4401). */
  refreshAccessToken?: () => Promise<string>;
  /** Optional custom WebSocket factory (defaults to `globalThis.WebSocket`). */
  webSocketFactory?: (url: string) => WebSocketLike;
  /** How many ms before `expiresAt` to send `auth.refresh` (default 60s). */
  refreshLeadMs?: number;
  /** Base reconnect backoff in ms (default 500ms). */
  reconnectBaseMs?: number;
  /** Max reconnect backoff in ms (default 15s). */
  reconnectMaxMs?: number;
  /** Clock override for deterministic tests. */
  now?: () => number;
  /** Optional initial event handlers. */
  handlers?: RealtimeClientHandlers;
}

const WS_OPEN = 1;
const DEFAULT_REFRESH_LEAD_MS = 60_000;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 15_000;

function defaultWebSocketFactory(url: string): WebSocketLike {
  const WS = globalThis.WebSocket as unknown as new (url: string) => WebSocketLike;
  return new WS(url);
}

/**
 * WebSocket client for `apps/realtime` (`/v1/ws`).
 * Uses in-band `{ type: 'auth', token }` so both browser and React Native work without custom WS headers,
 * refreshes tokens proactively via `auth.refresh`, and reconnects with exponential backoff (refreshing on 4401).
 */
export class RealtimeClient {
  private readonly url: string;
  private readonly getAccessToken: () => Promise<string>;
  private readonly refreshAccessToken?: () => Promise<string>;
  private readonly webSocketFactory: (url: string) => WebSocketLike;
  private readonly refreshLeadMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly now: () => number;

  private handlers: RealtimeClientHandlers;
  private readonly callListeners = new Set<CallFrameListener>();
  private readonly deviceListeners = new Set<DeviceFrameListener>();
  private readonly authRevokedListeners = new Set<AuthRevokedListener>();
  private ws: WebSocketLike | null = null;
  private state: RealtimeConnectionState = 'disconnected';
  private closedByUser = false;
  private revoked = false;
  private hasConnectedOnce = false;
  private reconnectAttempt = 0;
  private forceRefreshOnNextConnect = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private subscribedPresenceIds: string[] = [];

  constructor(options: RealtimeClientOptions) {
    this.url = options.url;
    this.getAccessToken = options.getAccessToken;
    this.refreshAccessToken = options.refreshAccessToken;
    this.webSocketFactory = options.webSocketFactory ?? defaultWebSocketFactory;
    this.refreshLeadMs = options.refreshLeadMs ?? DEFAULT_REFRESH_LEAD_MS;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.now = options.now ?? Date.now;
    this.handlers = { ...(options.handlers ?? {}) };
  }

  setHandlers(handlers: RealtimeClientHandlers): void {
    this.handlers = { ...this.handlers, ...handlers };
  }

  /**
   * Registers an additive listener for server-sent `call.*` signaling frames.
   * Safe to combine with `setHandlers(...)` so `ChatEngine` and `CallEngine` share one WS connection.
   */
  addCallListener(listener: CallFrameListener): () => void {
    this.callListeners.add(listener);
    return () => {
      this.callListeners.delete(listener);
    };
  }

  /** Registers an additive listener for server-sent `device.*` frames (`device.linked`, `device.history_ready`, `device.revoked`). */
  addDeviceListener(listener: DeviceFrameListener): () => void {
    this.deviceListeners.add(listener);
    return () => {
      this.deviceListeners.delete(listener);
    };
  }

  /** Registers an additive listener for `auth.revoked` frames (fires before socket closes and suppresses reconnect). */
  addAuthRevokedListener(listener: AuthRevokedListener): () => void {
    this.authRevokedListeners.add(listener);
    return () => {
      this.authRevokedListeners.delete(listener);
    };
  }

  getState(): RealtimeConnectionState {
    return this.state;
  }

  connect(): void {
    this.closedByUser = false;
    this.revoked = false;
    if (this.ws !== null || this.state === 'connecting' || this.state === 'authenticating' || this.state === 'connected') {
      return;
    }
    this.clearReconnectTimer();
    this.openSocket();
  }

  disconnect(): void {
    this.closedByUser = true;
    this.clearReconnectTimer();
    this.clearRefreshTimer();
    const socket = this.ws;
    this.ws = null;
    if (socket !== null) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(1000, 'CLIENT_DISCONNECT');
      } catch {
        // Ignore close errors on already-closing sockets.
      }
    }
    this.setState('disconnected');
  }

  ackEnvelopes(envelopeIds: string[]): boolean {
    if (envelopeIds.length === 0) return true;
    return this.sendFrame({ type: 'envelope.ack', envelopeIds });
  }

  sendTyping(conversationId: string, recipientDeviceIds: string[], payload: string): boolean {
    if (recipientDeviceIds.length === 0) return false;
    return this.sendFrame({ type: 'typing.send', conversationId, recipientDeviceIds, payload });
  }

  subscribePresence(accountIds: string[]): boolean {
    this.subscribedPresenceIds = [...new Set(accountIds)];
    return this.sendFrame({ type: 'presence.subscribe', accountIds: this.subscribedPresenceIds });
  }

  private setState(next: RealtimeConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    this.handlers.onStateChange?.(next);
  }

  private sendFrame(frame: ClientFrame): boolean {
    if (this.ws === null || this.ws.readyState !== WS_OPEN || this.state !== 'connected') {
      return false;
    }
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private openSocket(): void {
    this.setState('connecting');
    const socket = this.webSocketFactory(this.url);
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket || this.closedByUser) return;
      this.setState('authenticating');
      void this.authenticate(socket);
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket || this.closedByUser) return;
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
      const frame = parseServerFrame(raw);
      if (frame === null) return;
      this.handleServerFrame(frame);
    };

    socket.onerror = () => {
      // Close event follows onerror and drives reconnect logic.
    };

    socket.onclose = (event) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.clearRefreshTimer();

      const code = typeof event?.code === 'number' ? event.code : 1006;
      const reason = typeof event?.reason === 'string' ? event.reason : '';
      const willReconnect = !this.closedByUser && !this.revoked;

      this.setState('disconnected');
      this.handlers.onDisconnected?.({ code, reason, willReconnect });

      if (willReconnect) {
        if (code === WS_CLOSE_UNAUTHORIZED) {
          this.forceRefreshOnNextConnect = true;
        }
        this.scheduleReconnect();
      }
    };
  }

  private async authenticate(socket: WebSocketLike): Promise<void> {
    try {
      const shouldRefresh = this.forceRefreshOnNextConnect && this.refreshAccessToken !== undefined;
      this.forceRefreshOnNextConnect = false;
      const token = shouldRefresh ? await this.refreshAccessToken!() : await this.getAccessToken();
      if (this.ws !== socket || this.closedByUser || socket.readyState !== WS_OPEN) return;
      socket.send(JSON.stringify({ type: 'auth', token } satisfies ClientFrame));
    } catch {
      if (this.ws === socket && !this.closedByUser) {
        try {
          socket.close(WS_CLOSE_UNAUTHORIZED, 'TOKEN_FETCH_FAILED');
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  private handleServerFrame(frame: ReturnType<typeof parseServerFrame>): void {
    if (frame === null) return;
    switch (frame.type) {
      case 'auth.ok':
        this.handleAuthOk(frame);
        return;
      case 'auth.revoked':
        this.revoked = true;
        this.clearReconnectTimer();
        this.clearRefreshTimer();
        this.handlers.onAuthRevoked?.(frame);
        for (const listener of [...this.authRevokedListeners]) {
          listener(frame);
        }
        return;
      case 'device.linked':
      case 'device.history_ready':
      case 'device.revoked':
        for (const listener of [...this.deviceListeners]) {
          listener(frame);
        }
        return;
      case 'envelope.deliver':
        this.handlers.onEnvelope?.(frame);
        return;
      case 'envelope.ack.ok':
        this.handlers.onEnvelopeAckOk?.(frame);
        return;
      case 'typing.deliver':
        this.handlers.onTyping?.(frame);
        return;
      case 'presence.update':
        this.handlers.onPresence?.(frame);
        return;
      case 'call.invite':
      case 'call.ringing':
      case 'call.accepted':
      case 'call.ended':
      case 'call.started':
      case 'call.participant_joined':
      case 'call.participant_left':
        for (const listener of [...this.callListeners]) {
          listener(frame);
        }
        return;
      case 'error':
        this.handlers.onError?.(frame);
        return;
    }
  }

  private handleAuthOk(frame: AuthOkFrame): void {
    const wasAuthenticating = this.state === 'authenticating';
    this.reconnectAttempt = 0;
    this.setState('connected');
    this.scheduleTokenRefresh(frame.expiresAt);

    if (wasAuthenticating) {
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      if (this.subscribedPresenceIds.length > 0) {
        this.sendFrame({ type: 'presence.subscribe', accountIds: this.subscribedPresenceIds });
      }
      this.handlers.onConnected?.({
        accountId: frame.accountId,
        deviceId: frame.deviceId,
        expiresAt: frame.expiresAt,
        isReconnect,
      });
    }
  }

  private scheduleTokenRefresh(expiresAtSec: number): void {
    this.clearRefreshTimer();
    const remainingMs = expiresAtSec * 1000 - this.now();
    if (remainingMs <= 0) return;

    const lead = Math.min(this.refreshLeadMs, Math.floor(remainingMs / 2));
    const delayMs = Math.max(10, remainingMs - lead);

    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.performInBandRefresh();
    }, delayMs);
  }

  private async performInBandRefresh(): Promise<void> {
    if (this.closedByUser || this.ws === null || this.state !== 'connected') return;
    const socket = this.ws;
    try {
      const token = this.refreshAccessToken !== undefined ? await this.refreshAccessToken() : await this.getAccessToken();
      if (this.ws !== socket || this.closedByUser || socket.readyState !== WS_OPEN) return;
      socket.send(JSON.stringify({ type: 'auth.refresh', token } satisfies ClientFrame));
    } catch {
      // If refresh fails, server will close with 4401 on expiry and reconnect will retry.
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = Math.min(this.reconnectBaseMs * 2 ** this.reconnectAttempt, this.reconnectMaxMs);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUser && this.ws === null) {
        this.openSocket();
      }
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearRefreshTimer(): void {
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }
}
