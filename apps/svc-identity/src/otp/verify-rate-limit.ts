import { randomUUID } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';
import { ADMIT } from './rate-limit';

export type VerifyLimitName = 'verify-number-per-hour' | 'verify-ip-per-hour';

/** Hashed identifiers only, as in the code-request limiter: the number and the client address never reach Valkey in clear. */
export interface VerifySubject {
  phoneHash: string;
  ipHash: string;
}
export type VerifyAdmission = { ok: true } | { ok: false; limit: VerifyLimitName };

export interface VerifyLimits {
  numberPerHour: number;
  ipPerHour: number;
}

/**
 * Limits on code entry (VerifyCode and VerifyPin), which have no Session behind them: without them anyone could retire a
 * number's live code with 5 wrong tries, in a loop (review item R-03). Outside the spec's limits table. The numbers are
 * assumptions, not measured: a legitimate signup enters a code once or twice and a PIN a few times, so 15 an hour per number
 * leaves room for typos; 60 an hour per IP covers the 20 code requests a day the spec allows one IP, with shared (carrier-grade
 * NAT) addresses in mind.
 */
export const DEFAULT_VERIFY_LIMITS: VerifyLimits = { numberPerHour: 15, ipPerHour: 60 };

const HOUR = 60 * 60 * 1000;

/**
 * Same sliding-window script as `OtpRateLimiter` (rate-limit.ts): every rule is checked first and the entry is recorded in
 * all of them only if none is exceeded, so a refused entry uses up no quota. Single-node Valkey. Times come from the caller
 * so tests can move the clock.
 */
export class VerifyRateLimiter {
  private readonly limits: VerifyLimits;

  constructor(
    private readonly valkey: Valkey,
    private readonly now: () => number = Date.now,
    limits: Partial<VerifyLimits> = {},
  ) {
    this.limits = { ...DEFAULT_VERIFY_LIMITS, ...limits };
  }

  async admit(subject: VerifySubject): Promise<VerifyAdmission> {
    const rules: { name: VerifyLimitName; key: string; limit: number }[] = [
      { name: 'verify-number-per-hour', key: `otp:vrl:num:hour:${subject.phoneHash}`, limit: this.limits.numberPerHour },
      { name: 'verify-ip-per-hour', key: `otp:vrl:ip:hour:${subject.ipHash}`, limit: this.limits.ipPerHour },
    ];
    const refused = Number(
      await this.valkey.eval(ADMIT, rules.length, ...rules.map((r) => r.key), this.now(), randomUUID(), ...rules.flatMap((r) => [r.limit, HOUR])),
    );
    return refused === 0 ? { ok: true } : { ok: false, limit: rules[refused - 1]!.name };
  }
}
