import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceService, type ListNoticesRequest, type ReadFinalNoticesRequest, type RefreshRequest } from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const IDS = { accountId: '5b0f6c0e-0000-4000-8000-000000000001', deviceId: '5b0f6c0e-0000-4000-8000-000000000002' };
const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
const bearer = () => ({ authorization: `Bearer ${signer(IDS).token}` });
const NOTICE = { id: '9d1c0000-0000-4000-8000-000000000009', outcome: 'REGISTRATION_REFUSED_INVALID_PIN', createdAt: 1_790_000_000 };

// Real HTTP in, real gRPC and internal-token check out; the fake stands in for svc-identity at the far end of the wire.
describe('GET /v1/auth/notices', () => {
  let app: INestApplication | undefined;
  let upstream: GrpcServerHost | undefined;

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

  async function startEdge(listNotices: (req: ListNoticesRequest) => Promise<object>, readFinalNotices: (req: ReadFinalNoticesRequest) => Promise<object> = async () => ({ notices: [] }), refresh: (req: RefreshRequest) => Promise<object> = async () => ({})): Promise<string> {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    upstream.addService(IdentityServiceService, { listNotices: unary(listNotices), readFinalNotices: unary(readFinalNotices), refresh: unary(refresh) });
    app = await createEdge(
      { echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress: `127.0.0.1:${await upstream.start()}`, sessionPublicKeys: { 'sess-1': SESSION_PUBLIC } },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const get = (url: string, headers: Record<string, string> = bearer(), query = '') => fetch(`${url}/v1/auth/notices${query}`, { headers });

  it('answers 401 to a request with no access token and never calls svc-identity', async () => {
    let calls = 0;
    const url = await startEdge(async () => (calls++, { notices: [] }));

    const res = await get(url, {});

    expect(res.status).toBe(401);
    expect(calls).toBe(0);
  });

  it('answers 401 to a tampered access token', async () => {
    const url = await startEdge(async () => ({ notices: [] }));

    const res = await get(url, { authorization: `Bearer ${signer(IDS).token}x` });

    expect(res.status).toBe(401);
  });

  it('returns the notices of the calling Device, asking svc-identity for the account and device in the token and ignoring any in the query', async () => {
    const seen: ListNoticesRequest[] = [];
    const url = await startEdge(async (req) => (seen.push(req), { notices: [NOTICE] }));

    const res = await get(url, bearer(), '?accountId=someone-else&deviceId=another');

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ notices: [NOTICE] });
    expect(seen).toEqual([IDS]);
  });

  it('answers an empty list when there is nothing to tell', async () => {
    const url = await startEdge(async () => ({ notices: [] }));

    expect(await (await get(url)).json()).toEqual({ notices: [] });
  });

  it('answers the mapped upstream status without downstream text when svc-identity fails', async () => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.INTERNAL, 'select * from identity.notices exploded');
    });

    const res = await get(url);

    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('exploded');
  });

  // R-01: the revoked old Primary comes back after its access token (15 min) has expired and has only its last refresh token.
  describe('POST /v1/auth/notices/final', () => {
    const LAST = 'l'.repeat(43);
    const COMPLETED = { id: '9d1c0000-0000-4000-8000-00000000000a', outcome: 'REGISTRATION_COMPLETED', createdAt: 1_790_000_100 };
    const expired = () => ({ authorization: `Bearer ${signer(IDS, Date.now() - 20 * 60_000).token}` });
    const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
      fetch(`${url}/v1/auth/notices/final`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
    const revoked = () => {
      throw new GrpcError(grpc.status.UNAUTHENTICATED, 'INVALID_REFRESH');
    };

    it('serves the notice of a completed re-registration with the last refresh token after the access token has expired', async () => {
      const seen: ReadFinalNoticesRequest[] = [];
      const url = await startEdge(async () => ({ notices: [] }), async (req) => (seen.push(req), { notices: [COMPLETED] }));

      expect((await get(url, expired())).status).toBe(401);
      const res = await post(url, { refreshToken: LAST }, { 'x-client-type': 'android' });

      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({ notices: [COMPLETED] });
      expect(seen).toEqual([{ refreshToken: LAST, clientIp: '127.0.0.1' }]);
    });

    it('reads the token of a web client from its cookie and clears the cookie: the token is spent', async () => {
      const seen: ReadFinalNoticesRequest[] = [];
      const url = await startEdge(async () => ({ notices: [] }), async (req) => (seen.push(req), { notices: [COMPLETED] }));

      const res = await post(url, {}, { 'x-client-type': 'web', cookie: `other=1; wt_refresh=${LAST}` });

      expect(res.status).toBe(200);
      expect(seen).toEqual([{ refreshToken: LAST, clientIp: '127.0.0.1' }]);
      expect(res.headers.get('set-cookie')).toContain('wt_refresh=; Max-Age=0');
    });

    it('answers 401 INVALID_REFRESH when svc-identity refuses the token (spent, not a re-registration, unknown), clearing the web cookie', async () => {
      const url = await startEdge(async () => ({ notices: [] }), async () => revoked());

      const native = await post(url, { refreshToken: LAST });
      const web = await post(url, {}, { 'x-client-type': 'web', cookie: `wt_refresh=${LAST}` });

      expect(native.status).toBe(401);
      expect(await native.json()).toEqual({ statusCode: 401, code: 'INVALID_REFRESH' });
      expect(web.status).toBe(401);
      expect(web.headers.get('set-cookie')).toContain('Max-Age=0');
    });

    // The web client's whole way back for a Device revoked by a completed re-registration: refresh is refused, then the final read.
    it('lets a web client whose Device was revoked by re-registration read its Notice after its refresh was refused: the refusal leaves the cookie, the read spends it', async () => {
      let tokenLive = true;
      const url = await startEdge(
        async () => ({ notices: [] }),
        async (req) => {
          if (!tokenLive || req.refreshToken !== LAST) return revoked();
          tokenLive = false;
          return { notices: [COMPLETED] };
        },
        async () => revoked(), // the Device is revoked: Refresh refuses its token
      );
      let jar: string | undefined = `wt_refresh=${LAST}`; // what the browser keeps; a Set-Cookie with Max-Age=0 removes it
      const web = async (path: string) => {
        const res = await fetch(`${url}/v1/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-client-type': 'web', ...(jar === undefined ? {} : { cookie: jar }) }, body: '{}' });
        const set = res.headers.get('set-cookie');
        if (set?.includes('Max-Age=0')) jar = undefined;
        return res;
      };

      const refreshed = await web('refresh');
      expect(refreshed.status).toBe(401);
      expect(await refreshed.json()).toEqual({ statusCode: 401, code: 'INVALID_REFRESH' });
      expect(jar).toBe(`wt_refresh=${LAST}`);

      const final = await web('notices/final');
      expect(final.status).toBe(200);
      expect(await final.json()).toEqual({ notices: [COMPLETED] });
      expect(jar).toBeUndefined();
    });

    it.each([
      { why: 'no token', payload: {}, headers: {} },
      { why: 'a token that is not a string', payload: { refreshToken: 42 }, headers: {} },
      { why: 'an oversized token', payload: { refreshToken: 'x'.repeat(513) }, headers: {} },
      { why: 'a web client body token (only the cookie counts)', payload: { refreshToken: LAST }, headers: { 'x-client-type': 'web' } },
    ])('answers 401 INVALID_REFRESH for $why and never calls svc-identity', async ({ payload, headers }) => {
      let calls = 0;
      const url = await startEdge(async () => ({ notices: [] }), async () => (calls++, { notices: [] }));

      const res = await post(url, payload, headers);

      expect(res.status).toBe(401);
      expect(calls).toBe(0);
    });

    it('answers 502 and not 401 when edge\'s own internal auth fails, so a client does not take it for "signed out"', async () => {
      const url = await startEdge(async () => ({ notices: [] }), async () => {
        throw new GrpcError(grpc.status.PERMISSION_DENIED, 'wrong audience');
      });

      const res = await post(url, { refreshToken: LAST });

      expect(res.status).toBe(502);
    });

    it('forwards 429 RATE_LIMITED without clearing the web cookie when svc-identity throttles notices/final', async () => {
      const url = await startEdge(async () => ({ notices: [] }), async () => {
        throw new GrpcError(grpc.status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
      });

      const res = await post(url, {}, { 'x-client-type': 'web', cookie: `wt_refresh=${LAST}` });

      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({ statusCode: 429, code: 'RATE_LIMITED' });
      expect(res.headers.get('set-cookie')).toBeNull();
    });
  });
});
