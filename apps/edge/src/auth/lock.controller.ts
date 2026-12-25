import { Body, Controller, HttpCode, Inject, Post, Put, Res, UseGuards, Req } from '@nestjs/common';
import { IdentityClient } from '../identity/identity.client';
import { fail, PIN, upstreamFailure } from './auth.controller';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard';

const E164 = /^\+\d{8,15}$/;
const CODE = /^\d{6}$/;

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

/**
 * Registration Lock PIN routes (ADR 0009). The PIN is a credential: it is validated here, passed on in the gRPC body only,
 * and never put in a URL, a log line or an error answer.
 */
@Controller('v1/auth')
export class LockController {
  constructor(@Inject(IdentityClient) private readonly identity: IdentityClient) {}

  /**
   * Sets or replaces the PIN of the signed-in Account. The Account is the one in the checked access token; an account id in
   * the body is ignored. Replacing an existing PIN needs `currentPin`.
   */
  @Put('pin')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async setPin(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<void> {
    const { pin, currentPin } = (body ?? {}) as Record<string, unknown>;
    if (typeof pin !== 'string' || !PIN.test(pin)) throw fail(400, 'INVALID_PIN_FORMAT');
    if (currentPin !== undefined && (typeof currentPin !== 'string' || !PIN.test(currentPin))) throw fail(400, 'INVALID_PIN_FORMAT');
    try {
      await this.identity.setPin({ accountId: req.auth!.accountId, deviceId: req.auth!.deviceId, pin, currentPin: currentPin ?? '' });
    } catch (err) {
      throw upstreamFailure(err);
    }
  }

  /**
   * Checks the PIN of a registration in progress without spending the one-time code, so the client can say at once that it is
   * wrong. Unauthenticated by nature (the person has no Session yet), so svc-identity proves the code before it judges or
   * counts the PIN: without the number's code nobody can burn the Account's tries. Entries are limited per number and per client
   * address together with `POST verify`: 429 RATE_LIMITED.
   */
  @Post('pin/verify')
  @HttpCode(200)
  async verifyPin(@Body() body: unknown, @Req() req: { ip?: string }, @Res({ passthrough: true }) res: ResponseHeaders): Promise<{ pinRequired: boolean }> {
    const { phone, code, pin } = (body ?? {}) as Record<string, unknown>;
    if (typeof phone !== 'string' || !E164.test(phone)) throw fail(400, 'INVALID_PHONE');
    if (!phone.startsWith('+380')) throw fail(400, 'UNSUPPORTED_REGION');
    if (typeof code !== 'string' || !CODE.test(code)) throw fail(400, 'INVALID_CODE');
    if (pin !== undefined && (typeof pin !== 'string' || !PIN.test(pin))) throw fail(400, 'INVALID_PIN_FORMAT');
    try {
      const { pinRequired } = await this.identity.verifyPin({ phone, code, pin: pin ?? '', clientIp: req.ip ?? '' });
      res.setHeader('Cache-Control', 'no-store');
      return { pinRequired };
    } catch (err) {
      throw upstreamFailure(err);
    }
  }
}
