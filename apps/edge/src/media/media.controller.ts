import { status } from '@grpc/grpc-js';
import { Body, Controller, Delete, Get, HttpCode, HttpException, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { MediaClass, UploadMode, UploadState, type CompletedPart } from '@wisetalk/contracts-proto';
import { fail, upstreamFailure } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { MediaClient } from './media.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

const MAX_ID = 128;
const MAX_PARTS = 100;
const MAX_ETAG_LEN = 256;

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID;
}

function parseMediaClass(value: unknown): MediaClass | undefined {
  if (value === 'small') return MediaClass.MEDIA_CLASS_SMALL;
  if (value === 'large') return MediaClass.MEDIA_CLASS_LARGE;
  return undefined;
}

function formatUploadMode(mode: UploadMode): 'single' | 'multipart' {
  return mode === UploadMode.UPLOAD_MODE_MULTIPART ? 'multipart' : 'single';
}

function formatUploadState(state: UploadState): 'uploading' | 'ready' | 'aborted' | 'failed' {
  switch (state) {
    case UploadState.UPLOAD_STATE_READY:
      return 'ready';
    case UploadState.UPLOAD_STATE_ABORTED:
      return 'aborted';
    case UploadState.UPLOAD_STATE_FAILED:
      return 'failed';
    default:
      return 'uploading';
  }
}

function parseParts(raw: unknown): CompletedPart[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 10_000) return undefined;
  const out: CompletedPart[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { partNumber, etag } = item as Record<string, unknown>;
    if (
      typeof partNumber !== 'number' ||
      !Number.isSafeInteger(partNumber) ||
      partNumber < 1 ||
      typeof etag !== 'string' ||
      etag.length === 0 ||
      etag.length > MAX_ETAG_LEN
    ) {
      return undefined;
    }
    out.push({ partNumber, etag });
  }
  return out;
}

const MEDIA_REFUSALS: Record<string, { grpc: status; http: number }> = {
  INVALID_REQUEST: { grpc: status.INVALID_ARGUMENT, http: 400 },
  NOT_A_MEMBER: { grpc: status.PERMISSION_DENIED, http: 403 },
  FORBIDDEN: { grpc: status.PERMISSION_DENIED, http: 403 },
  BLOB_NOT_FOUND: { grpc: status.NOT_FOUND, http: 404 },
  BLOB_EXPIRED: { grpc: status.FAILED_PRECONDITION, http: 410 },
  BLOB_TOO_LARGE: { grpc: status.INVALID_ARGUMENT, http: 413 },
  QUOTA_EXCEEDED: { grpc: status.RESOURCE_EXHAUSTED, http: 429 },
  SIZE_MISMATCH: { grpc: status.INVALID_ARGUMENT, http: 400 },
  INVALID_STATE: { grpc: status.FAILED_PRECONDITION, http: 400 },
};

function mediaFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const refusal = details === undefined ? undefined : MEDIA_REFUSALS[details];
  if (refusal !== undefined && refusal.grpc === code) return fail(refusal.http, details!);
  // Edge's own internal-auth failure arrives as UNAUTHENTICATED or PERMISSION_DENIED without a domain detail.
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) {
    return new HttpException('upstream error (internal auth)', 502);
  }
  return upstreamFailure(err);
}

/**
 * Media Blob upload/download orchestration routes (M5 S3).
 * All routes sit behind AuthGuard, set `Cache-Control: no-store`, and never accept or log MIME types or filenames.
 */
@Controller('v1/media')
@UseGuards(AuthGuard)
export class MediaController {
  constructor(@Inject(MediaClient) private readonly media: MediaClient) {}

