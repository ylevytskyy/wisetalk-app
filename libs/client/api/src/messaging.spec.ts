import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, createMessagingApi } from './index';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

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
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: text === '' ? undefined : JSON.parse(text),
      });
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

const FINGERPRINT = 'install-messaging-123456';
const messaging = () => createMessagingApi({ baseUrl, clientType: 'native', fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as ApiError);

describe('createMessagingApi', () => {
  it('creates a conversation via POST /v1/conversations', async () => {
    reply = { status: 201, body: { conversationId: 'conv-1', epoch: 0 } };

    const out = await messaging().createConversation('tok', {
      conversationId: 'conv-1',
      members: [
        { accountId: 'acc-a', deviceId: 'dev-a' },
        { accountId: 'acc-b', deviceId: 'dev-b' },
      ],
      welcomes: [{ envelopeId: 'env-w1', recipientDeviceId: 'dev-b', payload: 'AQID' }],
    });

    expect(out).toEqual({ conversationId: 'conv-1', epoch: 0 });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/conversations',
      body: {
        conversationId: 'conv-1',
        members: [
          { accountId: 'acc-a', deviceId: 'dev-a' },
          { accountId: 'acc-b', deviceId: 'dev-b' },
        ],
        welcomes: [{ envelopeId: 'env-w1', recipientDeviceId: 'dev-b', payload: 'AQID' }],
      },
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok');
  });

  it('submits a commit via POST /v1/conversations/:id/commits', async () => {
    reply = { status: 200, body: { conversationId: 'conv-1', epoch: 1, deliveredCount: 1 } };

    const out = await messaging().submitCommit('tok', 'conv-1', {
      expectedEpoch: 0,
      envelopeId: 'env-c1',
      commitPayload: 'BAUG',
    });

    expect(out).toEqual({ conversationId: 'conv-1', epoch: 1, deliveredCount: 1 });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/conversations/conv-1/commits',
      body: { expectedEpoch: 0, envelopeId: 'env-c1', commitPayload: 'BAUG' },
    });
  });

  it('sends a message envelope via POST /v1/conversations/:id/messages', async () => {
    reply = { status: 200, body: { envelopeId: 'env-m1', deliveredCount: 1 } };

    const out = await messaging().sendMessageEnvelope('tok', 'conv-1', {
      envelopeId: 'env-m1',
      payload: 'Bwg=',
      kind: 'application',
    });

    expect(out).toEqual({ envelopeId: 'env-m1', deliveredCount: 1 });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/conversations/conv-1/messages',
      body: { envelopeId: 'env-m1', payload: 'Bwg=', kind: 'application' },
    });
  });

  it('fetches mailbox with and without pagination query params', async () => {
    const envelopes = [
      {
        seq: 1,
        envelopeId: 'env-1',
        conversationId: 'conv-1',
        senderDeviceId: 'dev-a',
        kind: 'application',
        payload: 'AQID',
        createdAtMs: 1000,
        expiresAtMs: 2000,
      },
    ];
    reply = { status: 200, body: { envelopes, hasMore: false } };

    expect(await messaging().fetchMailbox('tok')).toEqual({ envelopes, hasMore: false });
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/mailbox' });

    await messaging().fetchMailbox('tok', { limit: 50, afterSeq: 12 });
    expect(seen[1]).toMatchObject({ method: 'GET', url: '/v1/mailbox?limit=50&afterSeq=12' });
  });

  it('acks mailbox envelopes via POST /v1/mailbox/ack', async () => {
    reply = { status: 200, body: { deletedCount: 2 } };

    const out = await messaging().ackMailbox('tok', ['env-1', 'env-2']);

    expect(out).toEqual({ deletedCount: 2 });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/mailbox/ack',
      body: { envelopeIds: ['env-1', 'env-2'] },
    });
  });

  it.each([
    [409, 'EPOCH_CONFLICT'],
    [409, 'CONVERSATION_EXISTS'],
    [404, 'CONVERSATION_NOT_FOUND'],
    [403, 'NOT_A_MEMBER'],
    [429, 'MAILBOX_FULL'],
  ])('maps %s %s into ApiError', async (status, code) => {
    reply = { status, body: { statusCode: status, code } };

    const err = await failure(
      messaging().submitCommit('tok', 'conv-1', { expectedEpoch: 0, envelopeId: 'e', commitPayload: 'AQ==' }),
    );
    expect(err).toMatchObject({ name: 'ApiError', status, code });
  });
});
