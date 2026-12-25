import { Inject, Injectable } from '@nestjs/common';
import { createAccessTokenVerifier, type AccessClaims, type Valkey } from '@wisetalk/server-kernel';
import { revokedDeviceKey } from '../devices/device-events';
import { REALTIME_CONFIG, REALTIME_VALKEY, type RealtimeConfig } from '../realtime.config';

/** Custom WebSocket close code when an access JWT is missing, invalid, or expired (R2). */
export const WS_CLOSE_UNAUTHORIZED = 4401;
const MAX_TIMEOUT_MS = 2_147_483_647;

export function extractBearerToken(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : undefined;
}

/**
 * Verifies Device access JWTs using the exact same EdDSA verifier as `edge`'s `AuthGuard`,
 * and checks the short-lived Valkey revocation marker (`revoked:device:<deviceId>`) so revoked
 * devices cannot reconnect with a still-unexpired JWT (ADR 0008 / ADR 0015).
 * Never logs raw tokens.
 */
@Injectable()
export class WsAuthService {
  private readonly verify: ReturnType<typeof createAccessTokenVerifier> | undefined;
  private readonly now: () => number;

  constructor(
    @Inject(REALTIME_CONFIG) config: RealtimeConfig,
    @Inject(REALTIME_VALKEY) private readonly valkey: Valkey,
  ) {
    this.verify = config.sessionPublicKeys === undefined ? undefined : createAccessTokenVerifier(config.sessionPublicKeys);
    this.now = config.now ?? Date.now;
  }

  verifyToken(token: unknown): AccessClaims | undefined {
    if (typeof token !== 'string' || token.length === 0 || this.verify === undefined) return undefined;
    return this.verify(token, this.now());
  }

  async isDeviceRevoked(deviceId: string): Promise<boolean> {
    const exists = await this.valkey.exists(revokedDeviceKey(deviceId));
    return exists > 0;
  }

  msUntilExpiry(claims: AccessClaims): number {
    const remaining = claims.exp * 1000 - this.now();
    if (remaining <= 0) return 0;
    return Math.min(remaining, MAX_TIMEOUT_MS);
  }
}
