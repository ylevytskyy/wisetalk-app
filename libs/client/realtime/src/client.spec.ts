import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseServerFrame,
  RealtimeClient,
  WS_CLOSE_UNAUTHORIZED,
  type WebSocketLike,
} from './index';

class MockWebSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly sent: unknown[] = [];

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(frame: object | string): void {
    const data = typeof frame === 'string' ? frame : JSON.stringify(frame);
    this.onmessage?.({ data });
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

describe('parseServerFrame', () => {
  it('parses valid server frames and rejects malformed payloads', () => {
    expect(parseServerFrame('not-json')).toBeNull();
    expect(parseServerFrame('[]')).toBeNull();
    expect(parseServerFrame(JSON.stringify({ type: 'unknown' }))).toBeNull();
    expect(
      parseServerFrame(JSON.stringify({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-1', expiresAt: 1_900_000_000 })),
    ).toEqual({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-1', expiresAt: 1_900_000_000 });
    expect(
      parseServerFrame(JSON.stringify({ type: 'presence.update', accountId: 'acc-2', status: 'offline', lastSeen: 1200 })),
    ).toEqual({ type: 'presence.update', accountId: 'acc-2', status: 'offline', lastSeen: 1200 });
    expect(parseServerFrame(JSON.stringify({ type: 'error', code: 'INVALID_FRAME' }))).toEqual({
      type: 'error',
      code: 'INVALID_FRAME',
    });
  });
});

describe('RealtimeClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('authenticates in-band, dispatches frames, and sends ack/typing/presence', async () => {
    const sockets: MockWebSocket[] = [];
    const onConnected = vi.fn();
    const onEnvelope = vi.fn();
    const onTyping = vi.fn();
    const onPresence = vi.fn();
    const onEnvelopeAckOk = vi.fn();

    const client = new RealtimeClient({
      url: 'ws://127.0.0.1:4205/v1/ws',
      getAccessToken: async () => 'jwt-1',
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      now: () => 1_000_000,
      handlers: { onConnected, onEnvelope, onTyping, onPresence, onEnvelopeAckOk },
    });

    client.connect();
    expect(client.getState()).toBe('connecting');
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(0);

    expect(sockets[0].sent).toEqual([{ type: 'auth', token: 'jwt-1' }]);
    expect(client.getState()).toBe('authenticating');

    sockets[0].receive({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-1', expiresAt: 1_900 });
    expect(client.getState()).toBe('connected');
    expect(onConnected).toHaveBeenCalledWith({
      accountId: 'acc-1',
      deviceId: 'dev-1',
      expiresAt: 1_900,
      isReconnect: false,
    });

    expect(client.ackEnvelopes(['env-1'])).toBe(true);
    expect(client.sendTyping('conv-1', ['dev-2'], 'AQID')).toBe(true);
    expect(client.subscribePresence(['acc-2', 'acc-2'])).toBe(true);
    expect(sockets[0].sent.slice(1)).toEqual([
      { type: 'envelope.ack', envelopeIds: ['env-1'] },
      { type: 'typing.send', conversationId: 'conv-1', recipientDeviceIds: ['dev-2'], payload: 'AQID' },
      { type: 'presence.subscribe', accountIds: ['acc-2'] },
    ]);

    sockets[0].receive({
      type: 'envelope.deliver',
      seq: 1,
      envelopeId: 'env-1',
      conversationId: 'conv-1',
      senderDeviceId: 'dev-2',
      kind: 'application',
      payload: 'AQID',
      createdAtMs: 1000,
      expiresAtMs: 2000,
    });
    sockets[0].receive({ type: 'envelope.ack.ok', envelopeIds: ['env-1'], deletedCount: 1 });
    sockets[0].receive({ type: 'typing.deliver', conversationId: 'conv-1', senderDeviceId: 'dev-2', payload: 'BAUG', sentAtMs: 1100 });
    sockets[0].receive({ type: 'presence.update', accountId: 'acc-2', status: 'online' });

    expect(onEnvelope).toHaveBeenCalledTimes(1);
    expect(onEnvelopeAckOk).toHaveBeenCalledTimes(1);
    expect(onTyping).toHaveBeenCalledTimes(1);
    expect(onPresence).toHaveBeenCalledWith({ type: 'presence.update', accountId: 'acc-2', status: 'online' });

    client.disconnect();
    expect(client.getState()).toBe('disconnected');
  });

  it('proactively sends auth.refresh before token expiry', async () => {
    const sockets: MockWebSocket[] = [];
    const refreshAccessToken = vi.fn(async () => 'jwt-refreshed');
    let nowMs = 1_000_000;

    const client = new RealtimeClient({
      url: 'ws://127.0.0.1:4205/v1/ws',
      getAccessToken: async () => 'jwt-initial',
      refreshAccessToken,
      refreshLeadMs: 60_000,
      now: () => nowMs,
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
    });

    client.connect();
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(0);
    // Expires in 120s -> refresh scheduled at 60s
    sockets[0].receive({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-1', expiresAt: 1_120 });

    await vi.advanceTimersByTimeAsync(59_000);
    expect(refreshAccessToken).not.toHaveBeenCalled();

    nowMs = 1_060_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(sockets[0].sent).toContainEqual({ type: 'auth.refresh', token: 'jwt-refreshed' });

    client.disconnect();
  });

  it('reconnects with backoff on close, forces token refresh on 4401, and re-subscribes presence', async () => {
    const sockets: MockWebSocket[] = [];
    const getAccessToken = vi.fn(async () => 'jwt-old');
    const refreshAccessToken = vi.fn(async () => 'jwt-fresh');
    const onConnected = vi.fn();

    const client = new RealtimeClient({
      url: 'ws://127.0.0.1:4205/v1/ws',
      getAccessToken,
      refreshAccessToken,
      reconnectBaseMs: 200,
      reconnectMaxMs: 2000,
      now: () => 1_000_000,
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      handlers: { onConnected },
    });

    client.connect();
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].receive({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-1', expiresAt: 2_000 });
    client.subscribePresence(['acc-peer']);

    // Server closes with 4401 TOKEN_EXPIRED
    sockets[0].close(WS_CLOSE_UNAUTHORIZED, 'TOKEN_EXPIRED');
    expect(client.getState()).toBe('disconnected');

    await vi.advanceTimersByTimeAsync(200);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    await vi.advanceTimersByTimeAsync(0);

    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(sockets[1].sent[0]).toEqual({ type: 'auth', token: 'jwt-fresh' });

    sockets[1].receive({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-1', expiresAt: 3_000 });
    expect(sockets[1].sent[1]).toEqual({ type: 'presence.subscribe', accountIds: ['acc-peer'] });
    expect(onConnected).toHaveBeenLastCalledWith({
      accountId: 'acc-1',
      deviceId: 'dev-1',
      expiresAt: 3_000,
      isReconnect: true,
    });

    client.disconnect();
  });

  it('parses call.* server frames and dispatches them via additive addCallListener without clobbering setHandlers', async () => {
    const invite = {
      type: 'call.invite' as const,
      callId: 'call-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-caller',
      callerAccountId: 'acc-caller',
      callType: 'video' as const,
      roomName: 'wt-call-call-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-jwt',
      mlsEpoch: 2,
      expiresAtMs: 1_900_000_000_000,
    };
    const ringing = { type: 'call.ringing' as const, callId: 'call-1', calleeDeviceId: 'dev-callee' };
    const accepted = { type: 'call.accepted' as const, callId: 'call-1', calleeDeviceId: 'dev-callee', calleeAccountId: 'acc-callee' };
    const ended = { type: 'call.ended' as const, callId: 'call-1', reason: 'missed' as const };

    expect(parseServerFrame(JSON.stringify(invite))).toEqual(invite);
    expect(parseServerFrame(JSON.stringify(ringing))).toEqual(ringing);
    expect(parseServerFrame(JSON.stringify(accepted))).toEqual(accepted);
    expect(parseServerFrame(JSON.stringify(ended))).toEqual(ended);
    expect(parseServerFrame(JSON.stringify({ type: 'call.ended', callId: 'call-1', reason: 'bogus' }))).toBeNull();

    const sockets: MockWebSocket[] = [];
    const onEnvelope = vi.fn();
    const callListener1 = vi.fn();
    const callListener2 = vi.fn();

    const client = new RealtimeClient({
      url: 'ws://127.0.0.1:4205/v1/ws',
      getAccessToken: async () => 'jwt-1',
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      now: () => 1_000_000,
    });

    const unsub1 = client.addCallListener(callListener1);
    client.addCallListener(callListener2);
    // Calling setHandlers (as ChatEngine does) must not clobber call listeners.
    client.setHandlers({ onEnvelope });

    client.connect();
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].receive({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-1', expiresAt: 2_000 });

    sockets[0].receive(invite);
    sockets[0].receive(ringing);
    sockets[0].receive(accepted);
    expect(callListener1).toHaveBeenCalledTimes(3);
    expect(callListener2).toHaveBeenCalledTimes(3);
    expect(callListener1).toHaveBeenNthCalledWith(1, invite);

    unsub1();
    sockets[0].receive(ended);
    expect(callListener1).toHaveBeenCalledTimes(3);
    expect(callListener2).toHaveBeenCalledTimes(4);
    expect(callListener2).toHaveBeenLastCalledWith(ended);

    client.disconnect();
  });

  it('parses auth.revoked and device.* frames and rejects malformed variants', () => {
    expect(parseServerFrame(JSON.stringify({ type: 'auth.revoked', reason: 'DEVICE_REVOKED' }))).toEqual({
      type: 'auth.revoked',
      reason: 'DEVICE_REVOKED',
    });
    expect(parseServerFrame(JSON.stringify({ type: 'auth.revoked', reason: '' }))).toBeNull();
    expect(parseServerFrame(JSON.stringify({ type: 'device.linked', deviceId: 'dev-2', slot: 1, name: 'Chrome' }))).toEqual({
      type: 'device.linked',
      deviceId: 'dev-2',
      slot: 1,
      name: 'Chrome',
    });
    expect(
      parseServerFrame(JSON.stringify({ type: 'device.history_ready', sessionId: 's-1', primaryDeviceId: 'dev-0' })),
    ).toEqual({
      type: 'device.history_ready',
      sessionId: 's-1',
      primaryDeviceId: 'dev-0',
    });
    expect(parseServerFrame(JSON.stringify({ type: 'device.revoked', deviceId: 'dev-2' }))).toEqual({
      type: 'device.revoked',
      deviceId: 'dev-2',
    });
    expect(parseServerFrame(JSON.stringify({ type: 'device.revoked' }))).toBeNull();
  });

  it('dispatches device.* frames and suppresses reconnect loop after auth.revoked + 4401 close', async () => {
    const sockets: MockWebSocket[] = [];
    const deviceListener = vi.fn();
    const onAuthRevoked = vi.fn();
    const additiveRevoked = vi.fn();
    const onDisconnected = vi.fn();

    const client = new RealtimeClient({
      url: 'ws://127.0.0.1:4205/v1/ws',
      getAccessToken: async () => 'jwt-1',
      refreshAccessToken: async () => 'jwt-2',
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      now: () => 1_000_000,
      handlers: { onAuthRevoked, onDisconnected },
    });

    client.addDeviceListener(deviceListener);
    client.addAuthRevokedListener(additiveRevoked);

    client.connect();
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].receive({ type: 'auth.ok', accountId: 'acc-1', deviceId: 'dev-2', expiresAt: 2_000 });

    sockets[0].receive({ type: 'device.linked', deviceId: 'dev-3', slot: 2, name: 'iPad' });
    sockets[0].receive({ type: 'device.history_ready', sessionId: 's-1', primaryDeviceId: 'dev-0' });
    sockets[0].receive({ type: 'device.revoked', deviceId: 'dev-3' });
    expect(deviceListener).toHaveBeenCalledTimes(3);

    sockets[0].receive({ type: 'auth.revoked', reason: 'DEVICE_REVOKED' });
    expect(onAuthRevoked).toHaveBeenCalledWith({ type: 'auth.revoked', reason: 'DEVICE_REVOKED' });
    expect(additiveRevoked).toHaveBeenCalledWith({ type: 'auth.revoked', reason: 'DEVICE_REVOKED' });

    sockets[0].close(WS_CLOSE_UNAUTHORIZED, 'DEVICE_REVOKED');
    expect(onDisconnected).toHaveBeenCalledWith({
      code: WS_CLOSE_UNAUTHORIZED,
      reason: 'DEVICE_REVOKED',
      willReconnect: false,
    });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets).toHaveLength(1);
  });
});
