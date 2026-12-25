import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceService, type RequestCodeRequest } from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createEdge } from '../edge.app';

const FINGERPRINT = 'install-0123456789abcdef';
const headers = (over: Record<string, string> = {}) => ({ 'content-type': 'application/json', 'x-client-fingerprint': FINGERPRINT, ...over });

// Real HTTP in, real gRPC and internal-token check out. The fake stands in for svc-identity only at the far end of the wire.
describe('POST /v1/auth/code', () => {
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

  /** Edge in front of a fake svc-identity; `onRequest` is the fake's RequestCode, `peek` its dev sink. */
  async function startEdge(
    onRequest: (req: RequestCodeRequest) => Promise<object> = async () => ({}),
    options: { devOtpSink?: boolean; peek?: (phone: string) => string } = {},
  ): Promise<string> {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    upstream.addService(IdentityServiceService, {
      requestCode: unary(onRequest),
      peekDevCode: unary(async (req: { phone: string }) => ({ code: options.peek?.(req.phone) ?? '' })),
    });
    const identityGrpcAddress = `127.0.0.1:${await upstream.start()}`;
    app = await createEdge({ echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress, devOtpSink: options.devOtpSink }, { logger: false });
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const post = (url: string, body: unknown, h = headers()) => fetch(`${url}/v1/auth/code`, { method: 'POST', headers: h, body: JSON.stringify(body) });

  it('hands a +380 number, the client address and the fingerprint to svc-identity and answers 202 with an empty body', async () => {
    const seen: RequestCodeRequest[] = [];
    const url = await startEdge(async (req) => (seen.push(req), {}));

    const res = await post(url, { phone: '+380501234567' });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({});
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ phone: '+380501234567', fingerprint: FINGERPRINT });
    expect(seen[0]!.clientIp).toMatch(/127\.0\.0\.1$/);
  });

  it.each(['+14155550100', '+48123456789', '+79001234567'])('rejects %s with 400 UNSUPPORTED_REGION and never calls svc-identity', async (phone) => {
    let calls = 0;
    const url = await startEdge(async () => (calls++, {}));

    const res = await post(url, { phone });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'UNSUPPORTED_REGION' });
    expect(calls).toBe(0);
  });

  it.each([{}, { phone: 380501234567 }, { phone: '' }, { phone: '0501234567' }, { phone: '+380 50 123' }, []])('rejects the body %j with 400 INVALID_PHONE and never calls svc-identity', async (body) => {
    let calls = 0;
    const url = await startEdge(async () => (calls++, {}));

    const res = await post(url, body);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'INVALID_PHONE' });
    expect(calls).toBe(0);
  });

  it.each([undefined, '', 'short', 'has spaces in it xxxxxxxx', 'x'.repeat(129)])('rejects the fingerprint %j with 400 INVALID_FINGERPRINT and never calls svc-identity', async (fp) => {
    let calls = 0;
    const url = await startEdge(async () => (calls++, {}));
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (fp !== undefined) h['x-client-fingerprint'] = fp;

    const res = await post(url, { phone: '+380501234567' }, h);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'INVALID_FINGERPRINT' });
    expect(calls).toBe(0);
  });

  it('answers 429 RATE_LIMITED when svc-identity refuses with RESOURCE_EXHAUSTED', async () => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
    });

    const res = await post(url, { phone: '+380501234567' });

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('answers 503 PROVIDER_UNAVAILABLE and forwards no upstream message when the provider is down', async () => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.UNAVAILABLE, 'PROVIDER_UNAVAILABLE');
    });

    const res = await post(url, { phone: '+380501234567' });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });

  it('never forwards an unknown upstream detail to the caller', async () => {
    const url = await startEdge(async () => {
      throw new GrpcError(grpc.status.INVALID_ARGUMENT, 'password=hunter2 at db.internal');
    });

    const res = await post(url, { phone: '+380501234567' });

    expect(await res.text()).not.toContain('hunter2');
  });

  it('gives the same answer for two different numbers', async () => {
    const url = await startEdge();

    const a = await post(url, { phone: '+380501234567' });
    const b = await post(url, { phone: '+380679876543' });

    expect([a.status, await a.text()]).toEqual([b.status, await b.text()]);
  });
});

describe('POST /v1/dev/otp-sink', () => {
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

  async function start(devOtpSink: boolean): Promise<string> {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    upstream.addService(IdentityServiceService, {
      requestCode: unary(async () => ({})),
      peekDevCode: unary(async (req: { phone: string }) => ({ code: req.phone === '+380501234567' ? '123456' : '' })),
    });
    app = await createEdge({ echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress: `127.0.0.1:${await upstream.start()}`, devOtpSink }, { logger: false });
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const peek = (url: string, phone: string) => fetch(`${url}/v1/dev/otp-sink`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone }) });

  it('returns the code the sink holds when the dev sink is enabled', async () => {
    const url = await start(true);

    const res = await peek(url, '+380501234567');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: '123456' });
  });

  it('answers 404 when the dev sink is not enabled', async () => {
    const url = await start(false);

    expect((await peek(url, '+380501234567')).status).toBe(404);
  });
});
