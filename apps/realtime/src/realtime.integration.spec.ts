import { generateKeyPairSync } from 'node:crypto';
import net from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  MessagingServiceService,
  type AckEnvelopesRequest,
  type ListConversationPeersRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcServerHost, signInternalToken, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner, createValkey, type Valkey } from '@wisetalk/server-kernel';
import { startValkey, type TestValkey } from '@wisetalk/server-testing';
import { createRealtime } from './realtime.app';
import { WS_CLOSE_UNAUTHORIZED } from './ws/auth';
import { REALTIME_VALKEY } from './realtime.config';
import { RealtimeGateway, WS_CLOSE_UNAVAILABLE } from './ws/gateway';
import { startCuttableProxy, type CuttableProxy } from './test-support/cuttable-proxy';
import { floorLastSeenBucket, LAST_SEEN_TTL_SECONDS, lastSeenKey, PresenceService } from './presence/presence.service';

const ALICE = '5b0f6c0e-0000-4000-8000-000000000001';
const ALICE_DEV = '5b0f6c0e-0000-4000-8000-000000000011';
const BOB = '5b0f6c0e-0000-4000-8000-000000000002';
const BOB_DEV = '5b0f6c0e-0000-4000-8000-000000000022';
const CAROL = '5b0f6c0e-0000-4000-8000-000000000003';
const CAROL_DEV = '5b0f6c0e-0000-4000-8000-000000000033';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({
  kid: 'sess-1',
  privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});

interface Frame {
  type: string;
  [key: string]: unknown;
}

class TestWsClient {
  readonly ws: WebSocket;
  private readonly queue: Frame[] = [];
  private readonly waiters: ((frame: Frame) => void)[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new WebSocket(url, headers ? { headers } : undefined);
    this.ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as Frame;
      const waiter = this.waiters.shift();
      if (waiter !== undefined) waiter(parsed);
      else this.queue.push(parsed);
    });
    this.closed = new Promise((resolve) => {
      this.ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
  }

  async open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', (err) => reject(err));
    });
  }

  send(frame: Frame): void {
    this.ws.send(JSON.stringify(frame));
  }

  async nextFrame(timeoutMs = 5_000): Promise<Frame> {
    if (this.queue.length > 0) return this.queue.shift()!;
    return await new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onFrame);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for WS frame'));
      }, timeoutMs);
      const onFrame = (frame: Frame) => {
        clearTimeout(timer);
        resolve(frame);
      };
      this.waiters.push(onFrame);
    });
  }

  async expectNoFrame(ms = 300): Promise<void> {
    if (this.queue.length > 0) {
      throw new Error(`Expected no frame, got ${JSON.stringify(this.queue[0])}`);
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onFrame);
        if (idx !== -1) this.waiters.splice(idx, 1);
        resolve();
      }, ms);
      const onFrame = (frame: Frame) => {
        clearTimeout(timer);
        reject(new Error(`Expected no frame, got ${JSON.stringify(frame)}`));
      };
      this.waiters.push(onFrame);
    });
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    this.ws.close();
    await this.closed;
  }
}

