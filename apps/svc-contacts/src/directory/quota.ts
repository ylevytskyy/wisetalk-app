import { randomUUID } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';

export const DEFAULT_DAILY_QUOTA_LIMIT = 2_000;
export const DEFAULT_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1_000;

// Atomic sliding-window element quota in Valkey.
// Each ZSET member is `<batchId>:<elementCount>` with score = timestamp (ms).
// Expired entries are pruned first, remaining element counts are summed, and the new batch is
// recorded only if `used + count <= limit` (so a refused request consumes zero quota).
const ADMIT_OPRF_QUOTA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local count = tonumber(ARGV[4])
local member = ARGV[5]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local entries = redis.call('ZRANGE', key, 0, -1)
local used = 0
for i = 1, #entries do
  local sep = string.find(entries[i], ':', 1, true)
  if sep ~= nil then
    used = used + (tonumber(string.sub(entries[i], sep + 1)) or 0)
  end
end
if used + count > limit then
  return 0
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return 1
`;

export interface OprfQuotaOptions {
  valkey: Valkey;
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

export class OprfQuotaLimiter {
  private readonly valkey: Valkey;
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(opts: OprfQuotaOptions) {
    this.valkey = opts.valkey;
    this.limit = opts.limit ?? DEFAULT_DAILY_QUOTA_LIMIT;
    this.windowMs = opts.windowMs ?? DEFAULT_QUOTA_WINDOW_MS;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Checks and consumes `count` OPRF elements for `accountId` within the sliding window.
   * Returns `true` if admitted, `false` if the Account's quota would be exceeded.
   */
  async admit(accountId: string, count: number): Promise<boolean> {
    if (count <= 0) return true;
    if (count > this.limit) return false;
    const key = `contacts:oprf:quota:${accountId}`;
    const member = `${randomUUID()}:${count}`;
    const allowed = Number(
      await this.valkey.eval(ADMIT_OPRF_QUOTA, 1, key, this.now(), this.windowMs, this.limit, count, member),
    );
    return allowed === 1;
  }
}
