import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CallsApiError, createCallsApi, type CallsApiErrorCode } from './index';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  bodyText: string;
}

let server: Server;
let baseUrl: string;
let seen: Seen[] = [];
let reply: { status: number; body?: unknown } = { status: 200, body: {} };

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
  reply = { status: 200, body: {} };
});

const FINGERPRINT = 'install-calls-123456';
const calls = (clientType: 'native' | 'web' = 'native') =>
  createCallsApi({ baseUrl, clientType, fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as CallsApiError);

describe('createCallsApi', () => {
  it('starts a call via POST /v1/calls with conversationId, callType, and mlsEpoch', async () => {
    reply = {
      status: 200,
      body: {
        callId: 'call-1',
        roomName: 'wt-call-call-1',
        livekitUrl: 'ws://127.0.0.1:4105',
        livekitToken: 'lk-jwt-caller',
        expiresAtMs: 1_700_000_045_000,
        state: 'RINGING',
      },
    };

    const out = await calls('web').startCall('tok-alice', {
      conversationId: 'conv-1',
      callType: 'video',
      mlsEpoch: 3,
    });

    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/calls' });
    expect(JSON.parse(seen[0].bodyText)).toEqual({
      conversationId: 'conv-1',
      callType: 'video',
      mlsEpoch: 3,
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok-alice');
    expect(seen[0].headers['x-client-fingerprint']).toBe(FINGERPRINT);
    expect(seen[0].headers['x-client-type']).toBe('web');
  });

  it('sends {} JSON body on markRinging, declineCall, cancelCall, endCall, and heartbeatCall (204)', async () => {
    reply = { status: 204 };
    const api = calls();

    await expect(api.markRinging('tok', 'call/1')).resolves.toBeUndefined();
    await expect(api.declineCall('tok', 'call/1')).resolves.toBeUndefined();
    await expect(api.cancelCall('tok', 'call/1')).resolves.toBeUndefined();
    await expect(api.endCall('tok', 'call/1')).resolves.toBeUndefined();
    await expect(api.heartbeatCall('tok', 'call/1')).resolves.toBeUndefined();

    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'POST /v1/calls/call%2F1/ringing',
      'POST /v1/calls/call%2F1/decline',
      'POST /v1/calls/call%2F1/cancel',
      'POST /v1/calls/call%2F1/end',
      'POST /v1/calls/call%2F1/heartbeat',
    ]);
    for (const s of seen) {
      expect(s.headers['content-type']).toBe('application/json');
      expect(JSON.parse(s.bodyText)).toEqual({});
    }
  });

  it('accepts a call via POST /v1/calls/:callId/accept with {} body', async () => {
    reply = {
      status: 200,
      body: {
        callId: 'call-1',
        roomName: 'wt-call-call-1',
        livekitUrl: 'ws://127.0.0.1:4105',
        livekitToken: 'lk-jwt-callee',
        mlsEpoch: 3,
      },
    };

    const out = await calls().acceptCall('tok-bob', 'call-1');
    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/calls/call-1/accept' });
    expect(JSON.parse(seen[0].bodyText)).toEqual({});
  });

  it('fetches call state via GET /v1/calls/:callId', async () => {
    reply = {
      status: 200,
      body: {
        callId: 'call-1',
        conversationId: 'conv-1',
        callType: 'audio',
        state: 'ENDED',
        endReason: 'cancelled',
        mlsEpoch: 2,
        startedAtMs: 1000,
        endedAtMs: 5000,
      },
    };

    const out = await calls().getCall('tok-bob', 'call-1');
    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/calls/call-1' });
    expect(seen[0].bodyText).toBe('');
  });

  it.each<[number, CallsApiErrorCode]>([
    [400, 'INVALID_REQUEST'],
    [401, 'UNAUTHENTICATED'],
    [403, 'NOT_A_MEMBER'],
    [403, 'FORBIDDEN'],
    [404, 'CALL_NOT_FOUND'],
    [409, 'CALLER_BUSY'],
    [409, 'CALLEE_BUSY'],
    [409, 'INVALID_STATE'],
  ])('maps %s %s into CallsApiError', async (status, code) => {
    reply = { status, body: { statusCode: status, code } };

    const err = await failure(
      calls().startCall('tok', { conversationId: 'conv-1', callType: 'audio', mlsEpoch: 1 }),
    );
    expect(err).toBeInstanceOf(CallsApiError);
    expect(err).toMatchObject({ name: 'CallsApiError', status, code });
  });

  it('maps network errors into CallsApiError with code NETWORK and status 0', async () => {
    const api = createCallsApi({
      baseUrl,
      clientType: 'native',
      fingerprint: async () => FINGERPRINT,
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    const err = await failure(api.getCall('tok', 'call-1'));
    expect(err).toBeInstanceOf(CallsApiError);
    expect(err).toMatchObject({ code: 'NETWORK', status: 0 });
  });

  it('sends the end cause in the endCall body when one is given', async () => {
    reply = { status: 204 };
    const api = calls();

    await api.endCall('tok', 'call-1', { cause: 'e2ee_required' });

    expect(seen[0]?.url).toBe('/v1/calls/call-1/end');
    expect(JSON.parse(seen[0]?.bodyText ?? '')).toEqual({ cause: 'e2ee_required' });
  });
});
