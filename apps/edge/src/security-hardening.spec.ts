import http from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { assertEdgeProductionConfig, createEdge } from './edge.app';

function sendChunkedPost(port: number, path: string, body: string): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'transfer-encoding': 'chunked',
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      },
    );
    req.on('error', reject);
    const half = Math.floor(body.length / 2);
    req.write(body.slice(0, half));
    req.end(body.slice(half));
  });
}

describe('edge M10 security hardening', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app !== undefined) {
      await app.close();
      app = undefined;
    }
  });

  async function boot(overrides: Parameters<typeof createEdge>[0] = { echoGrpcAddress: '127.0.0.1:1' }): Promise<number> {
    app = await createEdge(overrides, { logger: false });
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    return typeof addr === 'object' && addr !== null ? addr.port : 0;
  }

  it('sets security headers, omits X-Powered-By, and serves /health and /ready', async () => {
    const port = await boot({ echoGrpcAddress: '127.0.0.1:1', isProduction: true });
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
    expect(health.headers.get('x-powered-by')).toBeNull();
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('DENY');
    expect(health.headers.get('referrer-policy')).toBe('no-referrer');
    expect(health.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(health.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');

    const ready = await fetch(`http://127.0.0.1:${port}/ready`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ready' });
  });

  it('blocks chunked-encoding body-limit bypass (> 16 KiB on /v1/auth/refresh -> 413)', async () => {
    const port = await boot({ echoGrpcAddress: '127.0.0.1:1' });
    const payload = JSON.stringify({ data: 'a'.repeat(20 * 1024) });
    const res = await sendChunkedPost(port, '/v1/auth/refresh', payload);
    expect(res.status).toBe(413);
  });

  it('unmounts POST /v1/echo in production and enforces required production env vars', async () => {
    const port = await boot({ echoGrpcAddress: '127.0.0.1:1', isProduction: true });
    const res = await fetch(`http://127.0.0.1:${port}/v1/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hi' }),
    });
    expect(res.status).toBe(404);

    expect(() => assertEdgeProductionConfig({ NODE_ENV: 'production' })).toThrow(/VALKEY_URL/);
    expect(() => assertEdgeProductionConfig({ NODE_ENV: 'production', VALKEY_URL: 'redis://127.0.0.1:6379' })).toThrow(
      /INTERNAL_AUTH_PUBLIC_KEYS/,
    );
    expect(() =>
      assertEdgeProductionConfig({
        NODE_ENV: 'production',
        VALKEY_URL: 'redis://127.0.0.1:6379',
        INTERNAL_AUTH_PUBLIC_KEYS: '{}',
      }),
    ).not.toThrow();
  });

  it('rate limits unauthenticated POST /v1/devices/link/sessions/:id/complete with 429 and Retry-After', async () => {
    const port = await boot({
      echoGrpcAddress: '127.0.0.1:1',
      rateLimitOverrides: { linkCompletePerMin: 2, windowSec: 60 },
    });
    const url = `http://127.0.0.1:${port}/v1/devices/link/sessions/sess-1/complete`;
    const post = () =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });

    // First 2 pass the rate limiter (hit controller validation -> 400).
    expect((await post()).status).toBe(400);
    expect((await post()).status).toBe(400);
    // 3rd is rejected by edge rate limiter before reaching the controller.
    const third = await post();
    expect(third.status).toBe(429);
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(await third.json()).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
  });
});
