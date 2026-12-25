import { createHmac, randomUUID } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';
import { ipBucket } from '../otp/ip-bucket';
import { ADMIT } from '../otp/rate-limit';

export type TokenLimitName =
  | 'refresh-ip-per-hour'
  | 'final-notices-ip-per-hour'
  | 'link-create-ip-per-hour'
  | 'link-complete-session-per-hour';
export type TokenAdmission = { ok: true } | { ok: false; limit: TokenLimitName };

export interface TokenEndpointLimits {
  refreshPerHour: number;
  finalNoticesPerHour: number;
  linkCreatePerHour: number;
  linkCompletePerHour: number;
}

/**
 * Per-IP and per-session sliding-window limits for unauthenticated token and linking endpoints.
 * Client addresses are normalized via `ipBucket` (IPv6 /64) and HMAC-hashed so raw IPs never reach Valkey.
 */
export const DEFAULT_TOKEN_ENDPOINT_LIMITS: TokenEndpointLimits = {
  refreshPerHour: 120,
  finalNoticesPerHour: 30,
  linkCreatePerHour: 30,
  linkCompletePerHour: 60,
};

const HOUR = 60 * 60 * 1000;

export class TokenEndpointRateLimiter {
  private readonly limits: TokenEndpointLimits;

  constructor(
    private readonly valkey: Valkey,
    private readonly hmacKey: string,
    private readonly now: () => number = Date.now,
    limits: Partial<TokenEndpointLimits> = {},
  ) {
    this.limits = { ...DEFAULT_TOKEN_ENDPOINT_LIMITS, ...limits };
  }

  private hashIp(clientIp: string): string {
    return createHmac('sha256', this.hmacKey).update(`token-rl-ip:${ipBucket(clientIp)}`).digest('hex');
  }

  private hashSession(sessionId: string): string {
    return createHmac('sha256', this.hmacKey).update(`token-rl-link-sess:${sessionId}`).digest('hex');
  }

  async admitRefresh(clientIp: string): Promise<TokenAdmission> {
    const key = `sess:rl:refresh:ip:hour:${this.hashIp(clientIp)}`;
    const refused = Number(await this.valkey.eval(ADMIT, 1, key, this.now(), randomUUID(), this.limits.refreshPerHour, HOUR));
    return refused === 0 ? { ok: true } : { ok: false, limit: 'refresh-ip-per-hour' };
  }

  async admitFinalNotices(clientIp: string): Promise<TokenAdmission> {
    const key = `sess:rl:final:ip:hour:${this.hashIp(clientIp)}`;
    const refused = Number(await this.valkey.eval(ADMIT, 1, key, this.now(), randomUUID(), this.limits.finalNoticesPerHour, HOUR));
    return refused === 0 ? { ok: true } : { ok: false, limit: 'final-notices-ip-per-hour' };
  }

  async admitLinkCreate(clientIp: string): Promise<TokenAdmission> {
    const key = `sess:rl:link-create:ip:hour:${this.hashIp(clientIp)}`;
    const refused = Number(await this.valkey.eval(ADMIT, 1, key, this.now(), randomUUID(), this.limits.linkCreatePerHour, HOUR));
    return refused === 0 ? { ok: true } : { ok: false, limit: 'link-create-ip-per-hour' };
  }

  async admitLinkComplete(sessionId: string): Promise<TokenAdmission> {
    const key = `sess:rl:link-complete:sess:hour:${this.hashSession(sessionId)}`;
    const refused = Number(await this.valkey.eval(ADMIT, 1, key, this.now(), randomUUID(), this.limits.linkCompletePerHour, HOUR));
    return refused === 0 ? { ok: true } : { ok: false, limit: 'link-complete-session-per-hour' };
  }
}
