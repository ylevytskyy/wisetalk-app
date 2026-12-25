import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceService, type VerifyCodeRequest } from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createEdge } from '../edge.app';

const KEY = Buffer.alloc(32, 7);
const body = (over: Record<string, unknown> = {}) => ({ phone: '+380501234567', code: '123456', deviceName: 'Pixel 9', identityPublicKey: KEY.toString('base64'), ...over });
const IDS = { accountId: '5b0f6c0e-0000-4000-8000-000000000001', deviceId: '5b0f6c0e-0000-4000-8000-000000000002' };
const REFRESH = 'r'.repeat(43);
const SESSION = { ...IDS, accessToken: 'header.payload.signature', accessExpiresAt: 1_791_000_900, refreshToken: REFRESH, refreshExpiresAt: 2_000_000_000 };
const UPSTREAM = { ...IDS, session: SESSION };

// Real HTTP in, real gRPC and internal-token check out; the fake stands in for svc-identity at the far end of the wire.
describe('POST /v1/auth/verify', () => {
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

  async function startEdge(onVerify: (req: VerifyCodeRequest) => Promise<object> = async () => UPSTREAM): Promise<string> {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    upstream.addService(IdentityServiceService, {
      requestCode: unary(async () => ({})),
      verifyCode: unary(onVerify),
      peekDevCode: unary(async () => ({ code: '' })),
    });
    app = await createEdge({ echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress: `127.0.0.1:${await upstream.start()}` }, { logger: false });
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/v1/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });

  it('hands the number, code, device name and the decoded 32-byte key to svc-identity and answers 201', async () => {
    const seen: VerifyCodeRequest[] = [];
    const url = await startEdge(async (req) => (seen.push(req), UPSTREAM));

    const res = await post(url, body());

    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject(IDS);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ phone: '+380501234567', code: '123456', deviceName: 'Pixel 9' });
    expect(Buffer.compare(Buffer.from(seen[0]!.identityPublicKey), KEY)).toBe(0);
  });

  it('tells svc-identity the client address it saw, so code entry can be limited per address (R-03)', async () => {
    const seen: VerifyCodeRequest[] = [];
    const url = await startEdge(async (req) => (seen.push(req), UPSTREAM));

    await post(url, body());

    expect(seen[0]!.clientIp).toMatch(/127\.0\.0\.1$/);
  });

  it('puts the Session in the body, refresh token included, for a client that is not web', async () => {
    const url = await startEdge();

    const res = await post(url, body(), { 'x-client-type': 'ios' });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ...IDS, session: { accessToken: SESSION.accessToken, accessExpiresAt: SESSION.accessExpiresAt, refreshToken: REFRESH, refreshExpiresAt: SESSION.refreshExpiresAt } });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('treats a request with no X-Client-Type like a native client', async () => {
    const url = await startEdge();

    const res = await post(url, body());

    expect(((await res.json()) as { session: { refreshToken?: string } }).session.refreshToken).toBe(REFRESH);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('sets the refresh token as an HttpOnly, Secure, SameSite cookie and keeps it out of the body for X-Client-Type: web', async () => {
    const url = await startEdge();

    const res = await post(url, body(), { 'x-client-type': 'web' });

    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(REFRESH);
    expect(JSON.parse(text).session).toEqual({ accessToken: SESSION.accessToken, accessExpiresAt: SESSION.accessExpiresAt, refreshExpiresAt: SESSION.refreshExpiresAt });
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie.split('; ')[0]).toBe(`wt_refresh=${REFRESH}`);
    expect(cookie.split('; ')).toEqual(expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/v1/auth']));
  });

  it.each([
    { why: 'no phone', payload: body({ phone: undefined }), code: 'INVALID_PHONE' },
    { why: 'a malformed phone', payload: body({ phone: '0501234567' }), code: 'INVALID_PHONE' },
    { why: 'a non-+380 phone', payload: body({ phone: '+14155550100' }), code: 'UNSUPPORTED_REGION' },
    { why: 'a code that is not 6 digits', payload: body({ code: '12345' }), code: 'INVALID_CODE' },
    { why: 'a numeric code', payload: body({ code: 123456 }), code: 'INVALID_CODE' },
    { why: 'no device name', payload: body({ deviceName: undefined }), code: 'INVALID_DEVICE' },
    { why: 'a blank device name', payload: body({ deviceName: '  ' }), code: 'INVALID_DEVICE' },
    { why: 'a 65-character device name', payload: body({ deviceName: 'x'.repeat(65) }), code: 'INVALID_DEVICE' },
    { why: 'a key that is not base64', payload: body({ identityPublicKey: '!!!not base64!!!' }), code: 'INVALID_DEVICE' },
    { why: 'a 31-byte key', payload: body({ identityPublicKey: Buffer.alloc(31).toString('base64') }), code: 'INVALID_DEVICE' },
    { why: 'a 33-byte key', payload: body({ identityPublicKey: Buffer.alloc(33).toString('base64') }), code: 'INVALID_DEVICE' },
    { why: 'no key', payload: body({ identityPublicKey: undefined }), code: 'INVALID_DEVICE' },
  ])('rejects $why with 400 $code and never calls svc-identity', async ({ payload, code }) => {
    let calls = 0;
    const url = await startEdge(async () => (calls++, UPSTREAM));

    const res = await post(url, payload);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code });
    expect(calls).toBe(0);
  });

  it.each([
    { details: 'INVALID_CODE', grpcCode: grpc.status.INVALID_ARGUMENT, http: 400 },
    { details: 'INVALID_DEVICE', grpcCode: grpc.status.INVALID_ARGUMENT, http: 400 },
    { details: 'RATE_LIMITED', grpcCode: grpc.status.RESOURCE_EXHAUSTED, http: 429 },
  ])('forwards $details from svc-identity as $http', async ({ details, grpcCode, http }) => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpcCode, details);
    });

    const res = await post(url, body());

    expect(res.status).toBe(http);
    expect(await res.json()).toMatchObject({ code: details });
  });

  it('never forwards an unknown upstream detail to the caller', async () => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.INVALID_ARGUMENT, 'password=hunter2 at db.internal');
    });

    const res = await post(url, body());

    expect(await res.text()).not.toContain('hunter2');
  });

  it('passes the PIN on to svc-identity, and an empty string when the client sent none', async () => {
    const seen: VerifyCodeRequest[] = [];
    const url = await startEdge(async (req) => (seen.push(req), UPSTREAM));

    await post(url, body({ pin: '730419' }));
    await post(url, body());

    expect(seen.map((r) => r.pin)).toEqual(['730419', '']);
  });

  it.each([
    { why: 'a 5-digit PIN', pin: '12345' },
    { why: 'a numeric PIN', pin: 730419 },
    { why: 'a PIN with letters', pin: 'abcdef' },
  ])('rejects $why with 400 INVALID_PIN_FORMAT and never calls svc-identity', async ({ pin }) => {
    let calls = 0;
    const url = await startEdge(async () => (calls++, UPSTREAM));

    const res = await post(url, body({ pin }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'INVALID_PIN_FORMAT' });
    expect(calls).toBe(0);
  });

  it.each([
    { details: 'PIN_REQUIRED', http: 403 },
    { details: 'INVALID_PIN', http: 403 },
    { details: 'REGISTRATION_LOCKED', http: 423 },
  ])('answers $http $details when the Registration Lock refuses, without echoing the PIN', async ({ details, http }) => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.FAILED_PRECONDITION, details);
    });

    const res = await post(url, body({ pin: '730419' }));

    expect(res.status).toBe(http);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ code: details });
    expect(text).not.toContain('730419');
  });
});
