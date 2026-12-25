import { randomUUID } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';

export type LimitName = 'number-per-minute' | 'number-per-hour' | 'ip-per-day' | 'fingerprint-per-day';

/** Hashed identifiers only: the number, the client IP and the installation id never reach Valkey in clear. */
export interface CodeRequestSubject {
  phoneHash: string;
  ipHash: string;
  fingerprintHash: string;
}
export type Admission = { ok: true } | { ok: false; limit: LimitName };

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Rule {
  name: LimitName;
  key: (s: CodeRequestSubject) => string;
  limit: number;
  windowMs: number;
}

/** The spec's limits (Global constraints): a request that exceeds any one of them is refused. */
const RULES: readonly Rule[] = [
  { name: 'number-per-minute', key: (s) => `otp:rl:num:min:${s.phoneHash}`, limit: 1, windowMs: MINUTE },
  { name: 'number-per-hour', key: (s) => `otp:rl:num:hour:${s.phoneHash}`, limit: 5, windowMs: HOUR },
  { name: 'ip-per-day', key: (s) => `otp:rl:ip:day:${s.ipHash}`, limit: 20, windowMs: DAY },
  { name: 'fingerprint-per-day', key: (s) => `otp:rl:fp:day:${s.fingerprintHash}`, limit: 10, windowMs: DAY },
];

// Sliding-window log per key (sorted set of request times). Checks every rule first and records the request in all of
// them only if none is exceeded, in one atomic script, so a refused request uses up no quota. Times come from the
// caller so tests can move the clock. Single-node Valkey: all keys are touched in one script.
export const ADMIT = `
local now = tonumber(ARGV[1])
local member = ARGV[2]
for i = 1, #KEYS do
  local limit = tonumber(ARGV[2 * i + 1])
  local window = tonumber(ARGV[2 * i + 2])
  redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', now - window)
  if redis.call('ZCARD', KEYS[i]) >= limit then return i end
end
for i = 1, #KEYS do
  redis.call('ZADD', KEYS[i], now, member)
  redis.call('PEXPIRE', KEYS[i], tonumber(ARGV[2 * i + 2]))
end
return 0
`;

export class OtpRateLimiter {
  constructor(
    private readonly valkey: Valkey,
    private readonly now: () => number = Date.now,
  ) {}

  async admit(subject: CodeRequestSubject): Promise<Admission> {
    const args = RULES.flatMap((r) => [r.limit, r.windowMs]);
    const refused = Number(
      await this.valkey.eval(ADMIT, RULES.length, ...RULES.map((r) => r.key(subject)), this.now(), randomUUID(), ...args),
    );
    if (refused === 0) return { ok: true };
    return { ok: false, limit: RULES[refused - 1]!.name };
  }
}
