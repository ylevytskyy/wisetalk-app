import { generateKeyPairSync, verify } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { VoipPushPayload } from '../payload';
import { FcmPushProvider } from './fcm.provider';

interface CapturedHttpRequest {
  method: string | undefined;
  url: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: string;
}

describe('FcmPushProvider', () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  async function startMockGoogle(
    onSend: (req: CapturedHttpRequest) => { status: number; body: Record<string, unknown> },
  ): Promise<{ baseUrl: string; oauthRequests: CapturedHttpRequest[]; fcmRequests: CapturedHttpRequest[] }> {
    const oauthRequests: CapturedHttpRequest[] = [];
    const fcmRequests: CapturedHttpRequest[] = [];
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const captured: CapturedHttpRequest = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        if (req.url === '/token') {
          oauthRequests.push(captured);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ access_token: 'mock-google-access-token', expires_in: 3600, token_type: 'Bearer' }));
          return;
        }
        fcmRequests.push(captured);
        const reply = onSend(captured);
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    return { baseUrl: `http://127.0.0.1:${port}`, oauthRequests, fcmRequests };
  }

  const samplePayload: VoipPushPayload = {
    type: 'callInvite',
    callId: 'call-99',
    conversationId: 'conv-42',
    callType: 'audio',
    roomName: 'wt-call-call-99',
    livekitUrl: 'wss://lk.example.test',
    livekitToken: 'lk-jwt',
    mlsEpoch: 5,
    expiresAtMs: 1_790_000_060_000,
  };

  it('exchanges RS256 service-account JWT for OAuth2 token and sends high-priority data-only FCM HTTP v1 push', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { baseUrl, oauthRequests, fcmRequests } = await startMockGoogle(() => ({
      status: 200,
      body: { name: 'projects/wisetalk-test/messages/msg-1' },
    }));

    const provider = new FcmPushProvider({
      projectId: 'wisetalk-test',
      clientEmail: 'fcm@wisetalk-test.iam.gserviceaccount.com',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      tokenUri: `${baseUrl}/token`,
      endpoint: baseUrl,
    });

    const result = await provider.send(
      {
        deviceId: 'dev-android-1',
        accountId: 'acc-1',
        platform: 'android',
        tokenKind: 'fcm',
        token: 'fcm-device-token-abc',
      },
      samplePayload,
    );

    expect(result).toEqual({ status: 'delivered' });
    expect(oauthRequests).toHaveLength(1);
    const params = new URLSearchParams(oauthRequests[0]!.body);
    expect(params.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const assertion = params.get('assertion')!;
    const [h, p, s] = assertion.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString('utf8'))).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString('utf8'));
    expect(claims.iss).toBe('fcm@wisetalk-test.iam.gserviceaccount.com');
    expect(claims.scope).toBe('https://www.googleapis.com/auth/firebase.messaging');
    expect(verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s!, 'base64url'))).toBe(true);

    expect(fcmRequests).toHaveLength(1);
    expect(fcmRequests[0]!.url).toBe('/v1/projects/wisetalk-test/messages:send');
    expect(fcmRequests[0]!.headers['authorization']).toBe('Bearer mock-google-access-token');
    const body = JSON.parse(fcmRequests[0]!.body);
    expect(body).toEqual({
      message: {
        token: 'fcm-device-token-abc',
        data: {
          type: 'callInvite',
          callId: 'call-99',
          conversationId: 'conv-42',
          callType: 'audio',
          roomName: 'wt-call-call-99',
          livekitUrl: 'wss://lk.example.test',
          livekitToken: 'lk-jwt',
          mlsEpoch: '5',
          expiresAtMs: '1790000060000',
        },
        android: {
          priority: 'HIGH',
        },
      },
    });
    expect(body.message.notification).toBeUndefined();
  });

  it('returns unregistered when FCM responds with UNREGISTERED error code', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { baseUrl } = await startMockGoogle(() => ({
      status: 404,
      body: {
        error: {
          code: 404,
          status: 'NOT_FOUND',
          details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }],
        },
      },
    }));

    const provider = new FcmPushProvider({
      projectId: 'wisetalk-test',
      clientEmail: 'fcm@wisetalk-test.iam.gserviceaccount.com',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      tokenUri: `${baseUrl}/token`,
      endpoint: baseUrl,
    });

    const result = await provider.send(
      {
        deviceId: 'dev-android-1',
        accountId: 'acc-1',
        platform: 'android',
        tokenKind: 'fcm',
        token: 'stale-fcm-token',
      },
      samplePayload,
    );

    expect(result).toEqual({ status: 'unregistered' });
  });
});
