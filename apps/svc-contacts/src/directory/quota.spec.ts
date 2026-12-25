import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { startValkey, type TestValkey } from '@wisetalk/server-testing';
import { DEFAULT_QUOTA_WINDOW_MS, OprfQuotaLimiter } from './quota';

describe('OprfQuotaLimiter (Valkey sliding window)', () => {
  let vk: TestValkey;
  let client: Valkey;

  beforeAll(async () => {
    vk = await startValkey();
    client = createValkey(vk.url);
  });

  afterAll(async () => {
    client?.disconnect();
    await vk?.stop();
  });

  it('enforces 2,000 elements per 24h sliding window per account without consuming quota on refusal', async () => {
    let clock = 1_700_000_000_000;
    const limiter = new OprfQuotaLimiter({ valkey: client, now: () => clock });
    const alice = randomUUID();
    const bob = randomUUID();

    // 4 batches of 500 = 2,000 elements admitted
    for (let i = 0; i < 4; i++) {
      expect(await limiter.admit(alice, 500)).toBe(true);
      clock += 1_000;
    }

    // 2,001st element is refused
    expect(await limiter.admit(alice, 1)).toBe(false);
    // Refused request does not block another account
    expect(await limiter.admit(bob, 500)).toBe(true);

    // Advance past 24h window for the first batch -> 500 elements freed
    clock = 1_700_000_000_000 + DEFAULT_QUOTA_WINDOW_MS + 1;
    expect(await limiter.admit(alice, 500)).toBe(true);
    expect(await limiter.admit(alice, 1)).toBe(false);
  });
});
