import { createHash } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';
import { describe, expect, it, vi } from 'vitest';
import { TokenEndpointRateLimiter } from '../session/token-rate-limit';
import { OtpService } from './otp.service';

describe('svc-identity M10 security hardening', () => {
  it('uses separate Valkey buckets for refresh, link-create, and link-complete', async () => {
    const keys: string[] = [];
    const limits: number[] = [];
    const fakeValkey = {
      eval: vi.fn(async (_script: string, _numKeys: number, key: string, _now: number, _id: string, limit: number) => {
        keys.push(key);
        limits.push(limit);
        return 0;
      }),
    } as unknown as Valkey;

    const limiter = new TokenEndpointRateLimiter(fakeValkey, 'a'.repeat(32), () => 1_700_000_000_000);
    await expect(limiter.admitRefresh('203.0.113.10')).resolves.toEqual({ ok: true });
    await expect(limiter.admitLinkCreate('203.0.113.10')).resolves.toEqual({ ok: true });
    await expect(limiter.admitLinkComplete('session-abc')).resolves.toEqual({ ok: true });

    expect(keys[0]).toMatch(/^sess:rl:refresh:ip:hour:/);
    expect(keys[1]).toMatch(/^sess:rl:link-create:ip:hour:/);
    expect(keys[2]).toMatch(/^sess:rl:link-complete:sess:hour:/);
    expect(new Set(keys).size).toBe(3);
    expect(limits).toEqual([120, 30, 60]);
  });

  it('refuses link-create and link-complete with distinct limit names when Valkey reports exhaustion', async () => {
    const fakeValkey = { eval: vi.fn(async () => 1) } as unknown as Valkey;
    const limiter = new TokenEndpointRateLimiter(fakeValkey, 'b'.repeat(32));

    await expect(limiter.admitLinkCreate('203.0.113.10')).resolves.toEqual({
      ok: false,
      limit: 'link-create-ip-per-hour',
    });
    await expect(limiter.admitLinkComplete('session-abc')).resolves.toEqual({
      ok: false,
      limit: 'link-complete-session-per-hour',
    });
  });

  it('hashes IP and fingerprint with keyed HMAC-SHA256 rather than reversible unkeyed SHA-256', () => {
    const svcA = new OtpService({
      db: {} as never,
      limiter: {} as never,
      provider: {} as never,
      hmacKey: 'key-a-'.padEnd(32, 'x'),
    });
    const svcB = new OtpService({
      db: {} as never,
      limiter: {} as never,
      provider: {} as never,
      hmacKey: 'key-b-'.padEnd(32, 'y'),
    });

    const plainIpHash = createHash('sha256').update('ip:203.0.113.10').digest('hex');
    const plainFpHash = createHash('sha256').update('fp:device-fp-1').digest('hex');

    expect(svcA.ipHash('203.0.113.10')).not.toBe(plainIpHash);
    expect(svcA.ipHash('203.0.113.10')).not.toBe(svcB.ipHash('203.0.113.10'));
    expect(svcA.fingerprintHash('device-fp-1')).not.toBe(plainFpHash);
    expect(svcA.fingerprintHash('device-fp-1')).not.toBe(svcB.fingerprintHash('device-fp-1'));
  });
});
