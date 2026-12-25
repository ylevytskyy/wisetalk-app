import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  EnvelopeKind,
  MessagingServiceService,
  type AckEnvelopesRequest,
  type CreateConversationRequest,
  type FetchMailboxRequest,
  type SendEnvelopeRequest,
  type SubmitCommitRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000001';
const DEVICE = '5b0f6c0e-0000-4000-8000-000000000011';
const PEER_ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000002';
const PEER_DEVICE = '5b0f6c0e-0000-4000-8000-000000000022';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
const bearer = (deviceId = DEVICE, accountId = ACCOUNT) => ({ authorization: `Bearer ${signer({ accountId, deviceId }).token}` });
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

interface Fakes {
  createConversation?: (req: CreateConversationRequest) => Promise<object>;
  submitCommit?: (req: SubmitCommitRequest) => Promise<object>;
  sendEnvelope?: (req: SendEnvelopeRequest) => Promise<object>;
  fetchMailbox?: (req: FetchMailboxRequest) => Promise<object>;
  ackEnvelopes?: (req: AckEnvelopesRequest) => Promise<object>;
}

describe('Messaging & Mailbox routes of edge', () => {
  let app: INestApplication | undefined;
  const hosts: GrpcServerHost[] = [];
  let calls: string[];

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
    calls = [];
    const messaging = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-messaging' });
    messaging.addService(MessagingServiceService, {
      createConversation: unary(async (req: CreateConversationRequest) => {
        calls.push(`create:${req.conversationId}`);
        return (fakes.createConversation ?? (async () => ({ conversationId: req.conversationId, epoch: 0 })))(req);
      }),
      submitCommit: unary(async (req: SubmitCommitRequest) => {
        calls.push(`commit:${req.conversationId}:${req.expectedEpoch}`);
        return (fakes.submitCommit ?? (async () => ({ conversationId: req.conversationId, epoch: req.expectedEpoch + 1, deliveredCount: 1 })))(req);
      }),
      sendEnvelope: unary(async (req: SendEnvelopeRequest) => {
        calls.push(`send:${req.conversationId}:${req.envelopeId}`);
        return (fakes.sendEnvelope ?? (async () => ({ envelopeId: req.envelopeId, deliveredCount: 1 })))(req);
      }),
      fetchMailbox: unary(async (req: FetchMailboxRequest) => {
        calls.push(`fetch:${req.deviceId}`);
        return (fakes.fetchMailbox ?? (async () => ({ envelopes: [], hasMore: false })))(req);
      }),
      ackEnvelopes: unary(async (req: AckEnvelopesRequest) => {
        calls.push(`ack:${req.deviceId}`);
        return (fakes.ackEnvelopes ?? (async () => ({ deletedCount: req.envelopeIds.length })))(req);
      }),
    });
    hosts.push(messaging);
    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        messagingGrpcAddress: `127.0.0.1:${await messaging.start()}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  it('enforces AuthGuard on all 5 messaging/mailbox routes and calls nobody on 401', async () => {
    const url = await startEdge();
    const expired = { authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId: DEVICE }, Date.now() - 20 * 60_000).token}` };

    const checks = [
      fetch(`${url}/v1/conversations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${url}/v1/conversations/c1/commits`, { method: 'POST', headers: { 'content-type': 'application/json', ...expired }, body: '{}' }),
      fetch(`${url}/v1/conversations/c1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${url}/v1/mailbox`, { headers: expired }),
      fetch(`${url}/v1/mailbox/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    ];

    for (const res of await Promise.all(checks)) {
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it('POST /v1/conversations forwards authenticated creator and decodes base64 welcomes', async () => {
    const seen: CreateConversationRequest[] = [];
    const url = await startEdge({ createConversation: async (req) => (seen.push(req), { conversationId: req.conversationId, epoch: 0 }) });

    const res = await fetch(`${url}/v1/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({
        conversationId: 'conv-1',
        members: [{ accountId: PEER_ACCOUNT, deviceId: PEER_DEVICE }],
        welcomes: [{ envelopeId: 'env-w1', recipientDeviceId: PEER_DEVICE, payload: b64('welcome-bytes') }],
      }),
    });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ conversationId: 'conv-1', epoch: 0 });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(seen[0]!.creatorAccountId).toBe(ACCOUNT);
    expect(seen[0]!.creatorDeviceId).toBe(DEVICE);
    expect(Buffer.from(seen[0]!.welcomes[0]!.payload).toString('utf8')).toBe('welcome-bytes');
  });

  it('POST /v1/conversations/:id/commits maps EPOCH_CONFLICT -> 409, NOT_A_MEMBER -> 403, and USE_GROUPS_API -> 403', async () => {
    const url = await startEdge({
      submitCommit: async (req) => {
        if (req.expectedEpoch === 0) throw new GrpcError(grpc.status.FAILED_PRECONDITION, 'EPOCH_CONFLICT');
        if (req.expectedEpoch === 2) throw new GrpcError(grpc.status.PERMISSION_DENIED, 'USE_GROUPS_API');
        throw new GrpcError(grpc.status.PERMISSION_DENIED, 'NOT_A_MEMBER');
      },
    });

    const conflict = await fetch(`${url}/v1/conversations/conv-1/commits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ expectedEpoch: 0, envelopeId: 'c-1', commitPayload: b64('commit') }),
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ statusCode: 409, code: 'EPOCH_CONFLICT' });

    const forbidden = await fetch(`${url}/v1/conversations/conv-1/commits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ expectedEpoch: 1, envelopeId: 'c-2', commitPayload: b64('commit') }),
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ statusCode: 403, code: 'NOT_A_MEMBER' });

    const useGroups = await fetch(`${url}/v1/conversations/conv-1/commits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ expectedEpoch: 2, envelopeId: 'c-3', commitPayload: b64('commit') }),
    });
    expect(useGroups.status).toBe(403);
    expect(await useGroups.json()).toEqual({ statusCode: 403, code: 'USE_GROUPS_API' });
  });

  it('POST /v1/conversations/:id/messages maps MAILBOX_FULL -> 429, USE_GROUPS_API -> 403, and internal-auth PERMISSION_DENIED -> 502', async () => {
    const url = await startEdge({
      sendEnvelope: async (req) => {
        if (req.envelopeId === 'full') throw new GrpcError(grpc.status.RESOURCE_EXHAUSTED, 'MAILBOX_FULL');
        if (req.envelopeId === 'group-commit') throw new GrpcError(grpc.status.PERMISSION_DENIED, 'USE_GROUPS_API');
        throw new GrpcError(grpc.status.PERMISSION_DENIED, 'wrong audience');
      },
    });

    const full = await fetch(`${url}/v1/conversations/conv-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ envelopeId: 'full', payload: b64('ciphertext') }),
    });
    expect(full.status).toBe(429);
    expect(await full.json()).toEqual({ statusCode: 429, code: 'MAILBOX_FULL' });

    const useGroups = await fetch(`${url}/v1/conversations/conv-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ envelopeId: 'group-commit', kind: 'commit', payload: b64('commit-bytes') }),
    });
    expect(useGroups.status).toBe(403);
    expect(await useGroups.json()).toEqual({ statusCode: 403, code: 'USE_GROUPS_API' });

    const internalAuth = await fetch(`${url}/v1/conversations/conv-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ envelopeId: 'other', payload: b64('ciphertext') }),
    });
    expect(internalAuth.status).toBe(502);
  });

  it('GET /v1/mailbox and POST /v1/mailbox/ack use the authenticated Device and encode payloads as base64', async () => {
    const seenFetch: FetchMailboxRequest[] = [];
    const seenAck: AckEnvelopesRequest[] = [];
    const url = await startEdge({
      fetchMailbox: async (req) => {
        seenFetch.push(req);
        return {
          envelopes: [
            {
              seq: 7,
              envelopeId: 'env-1',
              conversationId: 'conv-1',
              senderDeviceId: PEER_DEVICE,
              kind: EnvelopeKind.ENVELOPE_KIND_APPLICATION,
              payload: Buffer.from('opaque-mls'),
              createdAtMs: 1000,
              expiresAtMs: 2000,
            },
          ],
          hasMore: false,
        };
      },
      ackEnvelopes: async (req) => {
        seenAck.push(req);
        return { deletedCount: req.envelopeIds.length };
      },
    });

    const getRes = await fetch(`${url}/v1/mailbox?limit=25&afterSeq=3&deviceId=attacker`, { headers: bearer() });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      envelopes: [
        {
          seq: 7,
          envelopeId: 'env-1',
          conversationId: 'conv-1',
          senderDeviceId: PEER_DEVICE,
          kind: 'application',
          payload: b64('opaque-mls'),
          createdAtMs: 1000,
          expiresAtMs: 2000,
        },
      ],
      hasMore: false,
    });
    expect(seenFetch).toEqual([{ deviceId: DEVICE, limit: 25, afterSeq: 3 }]);

    const ackRes = await fetch(`${url}/v1/mailbox/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ envelopeIds: ['env-1'] }),
    });
    expect(ackRes.status).toBe(200);
    expect(await ackRes.json()).toEqual({ deletedCount: 1 });
    expect(seenAck).toEqual([{ deviceId: DEVICE, envelopeIds: ['env-1'] }]);
  });
});
