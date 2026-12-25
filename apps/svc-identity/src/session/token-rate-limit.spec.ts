import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { startValkey, type TestValkey } from '@wisetalk/server-testing';
import { TokenEndpointRateLimiter } from './token-rate-limit';

const HOUR = 60 * 60 * 1000;
const HMAC_KEY = 'test-only-token-rl-key-0123456789abcdef';

describe('TokenEndpointRateLimiter (real Valkey)', () => {
  let vk: TestValkey;
  let valkey: Valkey;

  beforeAll(async () => {
    vk = await startValkey();
    valkey = createValkey(vk.url);
  });
  afterAll(async () => {
    valkey?.disconnect();
    await vk?.stop();
  });

  it('throttles refresh and final-notices independently per IP bucket without storing raw IPs in Valkey', async () => {
    let now = Date.UTC(2026, 9, 6, 12, 0, 0);
    const limiter = new TokenEndpointRateLimiter(valkey, HMAC_KEY, () => now, { refreshPerHour: 2, finalNoticesPerHour: 1 });
    const rawIp = '203.0.113.42';

    expect(await limiter.admitRefresh(rawIp)).toEqual({ ok: true });
    expect(await limiter.admitRefresh(rawIp)).toEqual({ ok: true });
    expect(await limiter.admitRefresh(rawIp)).toEqual({ ok: false, limit: 'refresh-ip-per-hour' });

    // finalNotices has its own bucket.
    expect(await limiter.admitFinalNotices(rawIp)).toEqual({ ok: true });
    expect(await limiter.admitFinalNotices(rawIp)).toEqual({ ok: false, limit: 'final-notices-ip-per-hour' });

    // Raw IP must never appear in Valkey keys.
    const keys = await valkey.keys('*');
    expect(keys.join('\n')).not.toContain(rawIp);

    now += HOUR + 1;
    expect(await limiter.admitRefresh(rawIp)).toEqual({ ok: true });
    expect(await limiter.admitFinalNotices(rawIp)).toEqual({ ok: true });
  });
});
