import { randomUUID } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';

/** Admits a claim against one target Device. */
export interface ClaimLimiter {
  admit(deviceId: string): Promise<boolean>;
}

/** Spec: more than 20 claims against one target in an hour is RATE_LIMITED. */
export const CLAIMS_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;

// Sliding-window log per target (sorted set of claim times), checked and recorded in one atomic script; a refused
// claim records nothing. Same shape as svc-identity's OtpRateLimiter.
const ADMIT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[4]))
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[2])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]))
return 1
`;

export class ClaimRateLimiter implements ClaimLimiter {
  private readonly limit: number;
  private readonly now: () => number;

  constructor(
    private readonly valkey: Valkey,
    options: { limit?: number; now?: () => number } = {},
  ) {
    this.limit = options.limit ?? CLAIMS_PER_HOUR;
    this.now = options.now ?? Date.now;
  }

  async admit(deviceId: string): Promise<boolean> {
    const ok = await this.valkey.eval(ADMIT, 1, `keys:rl:claim:${deviceId}`, this.now(), randomUUID(), this.limit, HOUR_MS);
    return Number(ok) === 1;
  }
}
