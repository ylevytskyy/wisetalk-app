import { status } from '@grpc/grpc-js';
import { Body, Controller, Delete, HttpCode, HttpException, Inject, Param, Put, Req, Res, UseGuards } from '@nestjs/common';
import { PushPlatform, PushTokenKind } from '@wisetalk/contracts-proto';
import { fail, upstreamFailure } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { NotificationsClient } from './notifications.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

const MAX_TOKEN_LEN = 4096;
const MAX_BUNDLE_ID_LEN = 256;

function parsePlatform(value: unknown): PushPlatform | undefined {
  switch (value) {
    case 'ios':
      return PushPlatform.PUSH_PLATFORM_IOS;
    case 'android':
      return PushPlatform.PUSH_PLATFORM_ANDROID;
    case 'web':
      return PushPlatform.PUSH_PLATFORM_WEB;
    default:
      return undefined;
  }
}

function parseTokenKind(value: unknown): PushTokenKind | undefined {
  switch (value) {
    case 'apns_voip':
      return PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP;
    case 'apns_alert':
      return PushTokenKind.PUSH_TOKEN_KIND_APNS_ALERT;
    case 'fcm':
      return PushTokenKind.PUSH_TOKEN_KIND_FCM;
    default:
      return undefined;
  }
}

const NOTIFICATIONS_REFUSALS: Record<string, { grpc: status; http: number }> = {
  INVALID_REQUEST: { grpc: status.INVALID_ARGUMENT, http: 400 },
  PLAINTEXT_FIELD_REJECTED: { grpc: status.INVALID_ARGUMENT, http: 400 },
};

function notificationsFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const refusal = details === undefined ? undefined : NOTIFICATIONS_REFUSALS[details];
  if (refusal !== undefined && refusal.grpc === code) return fail(refusal.http, details!);
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) {
    return new HttpException('upstream error (internal auth)', 502);
  }
  return upstreamFailure(err);
}

/**
 * Per-Device push token registration routes (M6 S2).
 * Behind AuthGuard; binds strictly to the authenticated Device and Account.
 */
@Controller('v1/devices/me/push-tokens')
@UseGuards(AuthGuard)
export class PushTokensController {
  constructor(@Inject(NotificationsClient) private readonly notifications: NotificationsClient) {}

  @Put()
  @HttpCode(204)
  async registerPushToken(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { platform, tokenKind, token, bundleId } = body as Record<string, unknown>;
    const parsedPlatform = parsePlatform(platform);
    const parsedKind = parseTokenKind(tokenKind);
    if (
      parsedPlatform === undefined ||
      parsedKind === undefined ||
      typeof token !== 'string' ||
      token.length === 0 ||
      token.length > MAX_TOKEN_LEN ||
      (bundleId !== undefined && (typeof bundleId !== 'string' || bundleId.length > MAX_BUNDLE_ID_LEN))
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      await this.notifications.registerPushToken({
        deviceId: req.auth!.deviceId,
        accountId: req.auth!.accountId,
        platform: parsedPlatform,
        tokenKind: parsedKind,
        token,
        bundleId: bundleId ?? '',
      });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw notificationsFailure(err);
    }
  }

  @Delete(':tokenKind')
  @HttpCode(204)
  async unregisterPushToken(
    @Param('tokenKind') tokenKind: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    const parsedKind = parseTokenKind(tokenKind);
    if (parsedKind === undefined) throw fail(400, 'INVALID_REQUEST');

    try {
      await this.notifications.unregisterPushToken({
        deviceId: req.auth!.deviceId,
        tokenKind: parsedKind,
      });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw notificationsFailure(err);
    }
  }
}
