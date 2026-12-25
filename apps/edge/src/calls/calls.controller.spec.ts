import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CallEndReason,
  CallKind,
  CallsServiceService,
  CallState,
  CallType,
  type AcceptCallRequest,
  type CancelCallRequest,
  type DeclineCallRequest,
  type EndCallRequest,
  type GetCallRequest,
  type HeartbeatCallRequest,
  type MarkRingingRequest,
  type StartCallRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000001';
const DEVICE = '5b0f6c0e-0000-4000-8000-000000000011';
const CONV = '5b0f6c0e-0000-4000-8000-000000000099';
const CALL = '5b0f6c0e-0000-4000-8000-000000000100';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({
  kid: 'sess-1',
  privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});
const bearer = (deviceId = DEVICE, accountId = ACCOUNT) => ({
  authorization: `Bearer ${signer({ accountId, deviceId }).token}`,
});

interface Fakes {
  startCall?: (req: StartCallRequest) => Promise<object>;
  markRinging?: (req: MarkRingingRequest) => Promise<object>;
  acceptCall?: (req: AcceptCallRequest) => Promise<object>;
  declineCall?: (req: DeclineCallRequest) => Promise<object>;
  cancelCall?: (req: CancelCallRequest) => Promise<object>;
  endCall?: (req: EndCallRequest) => Promise<object>;
  heartbeatCall?: (req: HeartbeatCallRequest) => Promise<object>;
  getCall?: (req: GetCallRequest) => Promise<object>;
}