  @Post('uploads')
  @HttpCode(201)
  async initUpload(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    blobId: string;
    uploadMode: 'single' | 'multipart';
    uploadUrl?: string;
    partSizeBytes?: number;
    partCount?: number;
    expiresAt: string;
  }> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { conversationId, ciphertextSizeBytes, mediaClass } = body as Record<string, unknown>;
    const parsedClass = parseMediaClass(mediaClass);
    if (
      !isValidId(conversationId) ||
      typeof ciphertextSizeBytes !== 'number' ||
      !Number.isSafeInteger(ciphertextSizeBytes) ||
      ciphertextSizeBytes <= 0 ||
      parsedClass === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.media.initUpload({
        conversationId,
        ownerAccountId: req.auth!.accountId,
        ownerDeviceId: req.auth!.deviceId,
        ciphertextSizeBytes,
        mediaClass: parsedClass,
      });
      res.setHeader('Cache-Control', 'no-store');
      const mode = formatUploadMode(result.uploadMode);
      return {
        blobId: result.blobId,
        uploadMode: mode,
        ...(mode === 'single' ? { uploadUrl: result.uploadUrl } : { partSizeBytes: result.partSizeBytes, partCount: result.partCount }),
        expiresAt: new Date(result.expiresAtMs).toISOString(),
      };
    } catch (err) {
      throw mediaFailure(err);
    }
  }

  @Post('uploads/:blobId/part-urls')
  @HttpCode(200)
  async getUploadPartUrls(
    @Param('blobId') blobId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ urls: { partNumber: number; url: string; expiresAt: string }[] }> {
    if (!isValidId(blobId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { partNumbers } = body as Record<string, unknown>;
    if (
      !Array.isArray(partNumbers) ||
      partNumbers.length === 0 ||
      partNumbers.length > MAX_PARTS ||
      !partNumbers.every((n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1)
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.media.getUploadPartUrls({
        blobId,
        requesterDeviceId: req.auth!.deviceId,
        partNumbers,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        urls: result.urls.map((u) => ({
          partNumber: u.partNumber,
          url: u.url,
          expiresAt: new Date(u.expiresAtMs).toISOString(),
        })),
      };
    } catch (err) {
      throw mediaFailure(err);
    }
  }

  @Get('uploads/:blobId')
  async getUploadStatus(
    @Param('blobId') blobId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    blobId: string;
    uploadState: 'uploading' | 'ready' | 'aborted' | 'failed';
    uploadMode: 'single' | 'multipart';
    uploadedParts: { partNumber: number; etag: string; sizeBytes: number }[];
  }> {
    if (!isValidId(blobId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const result = await this.media.getUploadStatus({
        blobId,
        requesterDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        blobId: result.blobId,
        uploadState: formatUploadState(result.uploadState),
        uploadMode: formatUploadMode(result.uploadMode),
        uploadedParts: result.uploadedParts.map((p) => ({
          partNumber: p.partNumber,
          etag: p.etag,
          sizeBytes: p.sizeBytes,
        })),
      };
    } catch (err) {
      throw mediaFailure(err);
    }
  }

  @Post('uploads/:blobId/complete')
  @HttpCode(200)
  async completeUpload(
    @Param('blobId') blobId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ blobId: string; expiresAt: string }> {
    if (!isValidId(blobId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { parts } = body as Record<string, unknown>;
    const parsedParts = parseParts(parts);
    if (parsedParts === undefined) throw fail(400, 'INVALID_REQUEST');

    try {
      const result = await this.media.completeUpload({
        blobId,
        requesterDeviceId: req.auth!.deviceId,
        parts: parsedParts,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        blobId: result.blobId,
        expiresAt: new Date(result.expiresAtMs).toISOString(),
      };
    } catch (err) {
      throw mediaFailure(err);
    }
  }

  @Delete('uploads/:blobId')
  @HttpCode(204)
  async abortUpload(
    @Param('blobId') blobId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    if (!isValidId(blobId)) throw fail(400, 'INVALID_REQUEST');
    try {
      await this.media.abortUpload({
        blobId,
        requesterDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw mediaFailure(err);
    }
  }

  @Post(':blobId/download-url')
  @HttpCode(200)
  async getDownloadUrl(
    @Param('blobId') blobId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ downloadUrl: string; ciphertextSizeBytes: number; expiresAt: string }> {
    if (!isValidId(blobId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const result = await this.media.getDownloadUrl({
        blobId,
        requesterDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        downloadUrl: result.downloadUrl,
        ciphertextSizeBytes: result.ciphertextSizeBytes,
        expiresAt: new Date(result.expiresAtMs).toISOString(),
      };
    } catch (err) {
      throw mediaFailure(err);
    }
  }
}
