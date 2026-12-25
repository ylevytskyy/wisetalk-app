import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, createAuthApi, type AuthApi } from './index';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}
interface Reply {
  status: number;
  body?: unknown;
  raw?: string;
}

// A stand-in for edge that answers the documented shapes (apps/edge/src/auth/*.controller.ts) and records what it was sent.
let server: Server;
let baseUrl: string;
let seen: Seen[] = [];
let reply: Reply = { status: 200, body: {} };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: text === '' ? undefined : JSON.parse(text) });
      res.writeHead(reply.status, { 'content-type': reply.raw === undefined ? 'application/json' : 'text/html' });
      res.end(reply.raw ?? (reply.status === 204 ? '' : JSON.stringify(reply.body ?? {})));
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
const api = (over: { clientType?: 'web' | 'native'; baseUrl?: string } = {}): AuthApi =>
  createAuthApi({ baseUrl: over.baseUrl ?? baseUrl, clientType: over.clientType ?? 'native', fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as ApiError);

const SESSION = { accessToken: 'at.jwt.value', accessExpiresAt: 1_900_000_900, refreshToken: 'rt-opaque_1', refreshExpiresAt: 1_902_592_000 };

describe('createAuthApi', () => {
  it('posts the number as JSON to /v1/auth/code with the client fingerprint and resolves on 202', async () => {
    reply = { status: 202, body: {} };

    await api().requestCode('+380501234567');

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/auth/code', body: { phone: '+380501234567' } });
    expect(seen[0].headers['x-client-fingerprint']).toBe(FINGERPRINT);
    expect(seen[0].headers['content-type']).toBe('application/json');
  });

  it('ignores a trailing slash on the base url', async () => {
    reply = { status: 202, body: {} };

    await api({ baseUrl: `${baseUrl}/` }).requestCode('+380501234567');

    expect(seen[0].url).toBe('/v1/auth/code');
  });

  it('turns the code of an edge failure into an ApiError that keeps the status', async () => {
    reply = { status: 429, body: { statusCode: 429, code: 'RATE_LIMITED' } };

    const err = await failure(api().requestCode('+380501234567'));

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'RATE_LIMITED', status: 429 });
  });

  it('answers UNKNOWN for a code this client does not know, and for an answer that is not JSON', async () => {
    reply = { status: 400, body: { statusCode: 400, code: 'SOMETHING_NEW' } };
    expect(await failure(api().requestCode('+380501234567'))).toMatchObject({ code: 'UNKNOWN', status: 400 });

    reply = { status: 502, raw: '<html>bad gateway</html>' };
    expect(await failure(api().requestCode('+380501234567'))).toMatchObject({ code: 'UNKNOWN', status: 502 });
  });

  it('answers NETWORK when the server can not be reached', async () => {
    const dead = createServer();
    await new Promise<void>((done) => dead.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(dead.address() as AddressInfo).port}`;
    await new Promise((done) => dead.close(done));

    expect(await failure(api({ baseUrl: url }).requestCode('+380501234567'))).toMatchObject({ code: 'NETWORK', status: 0 });
  });

  it('sends the Device key as standard base64 on verify and returns ids and Session', async () => {
    reply = { status: 200, body: { accountId: 'acc-1', deviceId: 'dev-1', session: SESSION } };
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i);

    const out = await api().verify({ phone: '+380501234567', code: '123456', deviceName: 'WiseTalk ios', identityPublicKey: publicKey });

    expect(out).toEqual({ accountId: 'acc-1', deviceId: 'dev-1', session: SESSION });
    // Independent expected value: base64 of bytes 0..31.
    expect(seen[0].body).toEqual({
      phone: '+380501234567',
      code: '123456',
      deviceName: 'WiseTalk ios',
      identityPublicKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
    });
    expect(seen[0].headers['x-client-type']).toBeUndefined();
  });

  it('includes the PIN on verify only when one is given', async () => {
    reply = { status: 200, body: { accountId: 'a', deviceId: 'd', session: SESSION } };
    const base = { phone: '+380501234567', code: '123456', deviceName: 'WiseTalk ios', identityPublicKey: new Uint8Array(32) };

    await api().verify(base);
    await api().verify({ ...base, pin: '482913' });

    expect(seen[0].body).not.toHaveProperty('pin');
    expect(seen[1].body).toMatchObject({ pin: '482913' });
  });

  it('keeps PIN_REQUIRED and its status when the number has a Registration Lock', async () => {
    reply = { status: 403, body: { statusCode: 403, code: 'PIN_REQUIRED' } };

    const err = await failure(api().verify({ phone: '+380501234567', code: '123456', deviceName: 'x', identityPublicKey: new Uint8Array(32) }));

    expect(err).toMatchObject({ code: 'PIN_REQUIRED', status: 403 });
  });

  it('marks web requests with X-Client-Type: web', async () => {
    reply = { status: 200, body: { accountId: 'a', deviceId: 'd', session: { ...SESSION, refreshToken: undefined } } };

    const out = await api({ clientType: 'web' }).verify({ phone: '+380501234567', code: '123456', deviceName: 'x', identityPublicKey: new Uint8Array(32) });

    expect(seen[0].headers['x-client-type']).toBe('web');
    expect(out.session.refreshToken).toBeUndefined();
  });

  it('refreshes a web Session with an empty JSON body, the token travelling only in the cookie', async () => {
    reply = { status: 200, body: { session: { ...SESSION, refreshToken: undefined } } };

    const session = await api({ clientType: 'web' }).refresh();

    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/auth/refresh', body: {} });
    expect(seen[0].headers['x-client-type']).toBe('web');
    expect(session.accessToken).toBe(SESSION.accessToken);
  });

  it('refreshes a native Session by sending the refresh token in the body', async () => {
    reply = { status: 200, body: { session: SESSION } };

    const session = await api().refresh('rt-old');

    expect(seen[0].body).toEqual({ refreshToken: 'rt-old' });
    expect(seen[0].headers['x-client-type']).toBeUndefined();
    expect(session.refreshToken).toBe('rt-opaque_1');
  });

  it('answers INVALID_REFRESH on 401 so the caller can sign out', async () => {
    reply = { status: 401, body: { statusCode: 401, code: 'INVALID_REFRESH' } };

    expect(await failure(api().refresh('rt-old'))).toMatchObject({ code: 'INVALID_REFRESH', status: 401 });
  });

  it('puts the PIN with the access token and resolves on 204', async () => {
    reply = { status: 204 };

    await api().setPin('at.jwt.value', { pin: '482913', currentPin: '111111' });

    expect(seen[0]).toMatchObject({ method: 'PUT', url: '/v1/auth/pin', body: { pin: '482913', currentPin: '111111' } });
    expect(seen[0].headers['authorization']).toBe('Bearer at.jwt.value');
  });

  it('answers UNAUTHENTICATED when the access token is refused', async () => {
    reply = { status: 401, body: { statusCode: 401, code: 'UNAUTHENTICATED' } };

    expect(await failure(api().setPin('stale', { pin: '482913' }))).toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  });

  it('asks whether a PIN is required without a Session', async () => {
    reply = { status: 200, body: { pinRequired: true } };

    const out = await api().verifyPin({ phone: '+380501234567', code: '123456' });

    expect(out).toEqual({ pinRequired: true });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/auth/pin/verify', body: { phone: '+380501234567', code: '123456' } });
  });

  it('asks the browser to send cookies on web requests only', async () => {
    const credentials: Array<RequestCredentials | undefined> = [];
    const spy: typeof fetch = async (_input, init) => {
      credentials.push(init?.credentials);
      return new Response(JSON.stringify({ session: SESSION }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const make = (clientType: 'web' | 'native') => createAuthApi({ baseUrl, clientType, fingerprint: async () => FINGERPRINT, fetch: spy });

    await make('web').refresh();
    await make('native').refresh('rt');

    expect(credentials).toEqual(['include', undefined]);
  });
});