describe('Call routes of edge', () => {
  let app: INestApplication | undefined;
  const hosts: GrpcServerHost[] = [];
  let seen: string[];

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
    await Promise.all(hosts.splice(0).map((h) => h.stop()));
    app = undefined;
  });

  async function startEdge(fakes: Fakes = {}): Promise<string> {
    seen = [];
    const calls = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-calls' });
    calls.addService(CallsServiceService, {
      startCall: unary(async (req: StartCallRequest) => {
        seen.push(`start:${req.callerDeviceId}:${req.callType}`);
        return (
          fakes.startCall ??
          (async () => ({
            callId: CALL,
            roomName: `wt-call-${CALL}`,
            livekitUrl: 'ws://127.0.0.1:4105',
            livekitToken: 'lk-caller',
            expiresAtMs: 1_900_000_000_000,
            state: CallState.CALL_STATE_RINGING,
            kind: CallKind.CALL_KIND_DM,
            participants: [],
          }))
        )(req);
      }),
      markRinging: unary(async (req: MarkRingingRequest) => {
        seen.push(`ringing:${req.callId}:${req.deviceId}`);
        return (fakes.markRinging ?? (async () => ({})))(req);
      }),
      acceptCall: unary(async (req: AcceptCallRequest) => {
        seen.push(`accept:${req.callId}:${req.deviceId}`);
        return (
          fakes.acceptCall ??
          (async () => ({
            callId: CALL,
            roomName: `wt-call-${CALL}`,
            livekitUrl: 'ws://127.0.0.1:4105',
            livekitToken: 'lk-callee',
            mlsEpoch: 2,
          }))
        )(req);
      }),
      declineCall: unary(async (req: DeclineCallRequest) => {
        seen.push(`decline:${req.callId}:${req.deviceId}`);
        return (fakes.declineCall ?? (async () => ({})))(req);
      }),
      cancelCall: unary(async (req: CancelCallRequest) => {
        seen.push(`cancel:${req.callId}:${req.deviceId}`);
        return (fakes.cancelCall ?? (async () => ({})))(req);
      }),
      endCall: unary(async (req: EndCallRequest) => {
        seen.push(`end:${req.callId}:${req.deviceId}`);
        return (fakes.endCall ?? (async () => ({})))(req);
      }),
      heartbeatCall: unary(async (req: HeartbeatCallRequest) => {
        seen.push(`heartbeat:${req.callId}:${req.deviceId}`);
        return (fakes.heartbeatCall ?? (async () => ({})))(req);
      }),
      getCall: unary(async (req: GetCallRequest) => {
        seen.push(`get:${req.callId}:${req.deviceId}`);
        return (
          fakes.getCall ??
          (async () => ({
            callId: CALL,
            conversationId: CONV,
            callType: CallType.CALL_TYPE_VIDEO,
            state: CallState.CALL_STATE_ENDED,
            endReason: CallEndReason.CALL_END_REASON_COMPLETED,
            mlsEpoch: 2,
            startedAtMs: 1000,
            answeredAtMs: 2000,
            endedAtMs: 5000,
            kind: CallKind.CALL_KIND_DM,
            participants: [],
          }))
        )(req);
      }),
    });
    hosts.push(calls);
    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        callsGrpcAddress: `127.0.0.1:${await calls.start()}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  it('enforces AuthGuard on all call routes with zero upstream calls on 401', async () => {
    const url = await startEdge();
    const res1 = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: CONV, callType: 'audio', mlsEpoch: 0 }),
    });
    const res2 = await fetch(`${url}/v1/calls/${CALL}`, { method: 'GET' });
    expect(res1.status).toBe(401);
    expect(res2.status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('routes all 8 call endpoints with authenticated identity, accepts {} on bodyless POSTs, and sets Cache-Control: no-store', async () => {
    const url = await startEdge();
    const jsonHeaders = { 'content-type': 'application/json', ...bearer() };

    const startRes = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ conversationId: CONV, callType: 'video', mlsEpoch: 2 }),
    });
    expect(startRes.status).toBe(200);
    expect(startRes.headers.get('cache-control')).toBe('no-store');
    expect(await startRes.json()).toEqual({
      callId: CALL,
      roomName: `wt-call-${CALL}`,
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-caller',
      expiresAtMs: 1_900_000_000_000,
      state: 'RINGING',
      kind: 'dm',
      participants: [],
    });

    for (const action of ['ringing', 'decline', 'cancel', 'end', 'heartbeat']) {
      const r = await fetch(`${url}/v1/calls/${CALL}/${action}`, {
        method: 'POST',
        headers: jsonHeaders,
        body: '{}',
      });
      expect(r.status).toBe(204);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }

    const acceptRes = await fetch(`${url}/v1/calls/${CALL}/accept`, {
      method: 'POST',
      headers: jsonHeaders,
      body: '{}',
    });
    expect(acceptRes.status).toBe(200);
    expect(await acceptRes.json()).toEqual({
      callId: CALL,
      roomName: `wt-call-${CALL}`,
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-callee',
      mlsEpoch: 2,
    });

    const getRes = await fetch(`${url}/v1/calls/${CALL}`, { headers: bearer() });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      callId: CALL,
      conversationId: CONV,
      callType: 'video',
      state: 'ENDED',
      endReason: 'completed',
      mlsEpoch: 2,
      startedAtMs: 1000,
      answeredAtMs: 2000,
      endedAtMs: 5000,
      kind: 'dm',
      participants: [],
    });
  });

  it('maps NOT_A_MEMBER / FORBIDDEN to 403, CALLEE_BUSY / CALLER_BUSY to 409, CALL_NOT_FOUND to 404, and invalid body to 400', async () => {
    const url = await startEdge({
      startCall: async (req) => {
        if (req.mlsEpoch === 1) throw new GrpcError(grpc.status.PERMISSION_DENIED, 'NOT_A_MEMBER');
        if (req.mlsEpoch === 2) throw new GrpcError(grpc.status.FAILED_PRECONDITION, 'CALLEE_BUSY');
        if (req.mlsEpoch === 3) throw new GrpcError(grpc.status.FAILED_PRECONDITION, 'CALLER_BUSY');
        throw new GrpcError(grpc.status.PERMISSION_DENIED, 'Token not valid for this service');
      },
      endCall: async () => {
        throw new GrpcError(grpc.status.PERMISSION_DENIED, 'FORBIDDEN');
      },
      getCall: async () => {
        throw new GrpcError(grpc.status.NOT_FOUND, 'CALL_NOT_FOUND');
      },
    });
    const jsonHeaders = { 'content-type': 'application/json', ...bearer() };

    const bad = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ conversationId: CONV, callType: 'fax', mlsEpoch: 0 }),
    });
    expect(bad.status).toBe(400);

    const notMember = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ conversationId: CONV, callType: 'audio', mlsEpoch: 1 }),
    });
    expect(notMember.status).toBe(403);
    expect(await notMember.json()).toEqual({ statusCode: 403, code: 'NOT_A_MEMBER' });

    const calleeBusy = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ conversationId: CONV, callType: 'audio', mlsEpoch: 2 }),
    });
    expect(calleeBusy.status).toBe(409);
    expect(await calleeBusy.json()).toEqual({ statusCode: 409, code: 'CALLEE_BUSY' });

    const callerBusy = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ conversationId: CONV, callType: 'audio', mlsEpoch: 3 }),
    });
    expect(callerBusy.status).toBe(409);
    expect(await callerBusy.json()).toEqual({ statusCode: 409, code: 'CALLER_BUSY' });

    const authErr = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ conversationId: CONV, callType: 'audio', mlsEpoch: 4 }),
    });
    expect(authErr.status).toBe(502);

    const forbiddenEnd = await fetch(`${url}/v1/calls/${CALL}/end`, {
      method: 'POST',
      headers: jsonHeaders,
      body: '{}',
    });
    expect(forbiddenEnd.status).toBe(403);
    expect(await forbiddenEnd.json()).toEqual({ statusCode: 403, code: 'FORBIDDEN' });

    const notFound = await fetch(`${url}/v1/calls/${CALL}`, { headers: bearer() });
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ statusCode: 404, code: 'CALL_NOT_FOUND' });
  });

  it('forwards a known end cause to EndCall and rejects an unknown one with 400', async () => {
    const seenEnds: EndCallRequest[] = [];
    const url = await startEdge({
      endCall: async (req) => {
        seenEnds.push(req);
        return {};
      },
    });
    const jsonHeaders = { 'content-type': 'application/json', ...bearer() };

    const plain = await fetch(`${url}/v1/calls/${CALL}/end`, { method: 'POST', headers: jsonHeaders, body: '{}' });
    expect(plain.status).toBe(204);
    const withCause = await fetch(`${url}/v1/calls/${CALL}/end`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ cause: 'e2ee_required' }),
    });
    expect(withCause.status).toBe(204);
    const unknown = await fetch(`${url}/v1/calls/${CALL}/end`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ cause: 'bogus' }),
    });
    expect(unknown.status).toBe(400);

    expect(seenEnds.map((r) => r.cause)).toEqual(['', 'e2ee_required']);
  });
});
