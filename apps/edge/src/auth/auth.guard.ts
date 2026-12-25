import { HttpException, Inject, Injectable, Optional, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { createAccessTokenVerifier, type Valkey } from '@wisetalk/server-kernel';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

export const EDGE_VALKEY = Symbol('EDGE_VALKEY');

/** Who a request acts as, from a checked access token. */
export interface AuthContext {
  accountId: string;
  deviceId: string;
}

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  auth?: AuthContext;
}

/**
 * Admits a request that carries `Authorization: Bearer <access JWT>` signed by a trusted session key and not yet expired
 * (ADR 0008). When `EDGE_VALKEY` is wired, also checks `revoked:device:<deviceId>` (`16 min` TTL) and immediately
 * rejects revoked Devices with `401 DEVICE_REVOKED` (ADR 0015).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly verify: ReturnType<typeof createAccessTokenVerifier> | undefined;

  constructor(
    @Inject(EDGE_CONFIG) config: EdgeConfig,
    @Optional() @Inject(EDGE_VALKEY) private readonly valkey?: Valkey,
  ) {
    this.verify = config.sessionPublicKeys === undefined ? undefined : createAccessTokenVerifier(config.sessionPublicKeys);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers['authorization'];
    const claims = typeof header === 'string' && header.startsWith('Bearer ') ? this.verify?.(header.slice('Bearer '.length)) : undefined;
    if (claims === undefined) throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED' }, 401);
    if (this.valkey !== undefined) {
      const revoked = await this.valkey.exists(`revoked:device:${claims.deviceId}`);
      if (revoked > 0) throw new HttpException({ statusCode: 401, code: 'DEVICE_REVOKED' }, 401);
    }
    req.auth = { accountId: claims.accountId, deviceId: claims.deviceId };
    return true;
  }
}
