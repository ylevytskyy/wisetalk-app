import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, createContactsApi, createKeysApi } from './index';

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

const FINGERPRINT = 'install-contacts-123456';
const contacts = () => createContactsApi({ baseUrl, clientType: 'web', fingerprint: async () => FINGERPRINT });
const keys = () => createKeysApi({ baseUrl, clientType: 'native', fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as ApiError);

describe('createContactsApi', () => {
  it('posts blinded elements to /v1/contacts/oprf/evaluate with bearer auth', async () => {
    reply = { status: 200, body: { evaluatedElements: ['eval-1', 'eval-2'] } };

    const out = await contacts().evaluateOprf('tok.1', ['blind-1', 'blind-2']);

    expect(out).toEqual({ evaluatedElements: ['eval-1', 'eval-2'] });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/contacts/oprf/evaluate',
      body: { blindedElements: ['blind-1', 'blind-2'] },
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok.1');
    expect(seen[0].headers['x-client-type']).toBe('web');
  });

  it('posts hex prefixes to /v1/contacts/lookup and returns bucket matches', async () => {
    const matches = [{ token: 'dG9r', accountId: 'acc-bob', deviceIds: ['dev-bob-1'] }];
    reply = { status: 200, body: { matches } };

    const out = await contacts().lookupContactBuckets('tok.1', ['a1b2', 'ff00']);

    expect(out).toEqual({ matches });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/contacts/lookup',
      body: { prefixes: ['a1b2', 'ff00'] },
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok.1');
  });

  it('claims a peer KeyPackage via POST /v1/keys/claim and decodes base64 bytes', async () => {
    reply = { status: 200, body: { package: 'AQIDBA==', lastResort: false } };

    const out = await contacts().claimKeyPackage('tok.1', 'dev-bob-1');

    expect(out).toEqual({ package: Uint8Array.of(1, 2, 3, 4), lastResort: false });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/keys/claim',
      body: { deviceId: 'dev-bob-1' },
    });

    reply = { status: 200, body: { package: 'BQY=', lastResort: true } };
    const out2 = await keys().claim('tok.2', 'dev-bob-2');
    expect(out2).toEqual({ package: Uint8Array.of(5, 6), lastResort: true });
  });

  it.each([
    [400, 'BATCH_TOO_LARGE'],
    [400, 'INVALID_REQUEST'],
    [429, 'RATE_LIMITED'],
    [404, 'NO_KEY_PACKAGE'],
  ])('maps %s %s into ApiError', async (status, code) => {
    reply = { status, body: { statusCode: status, code } };

    const err = await failure(contacts().evaluateOprf('tok.1', []));
    expect(err).toMatchObject({ name: 'ApiError', status, code });
  });
});
