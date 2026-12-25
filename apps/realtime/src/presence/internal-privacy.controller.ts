import { Metadata, status } from '@grpc/grpc-js';
import { Body, Controller, Get, Headers, HttpException, Inject, Param, Put } from '@nestjs/common';
import { GrpcError, internalAuthInterceptor } from '@wisetalk/server-grpc';
import { PresenceService } from './presence.service';
import { parsePrivacySettings, PrivacyService, type PrivacySettings } from './privacy.service';

const checkInternalAuth = internalAuthInterceptor('realtime');

function assertInternalAuth(authorization: string | undefined): void {
  const metadata = new Metadata();
  if (typeof authorization === 'string') {
    metadata.set('authorization', authorization);
  }
  try {
    checkInternalAuth(metadata);
  } catch (err) {
    if (err instanceof GrpcError && err.code === status.PERMISSION_DENIED) {
      throw new HttpException({ statusCode: 403, code: 'FORBIDDEN' }, 403);
    }
    throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED' }, 401);
  }
}

/**
 * Internal HTTP endpoints called by `edge` for privacy settings, protected by
 * internal service-to-service EdDSA auth (`aud = 'realtime'`).
 */
@Controller('internal/privacy')
export class InternalPrivacyController {
  constructor(
    @Inject(PrivacyService) private readonly privacy: PrivacyService,
    @Inject(PresenceService) private readonly presence: PresenceService,
  ) {}

  @Get(':accountId')
  async getSettings(
    @Param('accountId') accountId: string,
    @Headers('authorization') authorization: string | undefined,
  ): Promise<PrivacySettings> {
    assertInternalAuth(authorization);
    if (accountId.length === 0 || accountId.length > 128) {
      throw new HttpException({ statusCode: 400, code: 'INVALID_REQUEST' }, 400);
    }
    return await this.privacy.getSettings(accountId);
  }

  @Put(':accountId')
  async setSettings(
    @Param('accountId') accountId: string,
    @Body() body: unknown,
    @Headers('authorization') authorization: string | undefined,
  ): Promise<PrivacySettings> {
    assertInternalAuth(authorization);
    if (accountId.length === 0 || accountId.length > 128) {
      throw new HttpException({ statusCode: 400, code: 'INVALID_REQUEST' }, 400);
    }
    const parsed = parsePrivacySettings(body);
    if (parsed === undefined) {
      throw new HttpException({ statusCode: 400, code: 'INVALID_REQUEST' }, 400);
    }
    const saved = await this.privacy.setSettings(accountId, parsed);
    await this.presence.onPrivacyChanged(accountId, saved);
    return saved;
  }
}
