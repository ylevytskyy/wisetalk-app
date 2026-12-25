import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceService, type SetPinRequest, type VerifyPinRequest } from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const IDS = { accountId: '5b0f6c0e-0000-4000-8000-000000000001', deviceId: '5b0f6c0e-0000-4000-8000-000000000002' };
const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
const bearer = () => ({ authorization: `Bearer ${signer(IDS).token}` });
const PIN = '730419';

// Real HTTP in, real gRPC and internal-token check out; the fake stands in for svc-identity at the far end of the wire.
describe('Registration Lock routes', () => {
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

  async function startEdge(handlers: { setPin?: (req: SetPinRequest) => Promise<object>; verifyPin?: (req: VerifyPinRequest) => Promise<object> } = {}): Promise<string> {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    upstream.addService(IdentityServiceService, {
      setPin: unary(handlers.setPin ?? (async () => ({}))),
      verifyPin: unary(handlers.verifyPin ?? (async () => ({ pinRequired: true }))),
    });
    app = await createEdge(
      { echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress: `127.0.0.1:${await upstream.start()}`, sessionPublicKeys: { 'sess-1': SESSION_PUBLIC } },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const send = (method: 'PUT' | 'POST', url: string, path: string, payload: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/v1/auth/${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  const putPin = (url: string, payload: unknown, headers: Record<string, string> = bearer()) => send('PUT', url, 'pin', payload, headers);
  const verifyPin = (url: string, payload: unknown) => send('POST', url, 'pin/verify', payload);
  const fault = (code: grpc.status, details: string) => async () => {
    throw new GrpcError(code, details);
  };

  describe('PUT /v1/auth/pin', () => {
    it('answers 401 to a request with no access token and never calls svc-identity', async () => {
      let calls = 0;
      const url = await startEdge({ setPin: async () => (calls++, {}) });

      const res = await putPin(url, { pin: PIN }, {});

      expect(res.status).toBe(401);
      expect(calls).toBe(0);
    });

    it('sets the PIN for the Account and Device in the access token, ignoring any account id in the body, and answers 204', async () => {
      const seen: SetPinRequest[] = [];
      const url = await startEdge({ setPin: async (req) => (seen.push(req), {}) });

      const res = await putPin(url, { pin: PIN, currentPin: '246810', accountId: 'someone-else' });

      expect(res.status).toBe(204);
      expect(seen).toEqual([{ accountId: IDS.accountId, deviceId: IDS.deviceId, pin: PIN, currentPin: '246810' }]);
    });

    it('sends an empty current PIN when there is none', async () => {
      const seen: SetPinRequest[] = [];
      const url = await startEdge({ setPin: async (req) => (seen.push(req), {}) });

      await putPin(url, { pin: PIN });

      expect(seen[0]).toMatchObject({ currentPin: '' });
    });

    it.each([
      { why: 'no PIN', payload: {} },
      { why: 'a 5-digit PIN', payload: { pin: '12345' } },
      { why: 'a 7-digit PIN', payload: { pin: '1234567' } },
      { why: 'a numeric PIN', payload: { pin: 730419 } },
      { why: 'a malformed current PIN', payload: { pin: PIN, currentPin: 'abc' } },
    ])('rejects $why with 400 INVALID_PIN_FORMAT and never calls svc-identity', async ({ payload }) => {
      let calls = 0;
      const url = await startEdge({ setPin: async () => (calls++, {}) });

      const res = await putPin(url, payload);

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'INVALID_PIN_FORMAT' });
      expect(calls).toBe(0);
    });

    it.each([
      { details: 'PIN_REQUIRED', http: 403 },
      { details: 'INVALID_PIN', http: 403 },
      { details: 'REGISTRATION_LOCKED', http: 423 },
    ])('answers $http $details from the lock, without echoing a PIN', async ({ details, http }) => {
      const url = await startEdge({ setPin: fault(grpc.status.FAILED_PRECONDITION, details) });

      const res = await putPin(url, { pin: PIN, currentPin: '246810' });

      expect(res.status).toBe(http);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ code: details });
      expect(text).not.toContain(PIN);
      expect(text).not.toContain('246810');
    });
  });

  describe('POST /v1/auth/pin/verify', () => {
    const body = (over: Record<string, unknown> = {}) => ({ phone: '+380501234567', code: '123456', pin: PIN, ...over });

    it('hands number, code and PIN to svc-identity without needing a token, and answers pinRequired', async () => {
      const seen: VerifyPinRequest[] = [];
      const url = await startEdge({ verifyPin: async (req) => (seen.push(req), { pinRequired: true }) });

      const res = await verifyPin(url, body());

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ pinRequired: true });
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(seen).toEqual([{ phone: '+380501234567', code: '123456', pin: PIN, clientIp: expect.stringMatching(/127\.0\.0\.1$/) }]);
    });

    it('sends an empty PIN when there is none', async () => {
      const seen: VerifyPinRequest[] = [];
      const url = await startEdge({ verifyPin: async (req) => (seen.push(req), { pinRequired: false }) });

      const res = await verifyPin(url, body({ pin: undefined }));

      expect(await res.json()).toEqual({ pinRequired: false });
      expect(seen[0]).toMatchObject({ pin: '' });
    });

    it.each([
      { why: 'a malformed phone', payload: body({ phone: '0501234567' }), code: 'INVALID_PHONE' },
      { why: 'a non-+380 phone', payload: body({ phone: '+14155550100' }), code: 'UNSUPPORTED_REGION' },
      { why: 'a code that is not 6 digits', payload: body({ code: '12345' }), code: 'INVALID_CODE' },
      { why: 'a 5-digit PIN', payload: body({ pin: '12345' }), code: 'INVALID_PIN_FORMAT' },
    ])('rejects $why with 400 $code and never calls svc-identity', async ({ payload, code }) => {
      let calls = 0;
      const url = await startEdge({ verifyPin: async () => (calls++, { pinRequired: true }) });

      const res = await verifyPin(url, payload);

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code });
      expect(calls).toBe(0);
    });

    it.each([
      { grpcCode: grpc.status.INVALID_ARGUMENT, details: 'INVALID_CODE', http: 400 },
      { grpcCode: grpc.status.FAILED_PRECONDITION, details: 'PIN_REQUIRED', http: 403 },
      { grpcCode: grpc.status.FAILED_PRECONDITION, details: 'INVALID_PIN', http: 403 },
      { grpcCode: grpc.status.FAILED_PRECONDITION, details: 'REGISTRATION_LOCKED', http: 423 },
      { grpcCode: grpc.status.RESOURCE_EXHAUSTED, details: 'RATE_LIMITED', http: 429 },
    ])('answers $http $details from svc-identity, without echoing the PIN', async ({ grpcCode, details, http }) => {
      const url = await startEdge({ verifyPin: fault(grpcCode, details) });

      const res = await verifyPin(url, body());

      expect(res.status).toBe(http);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ code: details });
      expect(text).not.toContain(PIN);
    });
  });
});
