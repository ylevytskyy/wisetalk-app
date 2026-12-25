import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { configureInternalAuth } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000001';
const DEVICE = '5b0f6c0e-0000-4000-8000-000000000011';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({
  kid: 'sess-1',
  privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});
const bearer = (deviceId = DEVICE, accountId = ACCOUNT) => ({ authorization: `Bearer ${signer({ accountId, deviceId }).token}` });

describe('Privacy settings routes of edge', () => {
  let app: INestApplication | undefined;
  let stubServer: ReturnType<typeof createServer> | undefined;
  const store = new Map<string, { readReceipts: boolean; presence: 'contacts' | 'nobody' }>();
  const seenAuthHeaders: string[] = [];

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
    store.clear();
    seenAuthHeaders.length = 0;
    await app?.close();
    app = undefined;
    if (stubServer !== undefined) {
      await new Promise<void>((resolve) => stubServer!.close(() => resolve()));
      stubServer = undefined;
    }
  });

  async function startEdge(): Promise<string> {
    stubServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const auth = req.headers['authorization'];
      if (typeof auth === 'string') seenAuthHeaders.push(auth);
      const match = /^\/internal\/privacy\/([^/]+)$/.exec(req.url ?? '');
      if (!match) {
        res.writeHead(404).end();
        return;
      }
      const accountId = decodeURIComponent(match[1]!);
      if (req.method === 'GET') {
        const value = store.get(accountId) ?? { readReceipts: true, presence: 'contacts' };
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
        return;
      }
      if (req.method === 'PUT') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          const parsed = JSON.parse(body) as { readReceipts: boolean; presence: 'contacts' | 'nobody' };
          store.set(accountId, parsed);
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(parsed));
        });
        return;
      }
      res.writeHead(405).end();
    });
    await new Promise<void>((resolve) => stubServer!.listen(0, '127.0.0.1', () => resolve()));
    const { port } = stubServer.address() as AddressInfo;

    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        realtimeUrl: `http://127.0.0.1:${port}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  it('enforces AuthGuard on GET and PUT /v1/privacy/settings', async () => {
    const url = await startEdge();
    const expired = { authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId: DEVICE }, Date.now() - 20 * 60_000).token}` };

    expect((await fetch(`${url}/v1/privacy/settings`)).status).toBe(401);
    expect((await fetch(`${url}/v1/privacy/settings`, { headers: expired })).status).toBe(401);
    expect(
      (
        await fetch(`${url}/v1/privacy/settings`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ readReceipts: false, presence: 'nobody' }),
        })
      ).status,
    ).toBe(401);
    expect(seenAuthHeaders).toEqual([]);
  });

  it('reads defaults, updates settings, validates input, and sets Cache-Control: no-store', async () => {
    const url = await startEdge();

    const getDefault = await fetch(`${url}/v1/privacy/settings`, { headers: bearer() });
    expect(getDefault.status).toBe(200);
    expect(getDefault.headers.get('cache-control')).toBe('no-store');
    expect(await getDefault.json()).toEqual({ readReceipts: true, presence: 'contacts' });

    const invalid = await fetch(`${url}/v1/privacy/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ readReceipts: true, presence: 'everyone' }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ statusCode: 400, code: 'INVALID_REQUEST' });

    const putRes = await fetch(`${url}/v1/privacy/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ readReceipts: false, presence: 'nobody' }),
    });
    expect(putRes.status).toBe(200);
    expect(putRes.headers.get('cache-control')).toBe('no-store');
    expect(await putRes.json()).toEqual({ readReceipts: false, presence: 'nobody' });

    const getUpdated = await fetch(`${url}/v1/privacy/settings`, { headers: bearer() });
    expect(getUpdated.status).toBe(200);
    expect(await getUpdated.json()).toEqual({ readReceipts: false, presence: 'nobody' });
    // Every upstream call to realtime carries an internal Bearer token
    expect(seenAuthHeaders.length).toBe(3);
    expect(seenAuthHeaders.every((h) => h.startsWith('Bearer '))).toBe(true);
  });
});
