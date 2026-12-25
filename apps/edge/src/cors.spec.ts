import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { loadCorsOrigins } from './cors';
import { createEdge } from './edge.app';

describe('loadCorsOrigins', () => {
  it('is empty when EDGE_CORS_ORIGINS is unset or blank: no cross-origin caller is admitted', () => {
    expect(loadCorsOrigins({})).toEqual([]);
    expect(loadCorsOrigins({ EDGE_CORS_ORIGINS: '  ' })).toEqual([]);
  });

  it('reads a comma-separated list of exact origins', () => {
    expect(loadCorsOrigins({ EDGE_CORS_ORIGINS: 'http://localhost:8107, http://127.0.0.1:8081' })).toEqual(['http://localhost:8107', 'http://127.0.0.1:8081']);
  });

  it.each(['*', 'localhost:8107', 'http://localhost:8107/', 'http://localhost:8107/app', 'https://*.example.test', 'null', 'ftp://x.test'])('rejects %s: only scheme://host[:port] is an origin', (origin) => {
    expect(() => loadCorsOrigins({ EDGE_CORS_ORIGINS: origin })).toThrow(/EDGE_CORS_ORIGINS/);
  });

  it('refuses to start in production with any origin set: CORS is a development aid', () => {
    expect(() => loadCorsOrigins({ NODE_ENV: 'production', EDGE_CORS_ORIGINS: 'http://localhost:8107' })).toThrow(/production/);
  });

  it('is fine in production when unset', () => {
    expect(loadCorsOrigins({ NODE_ENV: 'production' })).toEqual([]);
  });
});

describe('edge CORS', () => {
  let app: INestApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(corsOrigins?: string[]): Promise<string> {
    app = await createEdge({ echoGrpcAddress: '127.0.0.1:1', ...(corsOrigins === undefined ? {} : { corsOrigins }) }, { logger: false });
    await app.listen(0, '127.0.0.1');
    return `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  }
  const ORIGIN = 'http://localhost:8107';
  const preflight = (base: string, origin: string) =>
    fetch(`${base}/v1/keys`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type,x-client-fingerprint' } });

  it('answers the preflight of an allowed origin with credentials and the headers the client sends', async () => {
    const base = await start([ORIGIN]);

    const res = await preflight(base, ORIGIN);

    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    expect(res.headers.get('access-control-allow-methods')).toBe('GET, POST, PUT, PATCH, DELETE, OPTIONS');
    expect(res.headers.get('access-control-allow-headers')).toBe('authorization, content-type, x-client-fingerprint, x-client-type');
    expect(res.headers.get('vary')).toContain('Origin');
  });

  it('allows DELETE preflight for push-token unregistration', async () => {
    const base = await start([ORIGIN]);

    const res = await fetch(`${base}/v1/devices/me/push-tokens/fcm`, {
      method: 'OPTIONS',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'DELETE',
        'access-control-request-headers': 'authorization',
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-methods')).toContain('DELETE');
  });

  it('allows PATCH preflight for group member role updates', async () => {
    const base = await start([ORIGIN]);

    const res = await fetch(`${base}/v1/groups/g1/members/u2/role`, {
      method: 'OPTIONS',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'authorization,content-type',
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-methods')).toContain('PATCH');
  });

  it('marks a real answer to an allowed origin, naming that origin and never *', async () => {
    const base = await start([ORIGIN]);

    const res = await fetch(`${base}/v1/keys/count`, { headers: { origin: ORIGIN } });

    expect(res.status).toBe(401);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('gives an origin that is not on the list nothing: no allow-origin on the preflight or the answer', async () => {
    const base = await start([ORIGIN]);

    const pre = await preflight(base, 'http://evil.example.test');
    const real = await fetch(`${base}/v1/keys/count`, { headers: { origin: 'http://evil.example.test' } });

    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    expect(pre.status).not.toBe(204);
    expect(real.headers.get('access-control-allow-origin')).toBeNull();
    expect(real.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('does nothing at all when no origins are configured (the default, and production)', async () => {
    const base = await start();

    const pre = await preflight(base, ORIGIN);
    const real = await fetch(`${base}/v1/keys/count`, { headers: { origin: ORIGIN } });

    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    expect(real.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('does not touch a request without an Origin header', async () => {
    const base = await start([ORIGIN]);

    const res = await fetch(`${base}/v1/keys/count`);

    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});
