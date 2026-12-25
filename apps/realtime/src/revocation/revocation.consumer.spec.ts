import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { AccountReregistered, DeviceRevoked } from '@wisetalk/contracts-proto';
import { createAccessTokenSigner, createValkey, type Valkey } from '@wisetalk/server-kernel';
import { startValkey, type TestValkey } from '@wisetalk/server-testing';
import { deviceChannel, parseDevicePubSubFrame, revokedDeviceKey } from '../devices/device-events';
import { createRealtime } from '../realtime.app';
import { WS_CLOSE_UNAUTHORIZED } from '../ws/auth';
import { ACCOUNT_REREGISTERED_TOPIC, applyRevocationEvent, DEVICE_REVOKED_TOPIC } from './revocation.consumer';

const ALICE = '6b0f6c0e-0000-4000-8000-000000000001';
const DEV_A = '6b0f6c0e-0000-4000-8000-000000000011';
const DEV_B = '6b0f6c0e-0000-4000-8000-000000000012';
const DEV_C = '6b0f6c0e-0000-4000-8000-000000000013';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({
  kid: 'sess-rev-1',
  privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});

interface Frame {
  type: string;
  [key: string]: unknown;
}

class TestWs {
  readonly ws: WebSocket;
  private readonly queue: Frame[] = [];
  private readonly waiters: ((frame: Frame) => void)[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;

  constructor(url: string) {
    this.ws = new WebSocket(url);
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

  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }
}

describe('parseDevicePubSubFrame', () => {
  it('allows device.linked, device.history_ready, device.revoked and drops unknown types', () => {
    expect(parseDevicePubSubFrame(JSON.stringify({ type: 'device.linked', deviceId: DEV_B, slot: 1, name: 'Web' }))).toEqual({
      type: 'device.linked',
      deviceId: DEV_B,
      slot: 1,
      name: 'Web',
    });
    expect(
      parseDevicePubSubFrame(JSON.stringify({ type: 'device.history_ready', sessionId: 's-1', primaryDeviceId: DEV_A })),
    ).toEqual({
      type: 'device.history_ready',
      sessionId: 's-1',
      primaryDeviceId: DEV_A,
    });
    expect(parseDevicePubSubFrame(JSON.stringify({ type: 'device.revoked', deviceId: DEV_B }))).toEqual({
      type: 'device.revoked',
      deviceId: DEV_B,
    });
    expect(parseDevicePubSubFrame(JSON.stringify({ type: 'device.unknown' }))).toBeNull();
    expect(parseDevicePubSubFrame('not-json')).toBeNull();
  });
});

describe('Revocation fan-out and device frames in realtime', () => {
  let tv: TestValkey;
  let valkey: Valkey;
  let app: INestApplication;
  let wsUrl: string;

  beforeAll(async () => {
    tv = await startValkey();
    valkey = createValkey(tv.url);
    app = await createRealtime({
      valkeyUrl: tv.url,
      messagingGrpcAddress: '127.0.0.1:1',
      sessionPublicKeys: { 'sess-rev-1': SESSION_PUBLIC },
    });
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as { port: number };
    wsUrl = `ws://127.0.0.1:${addr.port}/v1/ws`;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await valkey?.quit();
    await tv?.stop();
  });

  it('disconnects revoked device immediately (4401), blocks reconnect with unexpired JWT, and forwards device.* frames', async () => {
    const tokenA = signer({ accountId: ALICE, deviceId: DEV_A, nowMs: Date.now() }).token;
    const tokenB = signer({ accountId: ALICE, deviceId: DEV_B, nowMs: Date.now() }).token;

    const clientA = new TestWs(wsUrl);
    const clientB = new TestWs(wsUrl);
    await Promise.all([clientA.open(), clientB.open()]);

    clientA.send({ type: 'auth', token: tokenA });
    clientB.send({ type: 'auth', token: tokenB });
    expect((await clientA.nextFrame()).type).toBe('auth.ok');
    expect((await clientB.nextFrame()).type).toBe('auth.ok');

    // Forward device.* frames to clientA, drop unknown types.
    await valkey.publish(deviceChannel(DEV_A), JSON.stringify({ type: 'device.unknown', foo: 1 }));
    await valkey.publish(deviceChannel(DEV_A), JSON.stringify({ type: 'device.linked', deviceId: DEV_B, slot: 1, name: 'Chrome' }));
    expect(await clientA.nextFrame()).toEqual({ type: 'device.linked', deviceId: DEV_B, slot: 1, name: 'Chrome' });

    // Revoke DEV_B via DeviceRevoked event.
    const eventJson = JSON.stringify(
      DeviceRevoked.toJSON({ accountId: ALICE, deviceId: DEV_B, occurredAt: new Date().toISOString() }),
    );
    expect(await applyRevocationEvent(valkey, DEVICE_REVOKED_TOPIC, eventJson)).toBe('applied');

    expect(await clientB.nextFrame()).toEqual({ type: 'auth.revoked', reason: 'DEVICE_REVOKED' });
    const closedB = await clientB.closed;
    expect(closedB.code).toBe(WS_CLOSE_UNAUTHORIZED);

    // Marker exists in Valkey and blocks reconnect with still-unexpired JWT.
    expect(await valkey.exists(revokedDeviceKey(DEV_B))).toBe(1);
    const reconnectB = new TestWs(wsUrl);
    await reconnectB.open();
    reconnectB.send({ type: 'auth', token: tokenB });
    expect(await reconnectB.nextFrame()).toEqual({ type: 'auth.revoked', reason: 'DEVICE_REVOKED' });
    expect((await reconnectB.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    // clientA remains connected and receives further device.* frames.
    await valkey.publish(deviceChannel(DEV_A), JSON.stringify({ type: 'device.revoked', deviceId: DEV_B }));
    expect(await clientA.nextFrame()).toEqual({ type: 'device.revoked', deviceId: DEV_B });

    // AccountReregistered revokes DEV_A and DEV_C.
    const reregJson = JSON.stringify(
      AccountReregistered.toJSON({
        accountId: ALICE,
        newDeviceId: DEV_C,
        revokedDeviceIds: [DEV_A],
        occurredAt: new Date().toISOString(),
      }),
    );
    expect(await applyRevocationEvent(valkey, ACCOUNT_REREGISTERED_TOPIC, reregJson)).toBe('applied');
    expect(await clientA.nextFrame()).toEqual({ type: 'auth.revoked', reason: 'ACCOUNT_REREGISTERED' });
    expect((await clientA.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    // Malformed payloads are skipped without throwing.
    expect(await applyRevocationEvent(valkey, DEVICE_REVOKED_TOPIC, 'not-json')).toBe('malformed');
    expect(await applyRevocationEvent(valkey, ACCOUNT_REREGISTERED_TOPIC, '{"revokedDeviceIds":["bad"]}')).toBe('malformed');
  });
});
