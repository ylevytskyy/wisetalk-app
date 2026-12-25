import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { startValkey, type TestValkey } from '@wisetalk/server-testing';
import { PinRateLimiter } from './pin-rate-limit';

const HOUR = 60 * 60 * 1000;

describe('PinRateLimiter (real Valkey)', () => {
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

  it('refuses the (limit+1)th setPin attempt for one Account within an hour and admits again once the window passes', async () => {
    let now = Date.UTC(2026, 9, 6, 12, 0, 0);
    const limiter = new PinRateLimiter(valkey, () => now, { perHour: 3 });

    for (let i = 0; i < 3; i += 1) {
      expect(await limiter.admit('acc-1')).toEqual({ ok: true });
    }
    expect(await limiter.admit('acc-1')).toEqual({ ok: false, limit: 'pin-account-per-hour' });
    // Another account is unaffected.
    expect(await limiter.admit('acc-2')).toEqual({ ok: true });

    now += HOUR + 1;
    expect(await limiter.admit('acc-1')).toEqual({ ok: true });
  });
});
