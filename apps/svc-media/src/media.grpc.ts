import { status } from '@grpc/grpc-js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  MediaClass,
  MediaServiceService,
  UploadMode,
  UploadState,
  type AbortUploadRequest,
  type AbortUploadResponse,
  type AckTransferBlobRequest,
  type AckTransferBlobResponse,
  type CompleteUploadRequest,
  type CompleteUploadResponse,
  type GetDownloadUrlRequest,
  type GetDownloadUrlResponse,
  type GetTransferDownloadUrlRequest,
  type GetTransferDownloadUrlResponse,
  type GetUploadPartUrlsRequest,
  type GetUploadPartUrlsResponse,
  type GetUploadStatusRequest,
  type GetUploadStatusResponse,
  type InitTransferUploadRequest,
  type InitTransferUploadResponse,
  type InitUploadRequest,
  type InitUploadResponse,
} from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import {
  MediaError,
  type MediaClassString,
  type MediaErrorCode,
  type UploadModeString,
  type UploadStateString,
} from './media.errors';
import { MediaService } from './media.service';
import { TransferService } from './transfer.service';

const STATUS: Record<MediaErrorCode, status> = {
  INVALID_REQUEST: status.INVALID_ARGUMENT,
  NOT_A_MEMBER: status.PERMISSION_DENIED,
  FORBIDDEN: status.PERMISSION_DENIED,
  BLOB_NOT_FOUND: status.NOT_FOUND,
  BLOB_EXPIRED: status.FAILED_PRECONDITION,
  BLOB_TOO_LARGE: status.INVALID_ARGUMENT,
  QUOTA_EXCEEDED: status.RESOURCE_EXHAUSTED,
  SIZE_MISMATCH: status.INVALID_ARGUMENT,
  INVALID_STATE: status.FAILED_PRECONDITION,
};

function fromProtoClass(mediaClass: MediaClass): MediaClassString {
  switch (mediaClass) {
    case MediaClass.MEDIA_CLASS_SMALL:
      return 'small';
    case MediaClass.MEDIA_CLASS_LARGE:
      return 'large';
    default:
      throw new MediaError('INVALID_REQUEST');
  }
}

function toProtoMode(mode: UploadModeString): UploadMode {
  return mode === 'single' ? UploadMode.UPLOAD_MODE_SINGLE : UploadMode.UPLOAD_MODE_MULTIPART;
}

function toProtoState(state: UploadStateString): UploadState {
  switch (state) {
    case 'uploading':
      return UploadState.UPLOAD_STATE_UPLOADING;
    case 'ready':
      return UploadState.UPLOAD_STATE_READY;
    case 'aborted':
      return UploadState.UPLOAD_STATE_ABORTED;
    case 'failed':
      return UploadState.UPLOAD_STATE_FAILED;
  }
}

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof MediaError) throw new GrpcError(STATUS[err.code], err.code);
    throw err;
  }
}

/** Registers MediaService on the gRPC server. Failures carry the error code as status details. */
@Injectable()
export class MediaGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(MediaService) private readonly media: MediaService,
    @Inject(TransferService) private readonly transfers: TransferService,
  ) {}

  onModuleInit(): void {
    this.host.addService(MediaServiceService, {
      initUpload: unary(
        (req: InitUploadRequest): Promise<InitUploadResponse> =>
          mapped(async () => {
            const res = await this.media.initUpload({
              conversationId: req.conversationId,
              ownerAccountId: req.ownerAccountId,
              ownerDeviceId: req.ownerDeviceId,
              ciphertextSizeBytes: req.ciphertextSizeBytes,
              mediaClass: fromProtoClass(req.mediaClass),
            });
            return {
              blobId: res.blobId,
              uploadMode: toProtoMode(res.uploadMode),
              uploadUrl: res.uploadUrl ?? '',
              partSizeBytes: res.partSizeBytes ?? 0,
              partCount: res.partCount ?? 0,
              expiresAtMs: res.expiresAtMs,
            };
          }),
      ),
      getUploadPartUrls: unary(
        (req: GetUploadPartUrlsRequest): Promise<GetUploadPartUrlsResponse> =>
          mapped(() =>
            this.media.getUploadPartUrls({
              blobId: req.blobId,
              requesterDeviceId: req.requesterDeviceId,
              partNumbers: req.partNumbers,
            }),
          ),
      ),
      getUploadStatus: unary(
        (req: GetUploadStatusRequest): Promise<GetUploadStatusResponse> =>
          mapped(async () => {
            const res = await this.media.getUploadStatus({
              blobId: req.blobId,
              requesterDeviceId: req.requesterDeviceId,
            });
            return {
              blobId: res.blobId,
              uploadState: toProtoState(res.uploadState),
              uploadMode: toProtoMode(res.uploadMode),
              uploadedParts: res.uploadedParts,
            };
          }),
      ),
      completeUpload: unary(
        (req: CompleteUploadRequest): Promise<CompleteUploadResponse> =>
          mapped(() =>
            this.media.completeUpload({
              blobId: req.blobId,
              requesterDeviceId: req.requesterDeviceId,
              parts: req.parts.length > 0 ? req.parts : undefined,
            }),
          ),
      ),
      abortUpload: unary(
        (req: AbortUploadRequest): Promise<AbortUploadResponse> =>
          mapped(async () => {
            await this.media.abortUpload({
              blobId: req.blobId,
              requesterDeviceId: req.requesterDeviceId,
            });
            return {};
          }),
      ),
      getDownloadUrl: unary(
        (req: GetDownloadUrlRequest): Promise<GetDownloadUrlResponse> =>
          mapped(() =>
            this.media.getDownloadUrl({
              blobId: req.blobId,
              requesterDeviceId: req.requesterDeviceId,
            }),
          ),
      ),
      initTransferUpload: unary(
        (req: InitTransferUploadRequest): Promise<InitTransferUploadResponse> =>
          mapped(() =>
            this.transfers.initTransferUpload({
              accountId: req.accountId,
              ownerDeviceId: req.ownerDeviceId,
              targetDeviceId: req.targetDeviceId,
              ciphertextSizeBytes: req.ciphertextSizeBytes,
            }),
          ),
      ),
      getTransferDownloadUrl: unary(
        (req: GetTransferDownloadUrlRequest): Promise<GetTransferDownloadUrlResponse> =>
          mapped(() =>
            this.transfers.getTransferDownloadUrl({
              transferId: req.transferId,
              accountId: req.accountId,
              requesterDeviceId: req.requesterDeviceId,
            }),
          ),
      ),
      ackTransferBlob: unary(
        (req: AckTransferBlobRequest): Promise<AckTransferBlobResponse> =>
          mapped(async () => {
            await this.transfers.ackTransferBlob({
              transferId: req.transferId,
              accountId: req.accountId,
              requesterDeviceId: req.requesterDeviceId,
            });
            return {};
          }),
      ),
    });
  }
}
