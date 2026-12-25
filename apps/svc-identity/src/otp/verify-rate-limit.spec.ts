import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { startValkey, type TestValkey } from '@wisetalk/server-testing';
import { VerifyRateLimiter, type VerifySubject } from './verify-rate-limit';

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

// R-03 (outside the spec's limits table): code entry is unauthenticated, so without a limit on entries anyone could retire
// any number's live code with 5 wrong tries, in a loop.
describe('VerifyRateLimiter (real Valkey)', () => {
  let server: TestValkey;
  let valkey: Valkey;
  let clock = 0;
  let n = 0;

  beforeAll(async () => {
    server = await startValkey();
    valkey = createValkey(server.url);
  });
  afterAll(async () => {
    valkey?.disconnect();
    await server?.stop();
  });

  function fresh(limits?: ConstructorParameters<typeof VerifyRateLimiter>[2]) {
    clock = 1_700_000_000_000;
    return new VerifyRateLimiter(valkey, () => clock, limits);
  }
  function subject(over: Partial<VerifySubject> = {}): VerifySubject {
    n += 1;
    return { phoneHash: `phone-${n}`, ipHash: `ip-${n}`, ...over };
  }

  it('refuses the 16th entry for one number within an hour, whatever the IPs, and admits it once the window has passed', async () => {
    const limiter = fresh();
    const phoneHash = subject().phoneHash;

    for (let i = 0; i < 15; i++) expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: true });

    expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: false, limit: 'verify-number-per-hour' });
    clock += HOUR + SECOND;
    expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: true });
  });

  it('refuses the 61st entry from one IP within an hour, whatever the numbers, and admits it once the window has passed', async () => {
    const limiter = fresh();
    const ipHash = subject().ipHash;

    for (let i = 0; i < 60; i++) expect(await limiter.admit(subject({ ipHash }))).toEqual({ ok: true });

    expect(await limiter.admit(subject({ ipHash }))).toEqual({ ok: false, limit: 'verify-ip-per-hour' });
    clock += HOUR + SECOND;
    expect(await limiter.admit(subject({ ipHash }))).toEqual({ ok: true });
  });

  it('uses up no quota for a refused entry: a number refused for its IP can still be entered from another IP', async () => {
    const limiter = fresh({ numberPerHour: 3, ipPerHour: 1 });
    const phoneHash = subject().phoneHash;
    const ipHash = subject().ipHash;
    expect(await limiter.admit({ phoneHash, ipHash })).toEqual({ ok: true });

    for (let i = 0; i < 5; i++) expect(await limiter.admit({ phoneHash, ipHash })).toEqual({ ok: false, limit: 'verify-ip-per-hour' });

    expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: true });
    expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: true });
    expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: false, limit: 'verify-number-per-hour' });
  });

  it('stores only the hashes it was given in its Valkey keys', async () => {
    const limiter = fresh();
    const s = subject({ phoneHash: 'hash-of-a-number', ipHash: 'hash-of-an-ip' });

    await limiter.admit(s);

    const keys = await valkey.keys('*hash-of-*');
    expect(keys.sort()).toEqual(['otp:vrl:ip:hour:hash-of-an-ip', 'otp:vrl:num:hour:hash-of-a-number']);
  });
});
