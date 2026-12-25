import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, createKeysApi, createNoticesApi } from './index';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

// A stand-in for edge that answers the documented shapes (apps/edge/src/keys, apps/edge/src/auth/notices.controller.ts).
let server: Server;
let baseUrl: string;
let seen: Seen[] = [];
let reply: { status: number; body?: unknown } = { status: 200, body: {} };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: text === '' ? undefined : JSON.parse(text) });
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

const FINGERPRINT = 'install-0123456789abcdef';
const keys = (over: { baseUrl?: string } = {}) => createKeysApi({ baseUrl: over.baseUrl ?? baseUrl, clientType: 'native', fingerprint: async () => FINGERPRINT });
const notices = (clientType: 'web' | 'native' = 'native') => createNoticesApi({ baseUrl, clientType, fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as ApiError);

describe('createKeysApi', () => {
  it('puts the envelope to /v1/keys as standard base64 with the bearer token and answers the pool size', async () => {
    reply = { status: 200, body: { available: 100 } };

    const out = await keys().publish('access.jwt', {
      deviceId: 'dev-1',
      packages: [Uint8Array.of(1, 2, 3), Uint8Array.of(251, 255, 254, 253)],
      lastResort: Uint8Array.of(0, 128),
      signature: Uint8Array.of(7, 7),
    });

    expect(out).toEqual({ available: 100 });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('PUT');
    expect(seen[0].url).toBe('/v1/keys');
    expect(seen[0].headers['authorization']).toBe('Bearer access.jwt');
    expect(seen[0].headers['x-client-fingerprint']).toBe(FINGERPRINT);
    // Independent expected values: base64 (with padding) of the bytes above.
    expect(seen[0].body).toEqual({ deviceId: 'dev-1', packages: ['AQID', '+//+/Q=='], lastResort: 'AIA=', signature: 'Bwc=' });
  });

  it('reads how many one-time packages are left and whether the last-resort package is held', async () => {
    reply = { status: 200, body: { available: 24, hasLastResort: true } };

    const out = await keys().count('access.jwt');

    expect(out).toEqual({ available: 24, hasLastResort: true });
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/keys/count' });
    expect(seen[0].headers['authorization']).toBe('Bearer access.jwt');
    expect(seen[0].body).toBeUndefined();
  });

  it.each([
    [400, 'INVALID_ENVELOPE'],
    [403, 'INVALID_SIGNATURE'],
    [403, 'DEVICE_MISMATCH'],
    [409, 'POOL_FULL'],
    [401, 'UNAUTHENTICATED'],
  ])('turns the %s answer carrying %s into an ApiError with that code', async (status, code) => {
    reply = { status, body: { statusCode: status, code } };

    const err = await failure(keys().publish('t', { deviceId: 'd', packages: [], lastResort: Uint8Array.of(1), signature: Uint8Array.of(1) }));

    expect(err).toMatchObject({ name: 'ApiError', code, status });
  });

  it('answers NETWORK when the server can not be reached', async () => {
    const err = await failure(keys({ baseUrl: 'http://127.0.0.1:1' }).count('t'));

    expect(err).toMatchObject({ code: 'NETWORK', status: 0 });
  });
});

describe('createNoticesApi', () => {
  const NOTICES = [{ id: 'n-1', outcome: 'REGISTRATION_COMPLETED', createdAt: 1_900_000_000 }];

  it('lists the Notices of the signed-in Device with its access token', async () => {
    reply = { status: 200, body: { notices: NOTICES } };

    const out = await notices().list('access.jwt');

    expect(out).toEqual(NOTICES);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/auth/notices' });
    expect(seen[0].headers['authorization']).toBe('Bearer access.jwt');
  });

  it('reads the final Notices of a revoked native Device with its last refresh token in the body and no Authorization header', async () => {
    reply = { status: 200, body: { notices: NOTICES } };

    const out = await notices().readFinal('last-refresh-token');

    expect(out).toEqual(NOTICES);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/auth/notices/final', body: { refreshToken: 'last-refresh-token' } });
    expect(seen[0].headers['authorization']).toBeUndefined();
  });

  it('reads the final Notices of a web client with an empty JSON body, the token travelling in the cookie', async () => {
    reply = { status: 200, body: { notices: [] } };

    await notices('web').readFinal();

    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/auth/notices/final', body: {} });
    expect(seen[0].headers['x-client-type']).toBe('web');
  });

  it('answers INVALID_REFRESH when the token is not eligible', async () => {
    reply = { status: 401, body: { statusCode: 401, code: 'INVALID_REFRESH' } };

    expect(await failure(notices().readFinal('t'))).toMatchObject({ code: 'INVALID_REFRESH', status: 401 });
  });

  it('drops a Notice that is not shaped {id, outcome, createdAt}', async () => {
    reply = { status: 200, body: { notices: [NOTICES[0], { id: 5 }, null, { id: 'n-2', outcome: 'PIN_CHECKED', createdAt: 'x' }] } };

    expect(await notices().list('t')).toEqual(NOTICES);
  });
});
