import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceService, type RequestCodeRequest } from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createEdge } from './edge.app';
import { loadTrustProxyHops } from './trust-proxy';

describe('loadTrustProxyHops', () => {
  it('reads the hop count from TRUST_PROXY_HOPS', () => {
    expect(loadTrustProxyHops({ TRUST_PROXY_HOPS: '2' })).toBe(2);
    expect(loadTrustProxyHops({ TRUST_PROXY_HOPS: '0', NODE_ENV: 'production' })).toBe(0);
  });
  it('is 0 outside production when unset', () => {
    expect(loadTrustProxyHops({})).toBe(0);
    expect(loadTrustProxyHops({ NODE_ENV: 'development' })).toBe(0);
  });
  it('refuses to start in production when unset or empty', () => {
    expect(() => loadTrustProxyHops({ NODE_ENV: 'production' })).toThrow(/TRUST_PROXY_HOPS/);
    expect(() => loadTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '' })).toThrow(/TRUST_PROXY_HOPS/);
  });
  it.each(['-1', '1.5', 'true', 'many', '100'])('rejects the invalid value %s', (v) => {
    expect(() => loadTrustProxyHops({ TRUST_PROXY_HOPS: v })).toThrow(/TRUST_PROXY_HOPS/);
  });
});

describe('edge client address behind a proxy', () => {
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

  async function clientIpSeenBy(trustProxyHops: number | undefined, forwardedFor: string): Promise<string> {
    const seen: RequestCodeRequest[] = [];
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    upstream.addService(IdentityServiceService, { requestCode: unary(async (req: RequestCodeRequest) => (seen.push(req), {})) });
    const identityGrpcAddress = `127.0.0.1:${await upstream.start()}`;
    app = await createEdge({ echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress, trustProxyHops }, { logger: false });
    await app.listen(0, '127.0.0.1');
    const res = await fetch(`${await app.getUrl()}/v1/auth/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-fingerprint': 'install-0123456789abcdef', 'x-forwarded-for': forwardedFor },
      body: JSON.stringify({ phone: '+380501234567' }),
    });
    expect(res.status).toBe(202);
    return seen[0]!.clientIp;
  }

  it('ignores X-Forwarded-For when no proxy is trusted (0 hops): the header can not pick the bucket', async () => {
    expect(await clientIpSeenBy(0, '203.0.113.7')).toMatch(/127\.0\.0\.1$/);
  });

  it('takes the client the one trusted proxy saw, not what the client wrote in front of it (1 hop)', async () => {
    expect(await clientIpSeenBy(1, '198.51.100.99, 203.0.113.7')).toBe('203.0.113.7');
  });

  it('skips two trusted proxies (2 hops)', async () => {
    expect(await clientIpSeenBy(2, '198.51.100.99, 203.0.113.7, 10.0.0.2')).toBe('203.0.113.7');
  });
});
