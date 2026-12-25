import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceService, type RefreshRequest } from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createEdge } from '../edge.app';

const IDS = { accountId: '5b0f6c0e-0000-4000-8000-000000000001', deviceId: '5b0f6c0e-0000-4000-8000-000000000002' };
const OLD = 'o'.repeat(43);
const NEW = 'n'.repeat(43);
const SESSION = { ...IDS, accessToken: 'header.payload.signature', accessExpiresAt: 1_791_000_900, refreshToken: NEW, refreshExpiresAt: 4_000_000_000 };

describe('POST /v1/auth/refresh', () => {
  let app: INestApplication | undefined;
  let upstream: GrpcServerHost | undefined;
  let seen: RefreshRequest[];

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
    await upstream?.stop();
    app = upstream = undefined;
  });

  async function startEdge(onRefresh: (req: RefreshRequest) => Promise<object> = async () => ({ session: SESSION })): Promise<string> {
    seen = [];
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    upstream.addService(IdentityServiceService, {
      requestCode: unary(async () => ({})),
      verifyCode: unary(async () => ({})),
      refresh: unary(async (req: RefreshRequest) => (seen.push(req), onRefresh(req))),
      revokeDevice: unary(async () => ({})),
      peekDevCode: unary(async () => ({ code: '' })),
    });
    app = await createEdge({ echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress: `127.0.0.1:${await upstream.start()}` }, { logger: false });
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/v1/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  const revoked = () => {
    throw new GrpcError(grpc.status.UNAUTHENTICATED, 'INVALID_REFRESH');
  };

  it('trades the refresh token in the body of a native client for a Session, the new refresh token in the body', async () => {
    const url = await startEdge();

    const res = await post(url, { refreshToken: OLD }, { 'x-client-type': 'android' });

    expect(res.status).toBe(200);
    expect(seen).toEqual([{ refreshToken: OLD, clientIp: '127.0.0.1' }]);
    expect(await res.json()).toEqual({ session: { accessToken: SESSION.accessToken, accessExpiresAt: SESSION.accessExpiresAt, refreshToken: NEW, refreshExpiresAt: SESSION.refreshExpiresAt } });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('reads the refresh token of a web client from its cookie and rotates the cookie, keeping the token out of the body', async () => {
    const url = await startEdge();

    const res = await post(url, {}, { 'x-client-type': 'web', cookie: `other=1; wt_refresh=${OLD}` });

    expect(res.status).toBe(200);
    expect(seen).toEqual([{ refreshToken: OLD, clientIp: '127.0.0.1' }]);
    expect(await res.text()).not.toContain(NEW);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie.split('; ')[0]).toBe(`wt_refresh=${NEW}`);
    expect(cookie.split('; ')).toEqual(expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Strict']));
  });

  it('answers 401 INVALID_REFRESH and leaves the cookie when svc-identity refuses the token (spent, unknown or revoked Device), so the final Notice read can still use it', async () => {
    const url = await startEdge(async () => revoked());

    const res = await post(url, {}, { 'x-client-type': 'web', cookie: `wt_refresh=${OLD}` });

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'INVALID_REFRESH' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('answers 401 INVALID_REFRESH to a native client whose token is refused, with no cookie', async () => {
    const url = await startEdge(async () => revoked());

    const res = await post(url, { refreshToken: OLD });

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'INVALID_REFRESH' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it.each([
    { why: 'a cookie without X-Client-Type: web (the cross-site form post shape)', payload: {}, headers: { cookie: `wt_refresh=${OLD}` } },
    { why: 'a web client that sends its token in the body instead of the cookie', payload: { refreshToken: OLD }, headers: { 'x-client-type': 'web' } },
    { why: 'a native client with only a cookie', payload: {}, headers: { 'x-client-type': 'ios', cookie: `wt_refresh=${OLD}` } },
    { why: 'no token at all', payload: {}, headers: {} },
    { why: 'a non-string token', payload: { refreshToken: 12345 }, headers: {} },
    { why: 'an oversized token', payload: { refreshToken: 'x'.repeat(513) }, headers: {} },
  ])('answers 401 INVALID_REFRESH to $why and never calls svc-identity', async ({ payload, headers }) => {
    const url = await startEdge();

    const res = await post(url, payload, headers);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'INVALID_REFRESH' });
    expect(seen).toHaveLength(0);
  });

  it('does not tell the client to sign out when edge itself fails internal auth: that is a 5xx, and the cookie stays', async () => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.UNAUTHENTICATED, 'Invalid or missing internal token');
    });

    const res = await post(url, {}, { 'x-client-type': 'web', cookie: `wt_refresh=${OLD}` });

    expect(res.status).toBe(502);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('forwards 429 RATE_LIMITED without clearing the web cookie when svc-identity throttles refresh', async () => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
    });

    const res = await post(url, {}, { 'x-client-type': 'web', cookie: `wt_refresh=${OLD}` });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});
