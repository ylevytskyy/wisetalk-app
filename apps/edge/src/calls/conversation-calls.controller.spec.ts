import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CallKind,
  CallsServiceService,
  CallState,
  CallType,
  type GetActiveGroupCallRequest,
  type JoinCallRequest,
  type LeaveCallRequest,
  type StartCallRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

describe('Edge Group Calls routes (/v1/calls/:id/{join,leave}, /v1/conversations/:id/active-call)', () => {
  let app: INestApplication;
  let url: string;
  let callsHost: GrpcServerHost;

  const ACCOUNT = randomUUID();
  const DEVICE = randomUUID();
  const CONV = randomUUID();
  const CALL = randomUUID();

  const session = generateKeyPairSync('ed25519');
  const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const signer = createAccessTokenSigner({
    kid: 'sess-1',
    privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  });
  const headers = () => ({
    authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId: DEVICE }).token}`,
    'content-type': 'application/json',
  });

  beforeAll(async () => {
    const internal = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: internal.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': internal.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });

    callsHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-calls' });
    callsHost.addService(CallsServiceService, {
      startCall: unary(async (req: StartCallRequest) => {
        if (req.mlsEpoch === 99) throw new GrpcError(grpc.status.ALREADY_EXISTS, 'GROUP_CALL_ALREADY_ACTIVE');
        return {
          callId: CALL,
          roomName: `wt-call-${CALL}`,
          livekitUrl: 'ws://127.0.0.1:4105',
          livekitToken: 'lk-group-tok',
          expiresAtMs: 1_790_000_045_000,
          state: CallState.CALL_STATE_ACTIVE,
          kind: CallKind.CALL_KIND_GROUP,
          participants: [{ accountId: ACCOUNT, deviceId: DEVICE, joinedAtMs: 1_790_000_000_000 }],
        };
      }),
      joinCall: unary(async (req: JoinCallRequest) => {
        if (req.callId === 'full-call') throw new GrpcError(grpc.status.FAILED_PRECONDITION, 'CALL_FULL');
        return {
          callId: req.callId,
          conversationId: CONV,
          callType: CallType.CALL_TYPE_VIDEO,
          roomName: `wt-call-${req.callId}`,
          livekitUrl: 'ws://127.0.0.1:4105',
          livekitToken: 'lk-join-tok',
          mlsEpoch: 5,
          participants: [{ accountId: ACCOUNT, deviceId: DEVICE, joinedAtMs: 1_790_000_001_000 }],
        };
      }),
      leaveCall: unary(async (_req: LeaveCallRequest) => ({
        callEnded: false,
        remainingParticipants: 2,
      })),
      getActiveGroupCall: unary(async (req: GetActiveGroupCallRequest) => {
        if (req.conversationId === 'no-active') return {};
        return {
          activeCall: {
            callId: CALL,
            conversationId: req.conversationId,
            callType: CallType.CALL_TYPE_VIDEO,
            mlsEpoch: 5,
            startedAtMs: 1_790_000_000_000,
            participants: [{ accountId: ACCOUNT, deviceId: DEVICE, joinedAtMs: 1_790_000_000_000 }],
          },
        };
      }),
    });
    const callsPort = await callsHost.start();

    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        callsGrpcAddress: `127.0.0.1:${callsPort}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    await callsHost?.stop();
  });

  it('routes join, leave, active-call lookup, and maps 409 CALL_FULL / GROUP_CALL_ALREADY_ACTIVE', async () => {
    const started = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ conversationId: CONV, callType: 'video', mlsEpoch: 5 }),
    });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ callId: CALL, kind: 'group', state: 'ACTIVE' });

    const dup = await fetch(`${url}/v1/calls`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ conversationId: CONV, callType: 'video', mlsEpoch: 99 }),
    });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ statusCode: 409, code: 'GROUP_CALL_ALREADY_ACTIVE' });

    const joined = await fetch(`${url}/v1/calls/${CALL}/join`, {
      method: 'POST',
      headers: headers(),
      body: '{}',
    });
    expect(joined.status).toBe(200);
    expect(await joined.json()).toMatchObject({ callId: CALL, livekitToken: 'lk-join-tok', mlsEpoch: 5 });

    const full = await fetch(`${url}/v1/calls/full-call/join`, {
      method: 'POST',
      headers: headers(),
      body: '{}',
    });
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({ statusCode: 409, code: 'CALL_FULL' });

    const left = await fetch(`${url}/v1/calls/${CALL}/leave`, {
      method: 'POST',
      headers: headers(),
      body: '{}',
    });
    expect(left.status).toBe(200);
    expect(await left.json()).toEqual({ callEnded: false, remainingParticipants: 2 });

    const active = await fetch(`${url}/v1/conversations/${CONV}/active-call`, { headers: headers() });
    expect(active.status).toBe(200);
    expect(await active.json()).toMatchObject({ activeCall: { callId: CALL, conversationId: CONV } });

    const none = await fetch(`${url}/v1/conversations/no-active/active-call`, { headers: headers() });
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ activeCall: null });
  });
});