describe('realtime WebSocket gateway integration (Testcontainers Valkey + gRPC)', () => {
  let valkeyContainer: TestValkey;
  let pubValkey: Valkey;
  let app: INestApplication | undefined;
  let grpcHost: GrpcServerHost | undefined;
  let wsUrl: string;
  let httpUrl: string;
  const openClients: TestWsClient[] = [];

  let ackCalls: AckEnvelopesRequest[] = [];
  let peerMap: Record<string, { peerAccountIds: string[]; peerDevices: { accountId: string; deviceId: string }[] }> = {};
  let nowMs = 1_700_000_123_456;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'realtime',
      kid: 'rt-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'rt-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    valkeyContainer = await startValkey();
    pubValkey = createValkey(valkeyContainer.url);
  });

  afterAll(async () => {
    await pubValkey?.quit();
    await valkeyContainer?.stop();
  });

  afterEach(async () => {
    await Promise.all(openClients.splice(0).map((c) => c.close().catch(() => undefined)));
    await app?.close();
    app = undefined;
    await grpcHost?.stop();
    grpcHost = undefined;
    await pubValkey.flushall();
  });

  async function startStack(options: { authTimeoutMs?: number; valkeyUrl?: string } = {}): Promise<void> {
    ackCalls = [];
    nowMs = 1_700_000_123_456;
    peerMap = {
      [ALICE]: { peerAccountIds: [BOB], peerDevices: [{ accountId: BOB, deviceId: BOB_DEV }] },
      [BOB]: { peerAccountIds: [ALICE], peerDevices: [{ accountId: ALICE, deviceId: ALICE_DEV }] },
      [CAROL]: { peerAccountIds: [], peerDevices: [] },
    };

    grpcHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-messaging' });
    grpcHost.addService(MessagingServiceService, {
      ackEnvelopes: unary(async (req: AckEnvelopesRequest) => {
        ackCalls.push(req);
        return { deletedCount: req.envelopeIds.length };
      }),
      listConversationPeers: unary(async (req: ListConversationPeersRequest) => {
        return peerMap[req.accountId] ?? { peerAccountIds: [], peerDevices: [] };
      }),
    });
    const grpcPort = await grpcHost.start();

    app = await createRealtime(
      {
        valkeyUrl: options.valkeyUrl ?? valkeyContainer.url,
        messagingGrpcAddress: `127.0.0.1:${grpcPort}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
        authTimeoutMs: options.authTimeoutMs ?? 500,
        now: () => nowMs,
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    httpUrl = await app.getUrl();
    wsUrl = `${httpUrl.replace('http://', 'ws://')}/v1/ws`;
  }

  function track(client: TestWsClient): TestWsClient {
    openClients.push(client);
    return client;
  }

  it('delivers mailbox:<deviceId> envelopes over WS and forwards envelope.ack to svc-messaging (header auth)', async () => {
    await startStack();
    const { token } = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs);
    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${token}` }));
    const authOk = await alice.nextFrame();
    expect(authOk.type).toBe('auth.ok');
    expect(authOk.accountId).toBe(ALICE);
    expect(authOk.deviceId).toBe(ALICE_DEV);

    const payloadB64 = Buffer.from('opaque-mls-ciphertext').toString('base64');
    await pubValkey.publish(
      `mailbox:${ALICE_DEV}`,
      JSON.stringify({
        seq: 42,
        envelopeId: 'env-1',
        conversationId: 'conv-1',
        senderDeviceId: BOB_DEV,
        kind: 'application',
        payload: payloadB64,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + 86_400_000,
      }),
    );

    const delivered = await alice.nextFrame();
    expect(delivered).toEqual({
      type: 'envelope.deliver',
      seq: 42,
      envelopeId: 'env-1',
      conversationId: 'conv-1',
      senderDeviceId: BOB_DEV,
      kind: 'application',
      payload: payloadB64,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + 86_400_000,
    });

    alice.send({ type: 'envelope.ack', envelopeIds: ['env-1'] });
    const ackOk = await alice.nextFrame();
    expect(ackOk).toEqual({ type: 'envelope.ack.ok', envelopeIds: ['env-1'], deletedCount: 1 });
    expect(ackCalls).toEqual([{ deviceId: ALICE_DEV, envelopeIds: ['env-1'] }]);
  });

  it('supports browser in-band auth frame, rejects invalid/expired JWT with 4401, and extends connection via auth.refresh', async () => {
    await startStack({ authTimeoutMs: 300 });

    // 1. Invalid header token -> closed with 4401
    const badHeader = track(new TestWsClient(wsUrl, { authorization: 'Bearer not-a-jwt' }));
    expect((await badHeader.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    // 2. Expired token via in-band auth -> closed with 4401
    const expired = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs - 20 * 60_000).token;
    const badFrame = track(new TestWsClient(wsUrl));
    await badFrame.open();
    badFrame.send({ type: 'auth', token: expired });
    expect((await badFrame.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    // 2b. No auth frame within authTimeoutMs -> closed with 4401
    const silent = track(new TestWsClient(wsUrl));
    await silent.open();
    expect((await silent.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    // 3. Valid in-band auth + auth.refresh keeps subscription alive without dropping frames
    const first = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs);
    const alice = track(new TestWsClient(wsUrl));
    await alice.open();
    alice.send({ type: 'auth', token: first.token });
    expect((await alice.nextFrame()).type).toBe('auth.ok');

    // Refresh with newer token
    const refreshed = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs + 60_000);
    alice.send({ type: 'auth.refresh', token: refreshed.token });
    const refreshOk = await alice.nextFrame();
    expect(refreshOk).toEqual({
      type: 'auth.ok',
      accountId: ALICE,
      deviceId: ALICE_DEV,
      expiresAt: refreshed.expiresAt,
    });

    // Delivery still works cleanly after refresh
    await pubValkey.publish(
      `mailbox:${ALICE_DEV}`,
      JSON.stringify({
        seq: 43,
        envelopeId: 'env-after-refresh',
        conversationId: 'conv-1',
        senderDeviceId: BOB_DEV,
        kind: 'application',
        payload: Buffer.from('after-refresh').toString('base64'),
        createdAtMs: nowMs,
        expiresAtMs: nowMs + 86_400_000,
      }),
    );
    const delivered = await alice.nextFrame();
    expect(delivered.type).toBe('envelope.deliver');
    expect(delivered.envelopeId).toBe('env-after-refresh');

    // Mismatched identity on auth.refresh -> closed with 4401
    const bobToken = signer({ accountId: BOB, deviceId: BOB_DEV }, nowMs).token;
    alice.send({ type: 'auth.refresh', token: bobToken });
    expect((await alice.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    // 4. Token expiring mid-connection without auth.refresh -> closed with 4401
    const almostExpired = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs - 898_500).token;
    const expiring = track(new TestWsClient(wsUrl, { authorization: `Bearer ${almostExpired}` }));
    expect((await expiring.nextFrame()).type).toBe('auth.ok');
    const expiredClose = await expiring.closed;
    expect(expiredClose.code).toBe(WS_CLOSE_UNAUTHORIZED);
    expect(expiredClose.reason).toBe('TOKEN_EXPIRED');
  });

  it('routes ephemeral E2EE typing.send via Valkey typing:<deviceId> to online peer and drops when offline', async () => {
    await startStack();
    const aliceToken = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs).token;
    const bobToken = signer({ accountId: BOB, deviceId: BOB_DEV }, nowMs).token;

    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${aliceToken}` }));
    const bob = track(new TestWsClient(wsUrl, { authorization: `Bearer ${bobToken}` }));
    await alice.nextFrame();
    await bob.nextFrame();

    const typingCiphertext = Buffer.from('e2ee-typing-payload').toString('base64');
    alice.send({
      type: 'typing.send',
      conversationId: 'conv-1',
      recipientDeviceIds: [BOB_DEV],
      payload: typingCiphertext,
    });

    const delivered = await bob.nextFrame();
    expect(delivered).toEqual({
      type: 'typing.deliver',
      conversationId: 'conv-1',
      senderDeviceId: ALICE_DEV,
      payload: typingCiphertext,
      sentAtMs: nowMs,
    });
    // Never touches svc-messaging Mailbox
    expect(ackCalls).toEqual([]);

    // Offline peer: Bob disconnects, Alice sends typing -> dropped silently
    await bob.close();
    alice.send({
      type: 'typing.send',
      conversationId: 'conv-1',
      recipientDeviceIds: [BOB_DEV],
      payload: typingCiphertext,
    });
    await alice.expectNoFrame(150);
  });

  it('tracks presence (online + 5-min bucketed lastSeen), enforces peer authorization, and hides presence when privacy=nobody', async () => {
    await startStack();
    const aliceToken = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs).token;
    const bobToken = signer({ accountId: BOB, deviceId: BOB_DEV }, nowMs).token;
    const carolToken = signer({ accountId: CAROL, deviceId: CAROL_DEV }, nowMs).token;

    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${aliceToken}` }));
    const carol = track(new TestWsClient(wsUrl, { authorization: `Bearer ${carolToken}` }));
    await alice.nextFrame();
    await carol.nextFrame();

    // Both Alice (authorized) and Carol (unauthorized) subscribe to Bob
    alice.send({ type: 'presence.subscribe', accountIds: [BOB] });
    carol.send({ type: 'presence.subscribe', accountIds: [BOB] });

    // Alice receives initial offline snapshot; Carol receives nothing
    const initial = await alice.nextFrame();
    expect(initial).toEqual({ type: 'presence.update', accountId: BOB, status: 'offline' });
    await carol.expectNoFrame(200);

    // Bob connects -> Alice receives online; Carol receives nothing
    const bob = track(new TestWsClient(wsUrl, { authorization: `Bearer ${bobToken}` }));
    await bob.nextFrame();
    expect(await alice.nextFrame()).toEqual({ type: 'presence.update', accountId: BOB, status: 'online' });
    await carol.expectNoFrame(200);

    // Bob disconnects -> Alice receives 5-minute floor-bucketed lastSeen; Valkey key has ~30-day TTL
    await bob.close();
    const offline = await alice.nextFrame();
    const expectedBucket = floorLastSeenBucket(nowMs);
    expect(offline).toEqual({
      type: 'presence.update',
      accountId: BOB,
      status: 'offline',
      lastSeen: expectedBucket,
    });
    const ttl = await pubValkey.ttl(lastSeenKey(BOB));
    expect(ttl).toBeGreaterThan(LAST_SEEN_TTL_SECONDS - 60);
    expect(ttl).toBeLessThanOrEqual(LAST_SEEN_TTL_SECONDS);

    // Bob sets privacy presence='nobody' via internal privacy endpoint (called by edge PUT /v1/privacy/settings)
    const internalRes = await fetch(`${httpUrl}/internal/privacy/${BOB}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signInternalToken('realtime')}`,
      },
      body: JSON.stringify({ readReceipts: false, presence: 'nobody' }),
    });
    expect(internalRes.status).toBe(200);
    expect(await internalRes.json()).toEqual({ readReceipts: false, presence: 'nobody' });

    // Alice immediately receives hidden with NO lastSeen
    const hidden = await alice.nextFrame();
    expect(hidden).toEqual({ type: 'presence.update', accountId: BOB, status: 'hidden' });
    expect('lastSeen' in hidden).toBe(false);

    // If Bob reconnects while presence='nobody', Alice does NOT receive 'online'
    const bob2 = track(new TestWsClient(wsUrl, { authorization: `Bearer ${bobToken}` }));
    await bob2.nextFrame();
    await alice.expectNoFrame(200);
  });

  it('forwards call.invite, call.ringing, call.accepted, and call.ended from Valkey call:<deviceId> to the target device only', async () => {
    await startStack();
    const aliceToken = signer({ accountId: ALICE, deviceId: ALICE_DEV }).token;
    const bobToken = signer({ accountId: BOB, deviceId: BOB_DEV }).token;

    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${aliceToken}` }));
    const bob = track(new TestWsClient(wsUrl, { authorization: `Bearer ${bobToken}` }));
    await alice.nextFrame();
    await bob.nextFrame();

    const invite = {
      type: 'call.invite',
      callId: 'call-123',
      conversationId: 'conv-1',
      callerDeviceId: ALICE_DEV,
      callerAccountId: ALICE,
      callType: 'video',
      roomName: 'wt-call-call-123',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'ring-jwt',
      mlsEpoch: 1,
      expiresAtMs: nowMs + 45_000,
    };
    await pubValkey.publish(`call:${BOB_DEV}`, JSON.stringify(invite));
    expect(await bob.nextFrame()).toEqual(invite);
    await alice.expectNoFrame(150);

    const ringing = { type: 'call.ringing', callId: 'call-123', calleeDeviceId: BOB_DEV };
    await pubValkey.publish(`call:${ALICE_DEV}`, JSON.stringify(ringing));
    expect(await alice.nextFrame()).toEqual(ringing);

    const accepted = { type: 'call.accepted', callId: 'call-123', calleeDeviceId: BOB_DEV, calleeAccountId: BOB };
    await pubValkey.publish(`call:${ALICE_DEV}`, JSON.stringify(accepted));
    expect(await alice.nextFrame()).toEqual(accepted);

    const ended = { type: 'call.ended', callId: 'call-123', reason: 'completed' };
    await pubValkey.publish(`call:${BOB_DEV}`, JSON.stringify(ended));
    expect(await bob.nextFrame()).toEqual(ended);

    // Malformed / unknown call pub/sub messages are silently dropped.
    await pubValkey.publish(`call:${BOB_DEV}`, JSON.stringify({ type: 'evil.frame', callId: 'call-123' }));
    await bob.expectNoFrame(150);
  });

  it('supports WS frames up to 1 MiB (256 KiB+ group Welcome delivery & >128 KiB client frames), rejects >1 MiB, and preserves MAX_TYPING_RECIPIENTS=64', async () => {
    await startStack();
    const aliceToken = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs).token;
    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${aliceToken}` }));
    expect((await alice.nextFrame()).type).toBe('auth.ok');

    // 1. Outbound 256 KiB Welcome (~342 KiB base64 JSON frame) delivers cleanly over WS
    const largeWelcomeB64 = Buffer.alloc(256 * 1024, 0xab).toString('base64');
    await pubValkey.publish(
      `mailbox:${ALICE_DEV}`,
      JSON.stringify({
        seq: 99,
        envelopeId: 'env-large-welcome',
        conversationId: 'group-1',
        senderDeviceId: BOB_DEV,
        kind: 'welcome',
        payload: largeWelcomeB64,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + 86_400_000,
      }),
    );
    const delivered = await alice.nextFrame();
    expect(delivered.type).toBe('envelope.deliver');
    expect(delivered.envelopeId).toBe('env-large-welcome');
    expect(delivered.payload).toBe(largeWelcomeB64);

    // 2. MAX_TYPING_RECIPIENTS = 64 preserved: 65 recipients rejected with INVALID_FRAME
    const tooManyRecipients = Array.from({ length: 65 }, (_, i) => `dev-${i}`);
    alice.send({
      type: 'typing.send',
      conversationId: 'group-1',
      recipientDeviceIds: tooManyRecipients,
      payload: Buffer.from('typing').toString('base64'),
    });
    expect(await alice.nextFrame()).toEqual({ type: 'error', code: 'INVALID_FRAME' });

    // 3. Inbound client frame > 128 KiB and <= 1 MiB (e.g. 256 KiB) is accepted
    alice.send({
      type: 'envelope.ack',
      envelopeIds: ['env-large-welcome'],
      pad: 'x'.repeat(256 * 1024),
    });
    expect(await alice.nextFrame()).toEqual({
      type: 'envelope.ack.ok',
      envelopeIds: ['env-large-welcome'],
      deletedCount: 1,
    });

    // 4. Inbound client frame > 1 MiB is rejected by WS server with 1009 (Message Too Big)
    alice.send({
      type: 'envelope.ack',
      envelopeIds: ['env-too-big'],
      pad: 'x'.repeat(1024 * 1024 + 1024),
    });
    expect((await alice.closed).code).toBe(1009);
  });

  /** Sends an upgrade request with an arbitrary target line, which no WebSocket client would send, and returns the answer. */
  async function rawUpgrade(target: string, headers: string[] = []): Promise<string> {
    const { port } = new URL(httpUrl);
    return await new Promise((resolve, reject) => {
      const socket = net.connect(Number(port), '127.0.0.1');
      let answer = '';
      socket.setTimeout(3_000, () => socket.destroy(new Error('no answer')));
      socket.on('data', (chunk) => {
        answer += chunk.toString();
        if (answer.includes('\r\n\r\n')) socket.destroy();
      });
      socket.on('error', reject);
      socket.on('close', () => resolve(answer.split('\r\n')[0]!));
      socket.write(
        [
          `GET ${target} HTTP/1.1`,
          'Host: localhost',
          'Connection: Upgrade',
          'Upgrade: websocket',
          'Sec-WebSocket-Version: 13',
          `Sec-WebSocket-Key: ${Buffer.from('the sample nonce').toString('base64')}`,
          ...headers,
          '\r\n',
        ].join('\r\n'),
      );
    });
  }

  it.each(['//', 'http://', '//[', 'http://a:b/v1/ws'])('refuses an upgrade request for the unreadable address %s and keeps running', async (target) => {
    await startStack();
    const { token } = signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs);
    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${token}` }));
    expect((await alice.nextFrame()).type).toBe('auth.ok');

    expect(await rawUpgrade(target)).toBe('HTTP/1.1 400 Bad Request');

    alice.send({ type: 'no.such.frame' });
    expect(await alice.nextFrame()).toEqual({ type: 'error', code: 'UNKNOWN_FRAME_TYPE' });
    expect(await rawUpgrade('/other')).toBe('HTTP/1.1 404 Not Found');
    expect(await rawUpgrade('/v1/ws?x=1')).toBe('HTTP/1.1 101 Switching Protocols');
  });

  it('shuts down with connected clients, one of them silent, and marks them offline first', async () => {
    await startStack();
    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs).token}` }));
    expect((await alice.nextFrame()).type).toBe('auth.ok');
    const silent = track(new TestWsClient(wsUrl, { authorization: `Bearer ${signer({ accountId: BOB, deviceId: BOB_DEV }, nowMs).token}` }));
    expect((await silent.nextFrame()).type).toBe('auth.ok');
    silent.ws.pause();

    const stopping = app!.close();
    app = undefined;
    const tooLong = new Promise((resolve) => setTimeout(() => resolve('still running after 8 s'), 8_000));
    const outcome = await Promise.race([stopping.then(() => 'stopped'), tooLong]);
    silent.ws.terminate();
    expect(outcome).toBe('stopped');

    expect(await alice.closed).toEqual({ code: 1001, reason: 'SHUTDOWN' });
    for (const accountId of [ALICE, BOB]) {
      expect(await pubValkey.scard(`presence:online:${accountId}`)).toBe(0);
      expect(await pubValkey.get(lastSeenKey(accountId))).not.toBeNull();
    }
  });

  /** Resolves to whether the app stopped within 9 seconds. */
  async function stopApp(): Promise<string> {
    const stopping = app!.close();
    app = undefined;
    const tooLong = new Promise<string>((resolve) => setTimeout(() => resolve('still running after 9 s'), 9_000));
    return await Promise.race([stopping.then(() => 'stopped'), tooLong]);
  }

  it('shuts down while HTTP requests are only half sent, one of them started during the shutdown', async () => {
    await startStack();
    const { port } = new URL(httpUrl);
    const sockets: net.Socket[] = [];
    const sendHalf = async () => {
      const socket = net.connect(Number(port), '127.0.0.1');
      sockets.push(socket);
      socket.on('error', () => undefined);
      await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
      socket.write('GET /health HTTP/1.1\r\nHost: localhost\r\n');
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    await sendHalf();
    const gateway = app!.get(RealtimeGateway);
    const closeGateway = gateway.beforeApplicationShutdown.bind(gateway);
    gateway.beforeApplicationShutdown = async () => {
      await closeGateway();
      await sendHalf();
    };

    const outcome = await stopApp();
    for (const socket of sockets) socket.destroy();
    expect(outcome).toBe('stopped');
  });

  it('lets a request in progress finish on shutdown', async () => {
    await startStack();
    const valkey = app!.get<Valkey>(REALTIME_VALKEY);
    let begun = false;
    valkey.ping = (async () => {
      begun = true;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return 'PONG';
    }) as Valkey['ping'];
    const answer = fetch(`${httpUrl}/ready`);
    while (!begun) await new Promise((resolve) => setTimeout(resolve, 5));

    const stopped = stopApp();
    expect((await answer).status).toBe(200);
    expect(await stopped).toBe('stopped');
  });

  it('waits on shutdown for a client that left just before to be marked offline', async () => {
    await startStack();
    const alice = track(new TestWsClient(wsUrl, { authorization: `Bearer ${signer({ accountId: ALICE, deviceId: ALICE_DEV }, nowMs).token}` }));
    expect((await alice.nextFrame()).type).toBe('auth.ok');
    const presence = app!.get(PresenceService);
    const markOffline = presence.onDisconnect.bind(presence);
    let begun = false;
    presence.onDisconnect = async (...args) => {
      begun = true;
      await new Promise((resolve) => setTimeout(resolve, 500));
      await markOffline(...args);
    };

    await alice.close();
    while (!begun) await new Promise((resolve) => setTimeout(resolve, 5));
    await app!.close();
    app = undefined;

    expect(await pubValkey.scard(`presence:online:${ALICE}`)).toBe(0);
    expect(await pubValkey.get(lastSeenKey(ALICE))).not.toBeNull();
  });

  describe('while Valkey is away', () => {
    let proxy: CuttableProxy;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);

    beforeEach(async () => {
      unhandled.length = 0;
      process.on('unhandledRejection', onUnhandled);
      const url = new URL(valkeyContainer.url);
      proxy = await startCuttableProxy({ host: url.hostname, port: Number(url.port) });
      url.hostname = '127.0.0.1';
      url.port = String(proxy.port);
      await startStack({ valkeyUrl: url.toString(), authTimeoutMs: 5_000 });
    });

    afterEach(async () => {
      await proxy.restore();
      await Promise.all(openClients.splice(0).map((c) => c.close().catch(() => undefined)));
      await app?.close();
      app = undefined;
      await proxy.close();
      process.off('unhandledRejection', onUnhandled);
    });

    const tokenFor = (accountId: string, deviceId: string) => signer({ accountId, deviceId }, nowMs).token;

    async function connected(accountId: string, deviceId: string): Promise<TestWsClient> {
      const client = track(new TestWsClient(wsUrl, { authorization: `Bearer ${tokenFor(accountId, deviceId)}` }));
      expect((await client.nextFrame()).type).toBe('auth.ok');
      return client;
    }

    it('shuts down with a connected client when Valkey stops answering', async () => {
      const alice = await connected(ALICE, ALICE_DEV);
      proxy.freeze();
      expect(await stopApp()).toBe('stopped');
      expect((await alice.closed).code).toBe(1001);
    });

    async function expectStillOpen(client: TestWsClient): Promise<void> {
      client.send({ type: 'no.such.frame' });
      expect(await client.nextFrame()).toEqual({ type: 'error', code: 'UNKNOWN_FRAME_TYPE' });
    }

    /** Publishes until the frame arrives: the service needs a moment to reconnect and subscribe again. */
    async function expectDelivery(client: TestWsClient, deviceId: string): Promise<void> {
      const frame = client.nextFrame(15_000);
      const timer = setInterval(() => {
        void pubValkey.publish(`mailbox:${deviceId}`, JSON.stringify({ envelopeId: 'env-after' }));
      }, 100);
      try {
        expect(await frame).toEqual({ type: 'envelope.deliver', envelopeId: 'env-after' });
      } finally {
        clearInterval(timer);
      }
    }

    const requests: Array<[string, () => Promise<TestWsClient>]> = [
      [
        'connecting with a token in the header',
        async () => {
          proxy.cut();
          return track(new TestWsClient(wsUrl, { authorization: `Bearer ${tokenFor(ALICE, ALICE_DEV)}` }));
        },
      ],
      [
        'signing in with an auth frame',
        async () => {
          const client = track(new TestWsClient(wsUrl));
          await client.open();
          proxy.cut();
          client.send({ type: 'auth', token: tokenFor(ALICE, ALICE_DEV) });
          return client;
        },
      ],
      [
        'renewing the token',
        async () => {
          const client = await connected(ALICE, ALICE_DEV);
          proxy.cut();
          client.send({ type: 'auth.refresh', token: tokenFor(ALICE, ALICE_DEV) });
          return client;
        },
      ],
      [
        'subscribing to presence',
        async () => {
          const client = await connected(ALICE, ALICE_DEV);
          proxy.cut();
          client.send({ type: 'presence.subscribe', accountIds: [BOB] });
          return client;
        },
      ],
    ];

    it.each(requests)('%s closes only that connection, and delivery works again afterwards', async (_name, request) => {
      const bob = await connected(BOB, BOB_DEV);

      const alice = await request();
      const stillOpen = new Promise((resolve) => setTimeout(() => resolve('still open after 5 s'), 5_000));
      expect(await Promise.race([alice.closed, stillOpen])).toEqual({ code: WS_CLOSE_UNAVAILABLE, reason: 'UNAVAILABLE' });
      await expectStillOpen(bob);
      expect(unhandled).toEqual([]);

      await proxy.restore();
      await expectDelivery(bob, BOB_DEV);
      await expect
        .poll(async () => (await fetch(`${httpUrl}/ready`)).status, { timeout: 15_000 })
        .toBe(200);
      const again = await connected(ALICE, ALICE_DEV);
      await expectDelivery(again, ALICE_DEV);
      expect(unhandled).toEqual([]);
    });

    it('signing in while the outage goes on ends with the same close, not with a request for a new token', async () => {
      await app?.close();
      const url = new URL(valkeyContainer.url);
      url.hostname = '127.0.0.1';
      url.port = String(proxy.port);
      await grpcHost?.stop();
      await startStack({ valkeyUrl: url.toString(), authTimeoutMs: 100 });
      const client = track(new TestWsClient(wsUrl));
      await client.open();
      proxy.cut();
      client.send({ type: 'auth', token: tokenFor(ALICE, ALICE_DEV) });
      expect(await client.closed).toEqual({ code: WS_CLOSE_UNAVAILABLE, reason: 'UNAVAILABLE' });
    });

    it('subscribes again when Valkey drops a second time in the middle of resubscribing', async () => {
      const bob = await connected(BOB, BOB_DEV);
      proxy.cut();
      const secondDrop = proxy.cutWhenSent('mailbox:');
      await proxy.restore();
      await secondDrop;
      await new Promise((r) => setTimeout(r, 1_500));
      expect(unhandled).toEqual([]);

      await proxy.restore();
      await expectDelivery(bob, BOB_DEV);
      await expectStillOpen(bob);
      expect(unhandled).toEqual([]);
    });

    it('typing during the outage is dropped without closing the connection', async () => {
      const alice = await connected(ALICE, ALICE_DEV);
      proxy.cut();
      alice.send({ type: 'typing.send', conversationId: 'conv-1', recipientDeviceIds: [BOB_DEV], payload: 'AAAA' });
      alice.send({ type: 'envelope.ack', envelopeIds: ['env-1'] });
      expect((await alice.nextFrame()).type).toBe('envelope.ack.ok');
      await expectStillOpen(alice);
      await new Promise((r) => setTimeout(r, 1_000));
      expect(alice.ws.readyState).toBe(WebSocket.OPEN);
      expect(unhandled).toEqual([]);
    });

    it('an acknowledgement that fails is answered with an error and keeps the connection', async () => {
      const alice = await connected(ALICE, ALICE_DEV);
      await grpcHost?.stop();
      grpcHost = undefined;
      alice.send({ type: 'envelope.ack', envelopeIds: ['env-1'] });
      expect(await alice.nextFrame()).toEqual({ type: 'error', code: 'ACK_FAILED' });
      await expectStillOpen(alice);
      expect(unhandled).toEqual([]);
    });

    it('survives a Valkey connection that keeps dropping', async () => {
      const bob = await connected(BOB, BOB_DEV);
      for (let i = 0; i < 40; i++) {
        proxy.cut();
        await new Promise((r) => setTimeout(r, 5 + (i % 8) * 10));
        await proxy.restore();
        await new Promise((r) => setTimeout(r, 40 + (i % 7) * 15));
      }
      await expectDelivery(bob, BOB_DEV);
      expect(unhandled).toEqual([]);
    });
  });
});
