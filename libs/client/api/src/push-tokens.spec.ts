import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createPushTokensApi,
  PushTokensApiError,
  type PushTokensApiErrorCode,
} from './index';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  bodyText: string;
}

let server: Server;
let baseUrl: string;
let seen: Seen[] = [];
let reply: { status: number; body?: unknown } = { status: 204 };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        bodyText: Buffer.concat(chunks).toString('utf8'),
      });
      if (reply.status === 204) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((done) => server.close(done)));

afterEach(() => {
  seen = [];
  reply = { status: 204 };
});

const FINGERPRINT = 'install-push-123456';
const pushTokens = (clientType: 'native' | 'web' = 'native') =>
  createPushTokensApi({ baseUrl, clientType, fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) =>
  p.then(() => undefined, (e: unknown) => e as PushTokensApiError);

describe('createPushTokensApi', () => {
  it('registers a push token via PUT /v1/devices/me/push-tokens (204)', async () => {
    await expect(
      pushTokens().registerPushToken('tok-alice', {
        platform: 'ios',
        tokenKind: 'apns_voip',
        token: 'deadbeef0123456789',
        bundleId: 'com.wisetalk.mobile',
      }),
    ).resolves.toBeUndefined();

    expect(seen[0]).toMatchObject({ method: 'PUT', url: '/v1/devices/me/push-tokens' });
    expect(JSON.parse(seen[0].bodyText)).toEqual({
      platform: 'ios',
      tokenKind: 'apns_voip',
      token: 'deadbeef0123456789',
      bundleId: 'com.wisetalk.mobile',
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok-alice');
    expect(seen[0].headers['x-client-fingerprint']).toBe(FINGERPRINT);
  });

  it('unregisters a push token via DELETE /v1/devices/me/push-tokens/:tokenKind (204)', async () => {
    await expect(pushTokens('web').unregisterPushToken('tok-alice', 'fcm')).resolves.toBeUndefined();

    expect(seen[0]).toMatchObject({ method: 'DELETE', url: '/v1/devices/me/push-tokens/fcm' });
    expect(seen[0].bodyText).toBe('');
    expect(seen[0].headers['x-client-type']).toBe('web');
  });

  it.each<[number, PushTokensApiErrorCode]>([
    [400, 'INVALID_REQUEST'],
    [400, 'PLAINTEXT_FIELD_REJECTED'],
    [401, 'UNAUTHENTICATED'],
  ])('maps %s %s into PushTokensApiError', async (status, code) => {
    reply = { status, body: { statusCode: status, code } };

    const err = await failure(
      pushTokens().registerPushToken('tok', {
        platform: 'android',
        tokenKind: 'fcm',
        token: 'fcm-token',
      }),
    );
    expect(err).toBeInstanceOf(PushTokensApiError);
    expect(err).toMatchObject({ name: 'PushTokensApiError', status, code });
  });

  it('maps network errors into PushTokensApiError with code NETWORK and status 0', async () => {
    const api = createPushTokensApi({
      baseUrl,
      clientType: 'native',
      fingerprint: async () => FINGERPRINT,
      fetch: async () => {
        throw new Error('ENETUNREACH');
      },
    });

    const err = await failure(api.unregisterPushToken('tok', 'apns_voip'));
    expect(err).toBeInstanceOf(PushTokensApiError);
    expect(err).toMatchObject({ code: 'NETWORK', status: 0 });
  });
});
