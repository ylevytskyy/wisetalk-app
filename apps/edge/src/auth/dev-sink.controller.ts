import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { IdentityClient } from '../identity/identity.client';

/** Test-only: reads the latest code the dev provider left for a number. Registered only when DEV_OTP_SINK=1 (see EdgeModule). */
@Controller('v1/dev/otp-sink')
export class DevOtpSinkController {
  constructor(@Inject(IdentityClient) private readonly identity: IdentityClient) {}

  // POST, not GET: keeps the number out of URLs and access logs.
  @Post()
  @HttpCode(200)
  async peek(@Body() body: unknown): Promise<{ code: string }> {
    const phone = (body as { phone?: unknown } | null)?.phone;
    const { code } = await this.identity.peekDevCode(typeof phone === 'string' ? phone : '');
    return { code };
  }
}
