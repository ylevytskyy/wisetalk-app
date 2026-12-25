import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { startValkey, type TestValkey } from '@wisetalk/server-testing';
import { OtpRateLimiter, type CodeRequestSubject } from './rate-limit';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

describe('OtpRateLimiter (real Valkey)', () => {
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

  /** A limiter on a fresh clock; every test uses subjects nobody else used. */
  function fresh() {
    clock = 1_700_000_000_000;
    return new OtpRateLimiter(valkey, () => clock);
  }
  function subject(over: Partial<CodeRequestSubject> = {}): CodeRequestSubject {
    n += 1;
    return { phoneHash: `phone-${n}`, ipHash: `ip-${n}`, fingerprintHash: `fp-${n}`, ...over };
  }

  it('refuses a second request for one number within 60 s and admits it after 60 s', async () => {
    const limiter = fresh();
    const s = subject();

    expect(await limiter.admit(s)).toEqual({ ok: true });
    clock += 59 * SECOND;
    expect(await limiter.admit({ ...s, ipHash: 'other-ip', fingerprintHash: 'other-fp' })).toEqual({ ok: false, limit: 'number-per-minute' });
    clock += 2 * SECOND;
    expect(await limiter.admit({ ...s, ipHash: 'other-ip2', fingerprintHash: 'other-fp2' })).toEqual({ ok: true });
  });

  it('refuses the 6th request for one number within an hour although each is 61 s after the last', async () => {
    const limiter = fresh();
    const phoneHash = subject().phoneHash;

    for (let i = 0; i < 5; i++) {
      expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: true });
      clock += 61 * SECOND;
    }

    expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: false, limit: 'number-per-hour' });
    clock = 1_700_000_000_000 + HOUR + SECOND;
    expect(await limiter.admit(subject({ phoneHash }))).toEqual({ ok: true });
  });

  it('refuses the 21st request from one IP within a day, whatever the numbers and fingerprints', async () => {
    const limiter = fresh();
    const ipHash = subject().ipHash;

    for (let i = 0; i < 20; i++) {
      expect(await limiter.admit(subject({ ipHash }))).toEqual({ ok: true });
    }

    expect(await limiter.admit(subject({ ipHash }))).toEqual({ ok: false, limit: 'ip-per-day' });
    clock += 24 * HOUR + SECOND;
    expect(await limiter.admit(subject({ ipHash }))).toEqual({ ok: true });
  });

  it('refuses the 11th request from one installation fingerprint within a day, whatever the numbers and IPs', async () => {
    const limiter = fresh();
    const fingerprintHash = subject().fingerprintHash;

    for (let i = 0; i < 10; i++) {
      expect(await limiter.admit(subject({ fingerprintHash }))).toEqual({ ok: true });
    }

    expect(await limiter.admit(subject({ fingerprintHash }))).toEqual({ ok: false, limit: 'fingerprint-per-day' });
    clock += 24 * HOUR + SECOND;
    expect(await limiter.admit(subject({ fingerprintHash }))).toEqual({ ok: true });
  });

  it('does not count a refused request against the IP and fingerprint quotas', async () => {
    const limiter = fresh();
    const { ipHash, fingerprintHash, phoneHash } = subject();
    expect(await limiter.admit({ ipHash, fingerprintHash, phoneHash })).toEqual({ ok: true });

    for (let i = 0; i < 9; i++) {
      expect(await limiter.admit({ ipHash, fingerprintHash, phoneHash })).toEqual({ ok: false, limit: 'number-per-minute' });
    }

    // 1 admitted + 9 refused = 10 attempts on this fingerprint; only the admitted one may count.
    expect(await limiter.admit(subject({ ipHash, fingerprintHash }))).toEqual({ ok: true });
  });
});
