import { generateKeyPairSync, verify } from 'node:crypto';
import * as http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { VoipPushPayload } from '../payload';
import { ApnsPushProvider } from './apns.provider';

interface CapturedApnsRequest {
  method: string | undefined;
  path: string | undefined;
  headers: http2.IncomingHttpHeaders;
  body: string;
}

describe('ApnsPushProvider', () => {
  let server: http2.Http2Server | undefined;
  let provider: ApnsPushProvider | undefined;

  afterEach(async () => {
    await provider?.close();
    provider = undefined;
    if (server !== undefined) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  async function startMockApns(
    responder: (req: CapturedApnsRequest) => { status: number; body?: Record<string, unknown> },
  ): Promise<{ endpoint: string; requests: CapturedApnsRequest[] }> {
    const requests: CapturedApnsRequest[] = [];
    server = http2.createServer();
    server.on('stream', (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        const captured: CapturedApnsRequest = {
          method: headers[':method'] as string | undefined,
          path: headers[':path'] as string | undefined,
          headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        requests.push(captured);
        const reply = responder(captured);
        stream.respond({
          ':status': reply.status,
          'content-type': 'application/json',
        });
        stream.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    return { endpoint: `http://127.0.0.1:${port}`, requests };
  }

  const samplePayload: VoipPushPayload = {
    type: 'callInvite',
    callId: 'call-1',
    conversationId: 'conv-1',
    callType: 'video',
    roomName: 'wt-call-call-1',
    livekitUrl: 'wss://lk.example.test',
    livekitToken: 'lk-jwt',
    mlsEpoch: 3,
    expiresAtMs: 1_790_000_060_000,
  };

  it('sends HTTP/2 VoIP push with valid ES256 JWT, apns-push-type=voip, apns-topic=<bundleId>.voip, and zero plaintext', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const { endpoint, requests } = await startMockApns(() => ({ status: 200 }));

    provider = new ApnsPushProvider({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKeyPem,
      defaultBundleId: 'app.wisetalk.mobile',
      endpoint,
    });

    const result = await provider.send(
      {
        deviceId: 'dev-1',
        accountId: 'acc-1',
        platform: 'ios',
        tokenKind: 'apns_voip',
        token: 'deadbeef0123456789',
        bundleId: 'app.wisetalk.mobile',
      },
      samplePayload,
    );

    expect(result).toEqual({ status: 'delivered' });
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.path).toBe('/3/device/deadbeef0123456789');
    expect(req.headers['apns-push-type']).toBe('voip');
    expect(req.headers['apns-topic']).toBe('app.wisetalk.mobile.voip');
    expect(req.headers['apns-priority']).toBe('10');
    expect(req.headers['apns-expiration']).toBe(String(Math.floor(samplePayload.expiresAtMs / 1000)));

    // Verify ES256 JWT signature with the corresponding EC public key
    const auth = String(req.headers['authorization'] ?? '');
    expect(auth.startsWith('bearer ')).toBe(true);
    const jwt = auth.slice('bearer '.length);
    const [h, p, s] = jwt.split('.');
    expect(h && p && s).toBeTruthy();
    const headerJson = JSON.parse(Buffer.from(h!, 'base64url').toString('utf8'));
    const claimsJson = JSON.parse(Buffer.from(p!, 'base64url').toString('utf8'));
    expect(headerJson).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    expect(claimsJson.iss).toBe('TEAM123456');
    expect(typeof claimsJson.iat).toBe('number');

    const sigValid = verify(
      'sha256',
      Buffer.from(`${h}.${p}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(s!, 'base64url'),
    );
    expect(sigValid).toBe(true);

    // The envelope expo-callkit-telecom parses: anything else makes the phone show "Invalid Call".
    const parsedBody = JSON.parse(req.body);
    expect(parsedBody).toEqual({
      incomingCall: {
        eventId: 'call-1',
        serverCallId: 'call-1',
        hasVideo: true,
        caller: { id: 'conv-1', displayName: 'WiseTalk Call' },
        metadata: {
          callId: 'call-1',
          conversationId: 'conv-1',
          callType: 'video',
          roomName: 'wt-call-call-1',
          livekitUrl: 'wss://lk.example.test',
          livekitToken: 'lk-jwt',
          mlsEpoch: 3,
          expiresAtMs: 1_790_000_060_000,
        },
      },
    });
    expect(req.body).not.toMatch(/callerName|phoneNumber|email|avatarUrl/i);
  });

  it('returns unregistered on APNs 410 Unregistered response so stale token is pruned', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const { endpoint } = await startMockApns(() => ({
      status: 410,
      body: { reason: 'Unregistered', timestamp: 1790000000 },
    }));

    provider = new ApnsPushProvider({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      defaultBundleId: 'app.wisetalk.mobile',
      endpoint,
    });

    const result = await provider.send(
      {
        deviceId: 'dev-1',
        accountId: 'acc-1',
        platform: 'ios',
        tokenKind: 'apns_voip',
        token: 'stale-apns-token',
      },
      samplePayload,
    );

    expect(result).toEqual({ status: 'unregistered' });
  });
});
