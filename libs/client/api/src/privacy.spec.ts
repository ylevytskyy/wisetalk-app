import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, createPrivacyApi } from './index';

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

const FINGERPRINT = 'install-privacy-123456';
const privacy = () => createPrivacyApi({ baseUrl, clientType: 'web', fingerprint: async () => FINGERPRINT });

describe('createPrivacyApi', () => {
  it('fetches privacy settings via GET /v1/privacy/settings', async () => {
    reply = { status: 200, body: { readReceipts: true, presence: 'contacts' } };

    const out = await privacy().getPrivacySettings('tok');

    expect(out).toEqual({ readReceipts: true, presence: 'contacts' });
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/privacy/settings' });
    expect(seen[0].headers['authorization']).toBe('Bearer tok');
  });

  it('updates privacy settings via PUT /v1/privacy/settings', async () => {
    reply = { status: 200, body: { readReceipts: false, presence: 'nobody' } };

    const out = await privacy().updatePrivacySettings('tok', { readReceipts: false, presence: 'nobody' });

    expect(out).toEqual({ readReceipts: false, presence: 'nobody' });
    expect(seen[0]).toMatchObject({
      method: 'PUT',
      url: '/v1/privacy/settings',
      body: { readReceipts: false, presence: 'nobody' },
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok');
  });

  it('throws ApiError on 400 INVALID_REQUEST', async () => {
    reply = { status: 400, body: { statusCode: 400, code: 'INVALID_REQUEST' } };

    await expect(privacy().updatePrivacySettings('tok', { readReceipts: false, presence: 'nobody' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      code: 'INVALID_REQUEST',
    } satisfies Partial<ApiError>);
  });
});
