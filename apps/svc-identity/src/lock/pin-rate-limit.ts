import { randomUUID } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';
import { ADMIT } from '../otp/rate-limit';

export type PinLimitName = 'pin-account-per-hour';
export type PinAdmission = { ok: true } | { ok: false; limit: PinLimitName };

export interface PinLimits {
  perHour: number;
}

/**
 * Per-Account sliding-window limit on `SetPin` (R-19: Argon2id DoS protection). Checked before `hashPin` runs so a caller
 * holding an access token cannot burn CPU/RAM with repeated `PUT /v1/auth/pin` requests.
 */
export const DEFAULT_PIN_LIMITS: PinLimits = { perHour: 10 };

const HOUR = 60 * 60 * 1000;

export class PinRateLimiter {
  private readonly limits: PinLimits;

  constructor(
    private readonly valkey: Valkey,
    private readonly now: () => number = Date.now,
    limits: Partial<PinLimits> = {},
  ) {
    this.limits = { ...DEFAULT_PIN_LIMITS, ...limits };
  }

  async admit(accountId: string): Promise<PinAdmission> {
    const key = `lock:pin:acc:hour:${accountId}`;
    const refused = Number(await this.valkey.eval(ADMIT, 1, key, this.now(), randomUUID(), this.limits.perHour, HOUR));
    return refused === 0 ? { ok: true } : { ok: false, limit: 'pin-account-per-hour' };
  }
}
