import { Body, Controller, Delete, Get, Headers, HttpCode, HttpException, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { DeviceRole, LinkSessionStatus, type DeviceInfo, type Session } from '@wisetalk/contracts-proto';
import { grpcToHttpStatus } from '@wisetalk/server-grpc';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { fail, type SessionBody } from '../auth/auth.controller';
import { isWebClient, refreshCookie } from '../auth/cookie';
import { IdentityClient } from '../identity/identity.client';

const MAX_DEVICE_NAME = 64;
const KEY_BASE64 = /^[A-Za-z0-9+/]{43}=$/;
const MAX_SEALED_MANIFEST_BYTES = 16 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEVICES_REFUSALS: Record<string, number> = {
  INVALID_DEVICE: 400,
  INVALID_REQUEST: 400,
  PRIMARY_DEVICE_REQUIRED: 403,
  CANNOT_REVOKE_PRIMARY: 403,
  DEVICE_NOT_FOUND: 404,
  LINK_SESSION_NOT_FOUND: 404,
  MAX_DEVICES_REACHED: 409,
  LINK_KEY_MISMATCH: 409,
  LINK_SESSION_EXPIRED: 410,
  RATE_LIMITED: 429,
};

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

export interface DeviceDto {
  deviceId: string;
  slot: number;
  role: 'primary' | 'linked';
  name: string;
  identityPublicKey: string;
  createdAt: number;
  isCurrent: boolean;
}

function formatDevice(d: DeviceInfo, currentDeviceId: string): DeviceDto {
  return {
    deviceId: d.deviceId,
    slot: d.slot,
    role: d.role === DeviceRole.DEVICE_ROLE_PRIMARY || d.slot === 0 ? 'primary' : 'linked',
    name: d.name,
    identityPublicKey: Buffer.from(d.identityPublicKey).toString('base64'),
    createdAt: d.createdAt,
    isCurrent: d.deviceId === currentDeviceId,
  };
}

function deliverSession(session: Session | undefined, web: boolean, res: ResponseHeaders): SessionBody {
  if (session === undefined) throw new HttpException('upstream error (no session)', 502);
  res.setHeader('Cache-Control', 'no-store');
  const { accessToken, accessExpiresAt, refreshToken, refreshExpiresAt } = session;
  if (web) {
    res.setHeader('Set-Cookie', refreshCookie(refreshToken, refreshExpiresAt));
    return { accessToken, accessExpiresAt, refreshExpiresAt };
  }
  return { accessToken, accessExpiresAt, refreshToken, refreshExpiresAt };
}

function devicesFailure(err: unknown): HttpException {
  const details = (err as { details?: unknown })?.details;
  if (typeof details === 'string' && Object.prototype.hasOwnProperty.call(DEVICES_REFUSALS, details)) {
    return fail(DEVICES_REFUSALS[details], details);
  }
  const grpcCode = (err as { code?: number })?.code;
  const httpStatus = typeof grpcCode === 'number' ? grpcToHttpStatus(grpcCode) : 502;
  return new HttpException({ statusCode: httpStatus, code: 'UPSTREAM_ERROR' }, httpStatus);
}

@Controller('v1/devices')
export class DevicesController {
  constructor(@Inject(IdentityClient) private readonly identity: IdentityClient) {}

  @Get()
  @UseGuards(AuthGuard)
  async listDevices(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ devices: DeviceDto[] }> {
    try {
      const result = await this.identity.listMyDevices({
        accountId: req.auth!.accountId,
        callerDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        devices: result.devices.map((d) => formatDevice(d, req.auth!.deviceId)),
      };
    } catch (err) {
      throw devicesFailure(err);
    }
  }

  @Delete(':deviceId')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  async revokeDevice(
    @Param('deviceId') deviceId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ revoked: true }> {
    if (!UUID.test(deviceId)) throw fail(400, 'INVALID_REQUEST');
    try {
      await this.identity.revokeDevice({
        deviceId,
        callerAccountId: req.auth!.accountId,
        callerDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return { revoked: true };
    } catch (err) {
      throw devicesFailure(err);
    }
  }

  /** Unauthenticated: called by a new Linked Device (web/tablet) to create a 120 s QR linking session. */
  @Post('link/sessions')
  @HttpCode(201)
  async createLinkSession(
    @Body() body: unknown,
    @Req() req: { ip?: string },
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ sessionId: string; pollSecret: string; expiresAtMs: number }> {
    const { deviceName, identityPublicKey } = (body ?? {}) as Record<string, unknown>;
    const trimmedName = typeof deviceName === 'string' ? deviceName.trim() : '';
    if (trimmedName.length === 0 || trimmedName.length > MAX_DEVICE_NAME) throw fail(400, 'INVALID_DEVICE');
    if (typeof identityPublicKey !== 'string' || !KEY_BASE64.test(identityPublicKey)) throw fail(400, 'INVALID_DEVICE');

    try {
      const result = await this.identity.createLinkSession({
        deviceName: trimmedName,
        identityPublicKey: Buffer.from(identityPublicKey, 'base64'),
        clientIp: req.ip ?? '',
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw devicesFailure(err);
    }
  }

  /** Authenticated (Primary Device slot 0 only): approves a pending QR linking session. */
  @Post('link/sessions/:sessionId/approve')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  async approveLinkSession(
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ linkedDevice: DeviceDto }> {
    if (!UUID.test(sessionId)) throw fail(400, 'INVALID_REQUEST');
    const { expectedIdentityPublicKey, deviceName } = (body ?? {}) as Record<string, unknown>;
    if (typeof expectedIdentityPublicKey !== 'string' || !KEY_BASE64.test(expectedIdentityPublicKey)) {
      throw fail(400, 'INVALID_DEVICE');
    }
    const overrideName = typeof deviceName === 'string' ? deviceName.trim() : '';
    if (overrideName.length > MAX_DEVICE_NAME) throw fail(400, 'INVALID_DEVICE');

    try {
      const result = await this.identity.approveLinkSession({
        sessionId,
        approverAccountId: req.auth!.accountId,
        approverDeviceId: req.auth!.deviceId,
        expectedIdentityPublicKey: Buffer.from(expectedIdentityPublicKey, 'base64'),
        deviceName: overrideName,
      });
      if (!result.linkedDevice) throw new HttpException('upstream error', 502);
      res.setHeader('Cache-Control', 'no-store');
      return { linkedDevice: formatDevice(result.linkedDevice, req.auth!.deviceId) };
    } catch (err) {
      throw devicesFailure(err);
    }
  }

  /** Unauthenticated (pollSecret-protected): polls or atomically completes a QR linking session. */
  @Post('link/sessions/:sessionId/complete')
  @HttpCode(200)
  async completeLinkSession(
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
    @Headers('x-client-type') clientType: string | undefined,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<
    | { status: 'pending' }
    | {
        status: 'approved';
        accountId: string;
        deviceId: string;
        slot: number;
        primaryDeviceId: string;
        session: SessionBody;
      }
  > {
    if (!UUID.test(sessionId)) throw fail(400, 'INVALID_REQUEST');
    const { pollSecret } = (body ?? {}) as Record<string, unknown>;
    if (typeof pollSecret !== 'string' || pollSecret.length === 0 || pollSecret.length > 256) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.identity.completeLinkSession({ sessionId, pollSecret });
      res.setHeader('Cache-Control', 'no-store');
      if (result.status === LinkSessionStatus.LINK_SESSION_STATUS_PENDING) {
        return { status: 'pending' };
      }
      const session = deliverSession(result.session, isWebClient(clientType), res);
      return {
        status: 'approved',
        accountId: result.accountId,
        deviceId: result.deviceId,
        slot: result.slot,
        primaryDeviceId: result.primaryDeviceId,
        session,
      };
    } catch (err) {
      throw devicesFailure(err);
    }
  }

  /** Authenticated (Primary Device slot 0 only): stores opaque AEAD-sealed transfer manifest for a Linked Device. */
  @Post('link/sessions/:sessionId/history')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  async publishHistoryReady(
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ expiresAtMs: number }> {
    if (!UUID.test(sessionId)) throw fail(400, 'INVALID_REQUEST');
    const { targetDeviceId, sealedManifest } = (body ?? {}) as Record<string, unknown>;
    if (typeof targetDeviceId !== 'string' || !UUID.test(targetDeviceId) || typeof sealedManifest !== 'string') {
      throw fail(400, 'INVALID_REQUEST');
    }
    const bytes = Buffer.from(sealedManifest, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_SEALED_MANIFEST_BYTES) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.identity.publishHistoryReady({
        sessionId,
        accountId: req.auth!.accountId,
        primaryDeviceId: req.auth!.deviceId,
        targetDeviceId,
        sealedManifest: bytes,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw devicesFailure(err);
    }
  }

  /** Authenticated (target Linked Device): fetches the opaque AEAD-sealed transfer manifest. */
  @Get('link/sessions/:sessionId/history')
  @UseGuards(AuthGuard)
  async getHistoryReady(
    @Param('sessionId') sessionId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ ready: boolean; sealedManifest?: string; primaryDeviceId?: string; expiresAtMs?: number }> {
    if (!UUID.test(sessionId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const result = await this.identity.getHistoryReady({
        sessionId,
        accountId: req.auth!.accountId,
        requesterDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      if (!result.ready) return { ready: false };
      return {
        ready: true,
        sealedManifest: Buffer.from(result.sealedManifest).toString('base64'),
        primaryDeviceId: result.primaryDeviceId,
        expiresAtMs: result.expiresAtMs,
      };
    } catch (err) {
      throw devicesFailure(err);
    }
  }
}
