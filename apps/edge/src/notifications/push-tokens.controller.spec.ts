import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  NotificationsServiceService,
  PushPlatform,
  PushTokenKind,
  type RegisterPushTokenRequest,
  type UnregisterPushTokenRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000001';
const DEVICE = '5b0f6c0e-0000-4000-8000-000000000011';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({
  kid: 'sess-1',
  privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});
const bearer = (deviceId = DEVICE, accountId = ACCOUNT) => ({
  authorization: `Bearer ${signer({ accountId, deviceId }).token}`,
});

interface Fakes {
  registerPushToken?: (req: RegisterPushTokenRequest) => Promise<object>;
  unregisterPushToken?: (req: UnregisterPushTokenRequest) => Promise<object>;
}

describe('Push-token routes of edge', () => {
  let app: INestApplication | undefined;
  const hosts: GrpcServerHost[] = [];
  let calls: string[];

  beforeAll(() => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
  });

  afterEach(async () => {
    await app?.close();
    await Promise.all(hosts.splice(0).map((h) => h.stop()));
    app = undefined;
  });

  async function startEdge(fakes: Fakes = {}): Promise<string> {
    calls = [];
    const notifications = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-notifications' });
    notifications.addService(NotificationsServiceService, {
      registerPushToken: unary(async (req: RegisterPushTokenRequest) => {
        calls.push(`register:${req.deviceId}:${req.tokenKind}`);
        return (fakes.registerPushToken ?? (async () => ({})))(req);
      }),
      unregisterPushToken: unary(async (req: UnregisterPushTokenRequest) => {
        calls.push(`unregister:${req.deviceId}:${req.tokenKind}`);
        return (fakes.unregisterPushToken ?? (async () => ({})))(req);
      }),
    });
    hosts.push(notifications);
    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        notificationsGrpcAddress: `127.0.0.1:${await notifications.start()}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  it('enforces AuthGuard on PUT and DELETE push-token routes with zero upstream calls on 401', async () => {
    const url = await startEdge();
    const expired = { authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId: DEVICE }, Date.now() - 20 * 60_000).token}` };

    const putRes = await fetch(`${url}/v1/devices/me/push-tokens`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'ios', tokenKind: 'apns_voip', token: 'tok-1' }),
    });
    const delRes = await fetch(`${url}/v1/devices/me/push-tokens/apns_voip`, {
      method: 'DELETE',
      headers: expired,
    });

    expect(putRes.status).toBe(401);
    expect(delRes.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('registers and unregisters push tokens with authenticated device/account identity and returns 204', async () => {
    const seenReg: RegisterPushTokenRequest[] = [];
    const seenUnreg: UnregisterPushTokenRequest[] = [];
    const url = await startEdge({
      registerPushToken: async (req) => {
        seenReg.push(req);
        return {};
      },
      unregisterPushToken: async (req) => {
        seenUnreg.push(req);
        return {};
      },
    });

    const putRes = await fetch(`${url}/v1/devices/me/push-tokens`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({
        platform: 'ios',
        tokenKind: 'apns_voip',
        token: 'deadbeef01234567',
        bundleId: 'app.wisetalk.mobile',
      }),
    });
    expect(putRes.status).toBe(204);
    expect(putRes.headers.get('cache-control')).toBe('no-store');
    expect(seenReg[0]).toEqual({
      deviceId: DEVICE,
      accountId: ACCOUNT,
      platform: PushPlatform.PUSH_PLATFORM_IOS,
      tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP,
      token: 'deadbeef01234567',
      bundleId: 'app.wisetalk.mobile',
    });

    const delRes = await fetch(`${url}/v1/devices/me/push-tokens/apns_voip`, {
      method: 'DELETE',
      headers: bearer(),
    });
    expect(delRes.status).toBe(204);
    expect(delRes.headers.get('cache-control')).toBe('no-store');
    expect(seenUnreg[0]).toEqual({
      deviceId: DEVICE,
      tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP,
    });
  });

  it('rejects invalid platform, tokenKind, or empty token with 400 INVALID_REQUEST without calling upstream', async () => {
    const url = await startEdge();

    const badPlatform = await fetch(`${url}/v1/devices/me/push-tokens`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ platform: 'windows', tokenKind: 'fcm', token: 'tok-1' }),
    });
    expect(badPlatform.status).toBe(400);
    expect(await badPlatform.json()).toEqual({ statusCode: 400, code: 'INVALID_REQUEST' });

    const badToken = await fetch(`${url}/v1/devices/me/push-tokens`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ platform: 'android', tokenKind: 'fcm', token: '' }),
    });
    expect(badToken.status).toBe(400);

    const badDeleteKind = await fetch(`${url}/v1/devices/me/push-tokens/unknown_kind`, {
      method: 'DELETE',
      headers: bearer(),
    });
    expect(badDeleteKind.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('maps upstream INVALID_REQUEST to 400 and internal-auth failures to 502', async () => {
    let callCount = 0;
    const url = await startEdge({
      registerPushToken: async () => {
        callCount += 1;
        if (callCount === 1) throw new GrpcError(grpc.status.INVALID_ARGUMENT, 'INVALID_REQUEST');
        throw new GrpcError(grpc.status.PERMISSION_DENIED, 'Token not valid for this service');
      },
    });

    const invalidRes = await fetch(`${url}/v1/devices/me/push-tokens`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ platform: 'android', tokenKind: 'fcm', token: 'tok-1' }),
    });
    expect(invalidRes.status).toBe(400);
    expect(await invalidRes.json()).toEqual({ statusCode: 400, code: 'INVALID_REQUEST' });

    const authErr = await fetch(`${url}/v1/devices/me/push-tokens`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ platform: 'android', tokenKind: 'fcm', token: 'tok-1' }),
    });
    expect(authErr.status).toBe(502);
  });
});
