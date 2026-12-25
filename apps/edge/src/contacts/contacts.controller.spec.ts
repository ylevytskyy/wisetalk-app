import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  ContactsServiceService,
  type EvaluateBlindedRequest,
  type LookupPrefixBucketsRequest,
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

interface Fakes {
  evaluateBlinded?: (req: EvaluateBlindedRequest) => Promise<object>;
  lookupPrefixBuckets?: (req: LookupPrefixBucketsRequest) => Promise<object>;
}

describe('Contact Discovery routes of edge', () => {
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
    const contacts = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-contacts' });
    contacts.addService(ContactsServiceService, {
      indexAccount: unary(async () => ({})),
      evaluateBlinded: unary(async (req: EvaluateBlindedRequest) => {
        calls.push(`eval:${req.accountId}:${req.blindedElements.length}`);
        return (fakes.evaluateBlinded ?? (async () => ({ evaluatedElements: req.blindedElements })))(req);
      }),
      lookupPrefixBuckets: unary(async (req: LookupPrefixBucketsRequest) => {
        calls.push(`lookup:${req.accountId}:${req.prefixes.join(',')}`);
        return (fakes.lookupPrefixBuckets ?? (async () => ({ entries: [] })))(req);
      }),
    });
    hosts.push(contacts);
    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        contactsGrpcAddress: `127.0.0.1:${await contacts.start()}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  it('enforces AuthGuard on both contact discovery routes and calls nobody on 401', async () => {
    const url = await startEdge();
    const expired = { authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId: DEVICE }, Date.now() - 20 * 60_000).token}` };

    const checks = [
      fetch(`${url}/v1/contacts/oprf/evaluate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${url}/v1/contacts/lookup`, { method: 'POST', headers: { 'content-type': 'application/json', ...expired }, body: '{}' }),
    ];

    for (const res of await Promise.all(checks)) {
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it('POST /v1/contacts/oprf/evaluate forwards authenticated account, decodes/encodes base64, and maps BATCH_TOO_LARGE (400) & RATE_LIMITED (429)', async () => {
    const seen: EvaluateBlindedRequest[] = [];
    const evalOut = randomBytes(32);
    const url = await startEdge({
      evaluateBlinded: async (req) => {
        seen.push(req);
        if (req.blindedElements.length === 2) throw new GrpcError(grpc.status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
        return { evaluatedElements: [evalOut] };
      },
    });

    const el = randomBytes(32).toString('base64');
    const ok = await fetch(`${url}/v1/contacts/oprf/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ blindedElements: [el] }),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({ evaluatedElements: [evalOut.toString('base64')] });
    expect(seen[0]!.accountId).toBe(ACCOUNT);
    expect(Buffer.from(seen[0]!.blindedElements[0]!).toString('base64')).toBe(el);

    // > 500 elements rejected with 400 BATCH_TOO_LARGE before calling upstream
    const tooMany = await fetch(`${url}/v1/contacts/oprf/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ blindedElements: Array.from({ length: 501 }, () => el) }),
    });
    expect(tooMany.status).toBe(400);
    expect(await tooMany.json()).toEqual({ statusCode: 400, code: 'BATCH_TOO_LARGE' });
    expect(seen).toHaveLength(1);

    // RATE_LIMITED mapped to 429
    const limited = await fetch(`${url}/v1/contacts/oprf/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ blindedElements: [el, el] }),
    });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ statusCode: 429, code: 'RATE_LIMITED' });
  });

  it('POST /v1/contacts/lookup normalizes prefixes and encodes returned 64-byte tokens as base64', async () => {
    const token = randomBytes(64);
    const seen: LookupPrefixBucketsRequest[] = [];
    const url = await startEdge({
      lookupPrefixBuckets: async (req) => {
        seen.push(req);
        return {
          entries: [{ token, accountId: PEER_ACCOUNT, deviceIds: [PEER_DEVICE] }],
        };
      },
    });

    const res = await fetch(`${url}/v1/contacts/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ prefixes: ['AB12', '00ff'] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      matches: [{ token: token.toString('base64'), accountId: PEER_ACCOUNT, deviceIds: [PEER_DEVICE] }],
    });
    expect(seen).toEqual([{ accountId: ACCOUNT, prefixes: ['ab12', '00ff'] }]);

    // Invalid prefix rejected with 400 INVALID_REQUEST
    const bad = await fetch(`${url}/v1/contacts/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ prefixes: ['zzzz'] }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ statusCode: 400, code: 'INVALID_REQUEST' });
  });
});
