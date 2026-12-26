import { EventEmitter } from 'node:events';
import http from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { DeliverySubscriber } from '../delivery/subscriber';
import { PresenceService } from '../presence/presence.service';
import type { PrivacyService } from '../presence/privacy.service';
import { WsAuthService } from './auth';
import { RealtimeGateway, WS_CLOSE_RATE_LIMITED } from './gateway';
import { TokenBucket } from './rate-limit';

function makeKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

class FakeValkey extends EventEmitter {
  subscribeCalls: string[][] = [];
  unsubscribeCalls: string[][] = [];
  revoked = new Set<string>();
  online = new Map<string, Set<string>>();
  subDelayMs = 0;

  async subscribe(...channels: string[]): Promise<number> {
    this.subscribeCalls.push(channels);
    if (this.subDelayMs > 0) await new Promise((r) => setTimeout(r, this.subDelayMs));
    return channels.length;
  }

  async unsubscribe(...channels: string[]): Promise<number> {
    this.unsubscribeCalls.push(channels);
    return channels.length;
  }

  async exists(key: string): Promise<number> {
    if (this.subDelayMs > 0) await new Promise((r) => setTimeout(r, this.subDelayMs));
    return this.revoked.has(key) ? 1 : 0;
  }

  pipeline() {
    const ops: Array<() => void> = [];
    const chain = {
      sadd: (key: string, member: string) => {
        ops.push(() => {
          const s = this.online.get(key) ?? new Set<string>();
          s.add(member);
          this.online.set(key, s);
        });
        return chain;
      },
      expire: () => chain,
      exec: async () => {
        for (const op of ops) op();
        return [];
      },
    };
    return chain;
  }

  async srem(key: string, member: string): Promise<number> {
    return this.online.get(key)?.delete(member) ? 1 : 0;
  }

  async scard(key: string): Promise<number> {
    return this.online.get(key)?.size ?? 0;
  }

  async set(): Promise<'OK'> {
    return 'OK';
  }

  async publish(): Promise<number> {
    return 1;
  }
}

describe('TokenBucket', () => {
  it('allows burst then throttles until refilled', () => {
    const b = new TokenBucket(10, 2, 1000);
    expect(b.allow(1000)).toBe(true);
    expect(b.allow(1000)).toBe(true);
    expect(b.allow(1000)).toBe(false);
    expect(b.allow(1100)).toBe(true);
  });
});

describe('DeliverySubscriber batching & concurrency', () => {
  it('batches subscribeMany into a single Valkey SUBSCRIBE and awaits concurrent subscribes', async () => {
    const pub = new FakeValkey();
    const sub = new FakeValkey();
    sub.subDelayMs = 20;
    const subscriber = new DeliverySubscriber(pub as unknown as Valkey, sub as unknown as Valkey, {} as never);

    let firstResolved = false;
    const h1 = vi.fn();
    const h2 = vi.fn();
    const p1 = subscriber
      .subscribeMany([
        { channel: 'mailbox:d1', handler: h1 },
        { channel: 'typing:d1', handler: h1 },
        { channel: 'call:d1', handler: h1 },
        { channel: 'device:d1', handler: h1 },
        { channel: 'revoked:d1', handler: h1 },
      ])
      .then(() => {
        firstResolved = true;
      });
    const p2 = subscriber.subscribe('mailbox:d1', h2).then(() => {
      expect(firstResolved).toBe(true);
    });

    await Promise.all([p1, p2]);
    expect(sub.subscribeCalls).toEqual([['mailbox:d1', 'typing:d1', 'call:d1', 'device:d1', 'revoked:d1']]);

    await subscriber.unsubscribeMany([
      { channel: 'mailbox:d1', handler: h1 },
      { channel: 'typing:d1', handler: h1 },
      { channel: 'call:d1', handler: h1 },
      { channel: 'device:d1', handler: h1 },
      { channel: 'revoked:d1', handler: h1 },
    ]);
    // mailbox:d1 still has h2 so only the 4 empty channels are unsubscribed in a single batch.
    expect(sub.unsubscribeCalls).toEqual([['typing:d1', 'call:d1', 'device:d1', 'revoked:d1']]);
  });
});

