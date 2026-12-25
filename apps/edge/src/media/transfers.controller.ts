import { Body, Controller, Get, HttpCode, HttpException, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { grpcToHttpStatus } from '@wisetalk/server-grpc';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { fail } from '../auth/auth.controller';
import { MediaClient } from './media.client';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TRANSFER_REFUSALS: Record<string, number> = {
  INVALID_REQUEST: 400,
  BLOB_TOO_LARGE: 413,
  FORBIDDEN: 403,
  BLOB_NOT_FOUND: 404,
  BLOB_EXPIRED: 410,
};

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

function transferFailure(err: unknown): HttpException {
  const details = (err as { details?: unknown })?.details;
  if (typeof details === 'string' && Object.prototype.hasOwnProperty.call(TRANSFER_REFUSALS, details)) {
    return fail(TRANSFER_REFUSALS[details], details);
  }
  const grpcCode = (err as { code?: number })?.code;
  const httpStatus = typeof grpcCode === 'number' ? grpcToHttpStatus(grpcCode) : 502;
  return new HttpException({ statusCode: httpStatus, code: 'UPSTREAM_ERROR' }, httpStatus);
}

/**
 * Short-lived (15 min TTL) E2EE history-transfer blob endpoints between own devices (ADR 0015).
 */
@Controller('v1/transfers')
@UseGuards(AuthGuard)
export class TransfersController {
  constructor(@Inject(MediaClient) private readonly media: MediaClient) {}

  @Post('init')
  @HttpCode(201)
  async initUpload(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ transferId: string; uploadUrl: string; expiresAtMs: number }> {
    const { targetDeviceId, ciphertextSizeBytes } = (body ?? {}) as Record<string, unknown>;
    if (
      typeof targetDeviceId !== 'string' ||
      !UUID.test(targetDeviceId) ||
      typeof ciphertextSizeBytes !== 'number' ||
      !Number.isSafeInteger(ciphertextSizeBytes) ||
      ciphertextSizeBytes <= 0
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.media.initTransferUpload({
        accountId: req.auth!.accountId,
        ownerDeviceId: req.auth!.deviceId,
        targetDeviceId,
        ciphertextSizeBytes,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw transferFailure(err);
    }
  }

  @Get(':transferId/download-url')
  async getDownloadUrl(
    @Param('transferId') transferId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ downloadUrl: string; ciphertextSizeBytes: number; expiresAtMs: number }> {
    if (!UUID.test(transferId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const result = await this.media.getTransferDownloadUrl({
        transferId,
        accountId: req.auth!.accountId,
        requesterDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw transferFailure(err);
    }
  }

  @Post(':transferId/ack')
  @HttpCode(200)
  async ack(
    @Param('transferId') transferId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ deleted: true }> {
    if (!UUID.test(transferId)) throw fail(400, 'INVALID_REQUEST');
    try {
      await this.media.ackTransferBlob({
        transferId,
        accountId: req.auth!.accountId,
        requesterDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return { deleted: true };
    } catch (err) {
      throw transferFailure(err);
    }
  }
}