describe('DeliverySubscriber when SUBSCRIBE fails', () => {
  function pendingSubscribe() {
    const sub = new FakeValkey();
    const settle: Array<{ ok(): void; fail(): void }> = [];
    sub.subscribe = (...channels: string[]) => {
      sub.subscribeCalls.push(channels);
      return new Promise<number>((resolve, reject) => {
        settle.push({ ok: () => resolve(channels.length), fail: () => reject(new Error('down')) });
      });
    };
    return { sub, settle, subscriber: new DeliverySubscriber(sub as unknown as Valkey, sub as unknown as Valkey, {} as never) };
  }

  it('subscribes again after a failure that two connections were waiting for', async () => {
    const { sub, settle, subscriber } = pendingSubscribe();
    const first = subscriber.subscribe('mailbox:d1', vi.fn());
    const second = subscriber.subscribe('mailbox:d1', vi.fn());
    settle[0]!.fail();
    await expect(first).rejects.toThrow('down');
    await expect(second).rejects.toThrow('down');

    const handler = vi.fn();
    const third = subscriber.subscribe('mailbox:d1', handler);
    expect(sub.subscribeCalls).toHaveLength(2);
    settle[1]!.ok();
    await third;
    sub.emit('message', 'mailbox:d1', 'hello');
    expect(handler).toHaveBeenCalledWith('hello');
  });

  it('subscribes all channels again when the connection is ready, and retries when that fails', async () => {
    vi.useFakeTimers();
    try {
      const sub = new FakeValkey();
      const subscriber = new DeliverySubscriber(sub as unknown as Valkey, sub as unknown as Valkey, {} as never);
      await subscriber.subscribeMany([
        { channel: 'mailbox:d1', handler: vi.fn() },
        { channel: 'revoked:d1', handler: vi.fn() },
      ]);
      const subscribe = vi.spyOn(sub, 'subscribe').mockRejectedValueOnce(new Error('down'));
      sub.emit('ready');
      await vi.advanceTimersByTimeAsync(0);
      expect(subscribe.mock.calls).toEqual([['mailbox:d1', 'revoked:d1']]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(subscribe).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(subscribe).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('subscribes every channel again when there are more than one batch', async () => {
    const sub = new FakeValkey();
    const subscriber = new DeliverySubscriber(sub as unknown as Valkey, sub as unknown as Valkey, {} as never);
    const channels = Array.from({ length: 2_500 }, (_, i) => `mailbox:d${i}`);
    await subscriber.subscribeMany(channels.map((channel) => ({ channel, handler: vi.fn() })));
    sub.subscribeCalls = [];
    sub.emit('ready');
    expect(sub.subscribeCalls.map((c) => c.length)).toEqual([1_000, 1_000, 500]);
    expect(sub.subscribeCalls.flat()).toEqual(channels);
  });

  it('a late failure does not remove a newer subscription to the same channel', async () => {
    const { sub, settle, subscriber } = pendingSubscribe();
    const gone = vi.fn();
    const first = subscriber.subscribe('mailbox:d1', gone);
    await subscriber.unsubscribe('mailbox:d1', gone);
    const handler = vi.fn();
    const second = subscriber.subscribe('mailbox:d1', handler);
    settle[1]!.ok();
    await second;
    settle[0]!.fail();
    await expect(first).rejects.toThrow('down');
    sub.emit('message', 'mailbox:d1', 'hello');
    expect(handler).toHaveBeenCalledWith('hello');
  });
});

describe('RealtimeGateway M10 security & hot-path hardening', () => {
  const keys = makeKeys();
  const sign = createAccessTokenSigner({ kid: 'k1', privateKeyPem: keys.privateKeyPem });
  let server: http.Server | undefined;
  let gateway: RealtimeGateway | undefined;
  let openSockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of openSockets) {
      if (s.readyState === WebSocket.OPEN || s.readyState === WebSocket.CONNECTING) s.terminate();
    }
    openSockets = [];
    if (gateway !== undefined) {
      await gateway.beforeApplicationShutdown();
      gateway = undefined;
    }
    if (server !== undefined) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  async function boot(overrides: Partial<ConstructorParameters<typeof RealtimeGateway>[0]> = {}) {
    const valkey = new FakeValkey();
    const config = {
      valkeyUrl: 'redis://127.0.0.1:6379',
      messagingGrpcAddress: '127.0.0.1:4204',
      sessionPublicKeys: { k1: keys.publicKeyPem },
      heartbeatIntervalMs: 0,
      ...overrides,
    };
    const auth = new WsAuthService(config, valkey as unknown as Valkey);
    const subscriber = new DeliverySubscriber(valkey as unknown as Valkey, valkey as unknown as Valkey, {} as never);
    const privacy = {
      getSettings: vi.fn(async () => ({ presence: 'nobody' as const })),
      getPeerDeviceIds: vi.fn(async () => new Set<string>()),
      isAuthorizedPeer: vi.fn(async () => false),
    } as unknown as PrivacyService;
    const presence = new PresenceService(valkey as unknown as Valkey, privacy, config);
    gateway = new RealtimeGateway(config, auth, subscriber, presence, privacy);
    server = http.createServer();
    gateway.attach(server);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
    return { port, valkey };
  }

  function connect(port: number, headers?: Record<string, string>): WebSocket {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/ws`, headers ? { headers } : undefined);
    openSockets.push(ws);
    return ws;
  }

  it('rejects disallowed Origin on upgrade with 403 and enforces per-IP cap with 429', async () => {
    const { port } = await boot({ allowedOrigins: ['https://app.wisetalk.ua'], maxConnectionsPerIp: 1 });
    const badOrigin = connect(port, { Origin: 'https://evil.example' });
    const badErr = await new Promise<Error>((resolve) => badOrigin.once('error', resolve));
    expect(badErr.message).toMatch(/403/);

    const { token } = sign({ accountId: 'acc-1', deviceId: 'dev-1' });
    const ws1 = connect(port, { Authorization: `Bearer ${token}`, Origin: 'https://app.wisetalk.ua' });
    await new Promise<void>((resolve) => ws1.once('open', resolve));

    const ws2 = connect(port, { Authorization: `Bearer ${token}`, Origin: 'https://app.wisetalk.ua' });
    const capErr = await new Promise<Error>((resolve) => ws2.once('error', resolve));
    expect(capErr.message).toMatch(/429/);
  });

  it('tracks per-IP caps using trusted X-Forwarded-For hop when trustProxyHops > 0', async () => {
    const { port } = await boot({ maxConnectionsPerIp: 1, trustProxyHops: 1 });
    const t1 = sign({ accountId: 'acc-1', deviceId: 'dev-1' }).token;
    const t2 = sign({ accountId: 'acc-2', deviceId: 'dev-2' }).token;

    const ws1 = connect(port, { Authorization: `Bearer ${t1}`, 'X-Forwarded-For': '198.51.100.1' });
    await new Promise<void>((resolve) => ws1.once('open', resolve));

    // Different client IP behind the same reverse proxy is allowed.
    const ws2 = connect(port, { Authorization: `Bearer ${t2}`, 'X-Forwarded-For': '198.51.100.2' });
    await new Promise<void>((resolve) => ws2.once('open', resolve));

    // Same forwarded IP hits maxConnectionsPerIp=1 -> 429.
    const ws3 = connect(port, { Authorization: `Bearer ${t1}`, 'X-Forwarded-For': '198.51.100.1' });
    const err = await new Promise<Error>((resolve) => ws3.once('error', resolve));
    expect(err.message).toMatch(/429/);
  });

  it('enforces per-device cap, frame rate limit (4429), and single-batch subscribe', async () => {
    const { port, valkey } = await boot({ maxConnectionsPerDevice: 1, frameRateLimitPerSec: 1, frameRateBurst: 2 });
    const { token } = sign({ accountId: 'acc-1', deviceId: 'dev-1' });
    const ws1 = connect(port, { Authorization: `Bearer ${token}` });
    const authOk = await new Promise<string>((resolve) => ws1.once('message', (d) => resolve(d.toString())));
    expect(JSON.parse(authOk)).toMatchObject({ type: 'auth.ok', deviceId: 'dev-1' });
    expect(valkey.subscribeCalls).toHaveLength(1);
    expect(valkey.subscribeCalls[0]).toHaveLength(5);

    // Second socket for same device closes with 4429.
    const ws2 = connect(port, { Authorization: `Bearer ${token}` });
    const close2 = await new Promise<number>((resolve) => ws2.once('close', (code) => resolve(code)));
    expect(close2).toBe(WS_CLOSE_RATE_LIMITED);

    // Flood frames past burst=2 -> closes with 4429.
    const close1Promise = new Promise<number>((resolve) => ws1.once('close', (code) => resolve(code)));
    ws1.send(JSON.stringify({ type: 'unknown' }));
    ws1.send(JSON.stringify({ type: 'unknown' }));
    ws1.send(JSON.stringify({ type: 'unknown' }));
    expect(await close1Promise).toBe(WS_CLOSE_RATE_LIMITED);
  });

  it('closes duplicate concurrent in-band auth frames without double-subscribing', async () => {
    const { port, valkey } = await boot();
    valkey.subDelayMs = 25;
    const { token } = sign({ accountId: 'acc-2', deviceId: 'dev-2' });
    const ws = connect(port);
    await new Promise<void>((resolve) => ws.once('open', resolve));

    const closePromise = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    ws.send(JSON.stringify({ type: 'auth', token }));
    ws.send(JSON.stringify({ type: 'auth', token }));
    expect(await closePromise).toBe(4401);
    expect(valkey.subscribeCalls.length).toBeLessThanOrEqual(1);
  });

  it('delivers mailbox envelopes via fast-path JSON wrapping without corrupting payload', async () => {
    const { port, valkey } = await boot();
    const { token } = sign({ accountId: 'acc-3', deviceId: 'dev-3' });
    const ws = connect(port, { Authorization: `Bearer ${token}` });
    await new Promise<void>((resolve) => ws.once('message', () => resolve()));

    const deliverPromise = new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
    valkey.emit('message', 'mailbox:dev-3', JSON.stringify({ envelopeId: 'env-1', seq: 7, payload: 'AAAA' }));
    expect(JSON.parse(await deliverPromise)).toEqual({
      type: 'envelope.deliver',
      envelopeId: 'env-1',
      seq: 7,
      payload: 'AAAA',
    });
  });
});
